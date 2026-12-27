import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getCameraImage, getCameraStatus, isJpegCamera } from "../lib/camera-fetch.ts";
import { jpegSources } from "../lib/sources.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import type { CameraStatus } from "../lib/types.ts";

const HOST = "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const SERVE_STATIC = process.env.SERVE_STATIC !== "0";
const ID_PATTERN = /^[a-z0-9-]{2,40}$/;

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
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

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
    "Content-Type": "image/jpeg",
    "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
    "X-Captured-At": image.capturedAt ?? "",
  });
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
        "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
      });
      return;
    } catch {
      // Try the next candidate, then fall through to the app shell.
    }
  }

  try {
    const body = await readFile(path.join(DIST, "index.html"));
    send(res, 200, body, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    });
  } catch {
    send(res, 503, "Aplikacija še ni zgrajena.");
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (req.method !== "GET" && req.method !== "HEAD") {
      send(res, 405, "Method not allowed");
      return;
    }

    if (url.pathname === "/health" || url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, service: "kamere-smucisca" });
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

server.listen(PORT, HOST, () => {
  console.log(`Smučišča posluša na http://${HOST}:${PORT}`);
});
