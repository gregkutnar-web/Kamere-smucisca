import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { handleTop10, isTop10Path } from "./top10.ts";
import { handleLocation } from "./location.ts";
import { handleStats, isStatsPath } from "./stats.ts";
import { getPisteSnow } from "./piste-snow.ts";
import { handleEvents, isEventsPath } from "./events.ts";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getCameraImage, getCameraStatus, isJpegCamera } from "../lib/camera-fetch.ts";
import { resortById } from "../lib/catalog.ts";
import { parseResortSlug, type ResortWeather } from "../lib/resorts.ts";
import { jpegSources } from "../lib/sources.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import type { CameraStatus } from "../lib/types.ts";
import {
  checkPassword,
  createSessionToken,
  isAuthenticated,
  loginPage,
  passwordConfigured,
  safeNextPath,
  sessionCookie,
} from "./auth.ts";
import { handleAlerts, handleUnsubscribeRoute, isAlertsPath, isUnsubscribePath, startDailyScheduler } from "./alerts.ts";
import { handleReset, isResetPath, resetLoginPath } from "./reset.ts";
import { handleAccount, isAccountPath } from "./accounts.ts";
import { loadAccounts } from "./accounts-store.ts";
import { checkStorage } from "./storage.ts";
import { resolveClip } from "./clips.ts";

const HOST = "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const SERVE_STATIC = process.env.SERVE_STATIC !== "0";
const ID_PATTERN = /^[a-z0-9-]{2,40}$/;
const WEATHER_TTL_MS = 15 * 60 * 1000;

type WeatherCacheEntry = {
  expiresAt: number;
  data: ResortWeather;
};

const weatherCache = new Map<string, WeatherCacheEntry>();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function headersFrom(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

function send(res: ServerResponse, status: number, body: string | Buffer | null, headers: Record<string, string> = {}) {
  res.writeHead(status, headers);
  res.end(body ?? undefined);
}

function sendJson(res: ServerResponse, status: number, payload: unknown, cache = "no-store") {
  send(res, status, JSON.stringify(payload), {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": cache,
  });
}

async function handleCameras(req: IncomingMessage, res: ServerResponse) {
  if (!allowRequest(`status:${clientKey(headersFrom(req))}`, 90, 60_000)) {
    sendJson(res, 429, { error: "Preveč zahtev" });
    return;
  }

  const ids = Object.keys(jpegSources);
  const statuses: CameraStatus[] = [];
  for (let index = 0; index < ids.length; index += 4) {
    const slice = ids.slice(index, index + 4);
    const part = await Promise.all(
      slice.map(async (id) => {
        if (!isJpegCamera(id)) return { id, available: false, capturedAt: null };
        const status = await getCameraStatus(id);
        return { id, ...status };
      }),
    );
    statuses.push(...part);
  }

  sendJson(res, 200, { cameras: statuses, checkedAt: new Date().toISOString() });
}

async function handleCamera(req: IncomingMessage, res: ServerResponse, id: string, url: URL) {
  if (!ID_PATTERN.test(id) || !isJpegCamera(id)) {
    sendJson(res, 404, { error: "Neznana kamera" });
    return;
  }
  if (!allowRequest(`img:${clientKey(headersFrom(req))}`, 800, 60_000)) {
    sendJson(res, 429, { error: "Preveč zahtev" });
    return;
  }

  const probe = url.searchParams.get("probe") === "1";
  const image = await getCameraImage(id);
  if (probe) {
    sendJson(res, 200, { available: Boolean(image), capturedAt: image?.capturedAt ?? null });
    return;
  }
  if (!image) {
    send(res, 404, null, { "Cache-Control": "no-store" });
    return;
  }

  send(res, 200, image.bytes, {
    "Content-Type": image.type ?? "image/jpeg",
    "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
    "X-Captured-At": image.capturedAt ?? "",
  });
}

type OpenMeteoResponse = {
  elevation?: number;
  current?: {
    temperature_2m?: number;
    apparent_temperature?: number;
    weather_code?: number;
    wind_speed_10m?: number;
    snowfall?: number;
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    snowfall_sum?: number[];
  };
};

async function handleWeather(req: IncomingMessage, res: ServerResponse, slug: string) {
  if (!ID_PATTERN.test(slug)) {
    sendJson(res, 404, { error: "Neznano smučišče" });
    return;
  }
  const resort = resortById[slug];
  if (!resort) {
    sendJson(res, 404, { error: "Neznano smučišče" });
    return;
  }
  if (!allowRequest(`weather:${clientKey(headersFrom(req))}`, 120, 60_000)) {
    sendJson(res, 429, { error: "Preveč zahtev" });
    return;
  }

  const now = Date.now();
  const cached = weatherCache.get(slug);
  if (cached && cached.expiresAt > now) {
    sendJson(res, 200, cached.data, "public, max-age=300, stale-while-revalidate=600");
    return;
  }

  const endpoint = new URL("https://api.open-meteo.com/v1/forecast");
  endpoint.searchParams.set("latitude", String(resort.lat));
  endpoint.searchParams.set("longitude", String(resort.lng));
  endpoint.searchParams.set("current", "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,snowfall");
  endpoint.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum");
  endpoint.searchParams.set("timezone", "Europe/Ljubljana");
  endpoint.searchParams.set("forecast_days", "4");

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      throw new Error(`Open-Meteo HTTP ${response.status}`);
    }

    const raw = (await response.json()) as OpenMeteoResponse;
    if (!raw.current || !raw.daily || !Array.isArray(raw.daily.time)) {
      throw new Error("Nepopoln odgovor Open-Meteo");
    }

    const daily = raw.daily.time.map((date, idx) => ({
      date,
      weatherCode: Number(raw.daily?.weather_code?.[idx] ?? 0),
      tempMax: Number(raw.daily?.temperature_2m_max?.[idx] ?? 0),
      tempMin: Number(raw.daily?.temperature_2m_min?.[idx] ?? 0),
      snowfallSum: Number(raw.daily?.snowfall_sum?.[idx] ?? 0),
    }));

    const payload: ResortWeather = {
      slug,
      resortName: resort.name,
      elevation: typeof raw.elevation === "number" ? Math.round(raw.elevation) : null,
      fetchedAt: new Date().toISOString(),
      current: {
        temperature: Number(raw.current.temperature_2m ?? 0),
        apparentTemperature: Number(raw.current.apparent_temperature ?? raw.current.temperature_2m ?? 0),
        weatherCode: Number(raw.current.weather_code ?? 0),
        windSpeed: Number(raw.current.wind_speed_10m ?? 0),
        snowfall: Number(raw.current.snowfall ?? 0),
      },
      daily,
    };

    weatherCache.set(slug, { expiresAt: now + WEATHER_TTL_MS, data: payload });
    sendJson(res, 200, payload, "public, max-age=300, stale-while-revalidate=600");
  } catch (error) {
    console.error(`Weather fetch failed for ${slug}:`, error);
    if (cached) {
      sendJson(res, 200, cached.data, "no-store");
      return;
    }
    sendJson(res, 502, { error: "Vremenska napoved trenutno ni dosegljiva." });
  }
}

function injectResortMeta(html: string, urlPath: string): string {
  const slug = parseResortSlug(urlPath);
  if (!slug) return html;
  const resort = resortById[slug];
  if (!resort) return html;

  const title = escapeHtml(`${resort.name} — kamere v živo in vreme · Smučišča`);
  const description = escapeHtml(
    `Kamere v živo, trenutna vremenska napoved, snežne razmere in lokalna ponudba za smučišče ${resort.name} (${resort.altitude}, ${resort.regionLabel}).`,
  );

  return html
    .replace(/<title>[^<]*<\/title>/i, `<title>${title}</title>`)
    .replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
      `<meta name="description" content="${description}" />`,
    );
}

function safeFile(urlPath: string): string | null {
  const decoded = decodeURIComponent(urlPath.split("?")[0] || "/");
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const resolved = path.resolve(DIST, relative);
  if (resolved !== DIST && !resolved.startsWith(DIST + path.sep)) return null;
  return resolved;
}

async function serveStatic(res: ServerResponse, urlPath: string) {
  const candidate = safeFile(urlPath);
  if (!candidate) {
    send(res, 400, "Bad request");
    return;
  }

  const isResortRoute = Boolean(parseResortSlug(urlPath));
  if (!isResortRoute) {
    const tryPaths = [candidate];
    if (!path.extname(candidate)) tryPaths.push(path.join(DIST, "index.html"));

    for (const filePath of tryPaths) {
      try {
        const info = await stat(filePath);
        if (!info.isFile()) continue;
        const body = await readFile(filePath);
        const ext = path.extname(filePath);
        const hashed = filePath.includes(`${path.sep}assets${path.sep}`);
        send(res, 200, body, {
          "Content-Type": MIME[ext] || "application/octet-stream",
          "Cache-Control": hashed ? "private, max-age=31536000, immutable" : "private, no-cache",
        });
        return;
      } catch {
        // Try the next candidate, then fall through to the app shell.
      }
    }
  }

  try {
    const rawHtml = await readFile(path.join(DIST, "index.html"), "utf8");
    const html = injectResortMeta(rawHtml, urlPath);
    send(res, 200, html, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-cache",
    });
  } catch {
    send(res, 503, "Aplikacija še ni zgrajena.");
  }
}

const ROBOTS_TXT = "User-agent: *\nDisallow: /\n";
const LOGIN_ASSETS = new Set(["/icon.svg", "/apple-touch-icon.png"]);
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

function loginBlocked(key: string): boolean {
  const entry = loginAttempts.get(key);
  if (!entry) return false;
  if (entry.resetAt < Date.now()) {
    loginAttempts.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}

function noteLoginFailure(key: string) {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  else entry.count += 1;
}

function sendLogin(res: ServerResponse, status: number, next: string, error?: string) {
  const html = loginPage({ next, error, status: passwordConfigured() ? undefined : "unconfigured" });
  send(res, status, html, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "same-origin",
  });
}

function readBody(req: IncomingMessage, limit = 4096): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Telo zahteve je preveliko"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleLogin(req: IncomingMessage, res: ServerResponse) {
  const key = clientKey(headersFrom(req));
  const json = (req.headers.accept || "").includes("application/json");
  let next = "/";
  const fail = (status: number, message: string) => {
    if (json) sendJson(res, status, { ok: false, error: message });
    else sendLogin(res, status, next, message);
  };
  try {
    const body = await readBody(req);
    const params = new URLSearchParams(body);
    next = safeNextPath(params.get("next"));
    if (loginBlocked(key)) {
      fail(429, "Preveč napačnih poskusov. Poskusi znova čez nekaj minut.");
      return;
    }
    const candidate = params.get("geslo") ?? "";
    if (!checkPassword(candidate)) {
      noteLoginFailure(key);
      fail(401, candidate ? "Napačno geslo. Poskusi znova." : "Vpiši geslo.");
      return;
    }
    loginAttempts.delete(key);
    if (json) {
      // The browser opens the destination with a separate GET navigation,
      // avoiding the form-submission redirect that stalled on iOS.
      send(res, 200, JSON.stringify({ ok: true, next }), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Set-Cookie": sessionCookie(req, createSessionToken()),
      });
      return;
    }
    res.writeHead(303, {
      Location: next,
      "Set-Cookie": sessionCookie(req, createSessionToken()),
      "Cache-Control": "no-store",
    });
    res.end();
  } catch {
    fail(400, "Prijava ni uspela. Poskusi znova.");
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
    res.setHeader("Permissions-Policy", "geolocation=(self)");

    if (url.pathname === "/prijava") {
      if (req.method === "POST") {
        await handleLogin(req, res);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, "Method not allowed");
        return;
      }
      if (isAuthenticated(req)) {
        res.writeHead(303, { Location: safeNextPath(url.searchParams.get("next")), "Cache-Control": "no-store" });
        res.end();
        return;
      }
      sendLogin(res, 200, safeNextPath(url.searchParams.get("next")));
      return;
    }

    const alertsRoute = isAlertsPath(url.pathname);
    const alertsMethod = alertsRoute && (req.method === "POST" || req.method === "PATCH" || req.method === "DELETE");
    const accountRoute = isAccountPath(url.pathname);
    const accountMethod = accountRoute && req.method === "POST";
    const resetRoute = isResetPath(url.pathname);
    const unsubRoute = isUnsubscribePath(url.pathname);
    const statsEvent = url.pathname === "/api/stats/event";
    if (req.method !== "GET" && req.method !== "HEAD" && !alertsMethod && !accountMethod && !(resetRoute && req.method === "POST") && !(unsubRoute && req.method === "POST") && !(statsEvent && req.method === "POST")) {
      send(res, 405, "Method not allowed");
      return;
    }

    if (url.pathname === "/robots.txt") {
      send(res, 200, ROBOTS_TXT, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache" });
      return;
    }

    if (!isAuthenticated(req) && !LOGIN_ASSETS.has(url.pathname) && url.pathname !== "/health" && url.pathname !== "/api/health") {
      if (url.pathname.startsWith("/api/")) {
        sendJson(res, 401, { error: "Potrebna je prijava" });
        return;
      }
      const next = resetRoute && url.pathname === "/ponastavitev" && req.method === "POST"
        ? await resetLoginPath(req)
        : safeNextPath(url.pathname + url.search);
      sendLogin(res, 401, next);
      return;
    }

    if (url.pathname === "/health" || url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, service: "kamere-smucisca" });
      return;
    }
    if (resetRoute || url.pathname === "/ponastavitev") {
      await handleReset(req, res, url);
      return;
    }
    if (unsubRoute) {
      await handleUnsubscribeRoute(req, res, url);
      return;
    }
    if (accountRoute) {
      await handleAccount(req, res, url);
      return;
    }
    if (alertsRoute) {
      await handleAlerts(req, res, url);
      return;
    }
    if (url.pathname === "/api/cameras") {
      await handleCameras(req, res);
      return;
    }
    const cameraMatch = url.pathname.match(/^\/api\/camera\/([^/]+)$/);
    if (cameraMatch) {
      await handleCamera(req, res, cameraMatch[1] || "", url);
      return;
    }
    const clipMatch = url.pathname.match(/^\/api\/clip\/([a-z0-9-]{2,40})$/);
    if (clipMatch) {
      if (!allowRequest(`clip:${clientKey(headersFrom(req))}`, 120, 60_000)) {
        sendJson(res, 429, { error: "Preveč zahtev" });
        return;
      }
      const clip = await resolveClip(clipMatch[1]!);
      if (clip) send(res, 302, null, { Location: clip, "Cache-Control": "no-store" });
      else send(res, 404, null, { "Cache-Control": "no-store" });
      return;
    }
    if (isStatsPath(url.pathname)) {
      await handleStats(req, res, url);
      return;
    }
    if (isTop10Path(url.pathname)) {
      await handleTop10(req, res, url);
      return;
    }
    if (url.pathname === "/api/location") {
      handleLocation(req, res);
      return;
    }
    if (url.pathname === "/api/piste-snow") {
      try {
        sendJson(res, 200, { reports: await getPisteSnow() }, "private, max-age=600");
      } catch {
        sendJson(res, 502, { error: "Podatkov o snegu na progah trenutno ni mogoče naložiti." });
      }
      return;
    }
    if (isEventsPath(url.pathname)) {
      await handleEvents(req, res);
      return;
    }
    const weatherMatch = url.pathname.match(/^\/api\/weather\/([^/]+)$/);
    if (weatherMatch) {
      await handleWeather(req, res, weatherMatch[1] || "");
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Ni najdeno" });
      return;
    }
    if (!SERVE_STATIC) {
      sendJson(res, 404, { error: "Ni najdeno" });
      return;
    }
    await serveStatic(res, url.pathname);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: "Napaka strežnika" });
  }
});

checkStorage()
  .then(() => loadAccounts())
  .then(() => {
    startDailyScheduler();
    server.listen(PORT, HOST, () => {
      console.log(`Smučišča posluša na http://${HOST}:${PORT}`);
    });
  })
  .catch((error) => {
    console.error("[shramba] zagon ni mogoč:", error);
    process.exit(1);
  });

// Ob novi objavi dokončaj začete zahteve in hitro sprosti trajni disk.
let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("[strežnik] " + signal + ": ustavljanje");
  const force = setTimeout(() => {
    server.closeAllConnections();
    process.exit(0);
  }, 5_000);
  force.unref();
  server.close(() => {
    clearTimeout(force);
    process.exit(0);
  });
  server.closeIdleConnections();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Accepting requests is disabled during shutdown; close connections as they become idle.
server.on("request", (req, res) => {
  if (!shuttingDown) return;
  res.setHeader("Connection", "close");
});
