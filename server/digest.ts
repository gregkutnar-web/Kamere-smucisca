import { camerasForResort, resortById } from "../lib/catalog.ts";
import { resortUrl, weatherCodeLabel } from "../lib/resorts.ts";
import { jpegSources } from "../lib/sources.ts";
import type { Camera } from "../lib/types.ts";
import { pisteDepthText, pisteSlopesText, pisteSourceText, type PisteSnow } from "../lib/piste-snow.ts";
import { pisteSnowFor } from "./piste-snow.ts";

/**
 * Jutranje obvestilo »Vsak dan zjutraj«: razmere (Open-Meteo), slika s kamere in povezava na video v živo.
 * Slike so zunanje javne povezave (YouTube, WhatsUpCams, ARSO, Vogel), ker je stran sama za geslom.
 */

export type DigestImage = { url: string; cameraId: string; view: string; source: string; kind: "video" | "slika" };

export type DigestConditions = {
  ok: boolean;
  temperature: number | null;
  apparent: number | null;
  weather: string | null;
  weatherCode: number | null;
  wind: number | null;
  snowDepthCm: number | null;
  newSnow24hCm: number | null;
  todayMax: number | null;
  todayMin: number | null;
  todayWeather: string | null;
  todaySnowCm: number | null;
  sunrise: string | null;
  elevation: number | null;
  fetchedAt: string;
};

export function siteOrigin(reqHost?: string, secure?: boolean): string {
  const env = process.env.APP_URL || process.env.PUBLIC_SITE_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? "https://" + process.env.RAILWAY_PUBLIC_DOMAIN : "");
  if (env) return env.replace(/\/+$/, "");
  if (reqHost) return (secure ? "https://" : "http://") + reqHost;
  return "https://kamere-smucisca-production.up.railway.app";
}

function imageFor(camera: Camera): DigestImage | null {
  if (camera.kind === "youtube" && camera.youtubeId) {
    return { url: `https://i.ytimg.com/vi/${camera.youtubeId}/maxresdefault_live.jpg`, cameraId: camera.id, view: camera.view, source: "YouTube", kind: "video" };
  }
  if (camera.kind === "hls" && camera.posterUrl) {
    return { url: camera.posterUrl, cameraId: camera.id, view: camera.view, source: camera.source.replace(/^vir:\s*/i, ""), kind: "video" };
  }
  const jpeg = jpegSources[camera.id];
  if ((camera.kind === "jpeg" || camera.kind === "panorama") && jpeg) {
    const url = camera.digestUrl ?? (jpeg.kind === "arso" ? jpeg.stableUrl : jpeg.url);
    return { url, cameraId: camera.id, view: camera.view, source: jpeg.kind === "arso" ? "ARSO" : jpeg.kind === "direct" ? jpeg.source : "Vogel", kind: "slika" };
  }
  return null;
}

/** Najprej sličica kamere z videom v živo, sicer mirujoča kamera (ARSO/Vogel). */
export function pickDigestImage(resortId: string): DigestImage | null {
  const list = camerasForResort(resortId);
  const order = [...list.filter((c) => c.kind === "youtube"), ...list.filter((c) => c.kind === "hls"), ...list.filter((c) => c.kind === "panorama" && !c.pan), ...list.filter((c) => c.kind === "jpeg"), ...list.filter((c) => c.kind === "panorama" && c.pan)];
  for (const camera of order) {
    const image = imageFor(camera);
    if (image) return image;
  }
  return null;
}

async function imageReachable(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(url, { method: "GET", headers: { Range: "bytes=0-0" }, signal: controller.signal });
      return response.ok && (response.headers.get("content-type") || "").startsWith("image/");
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

type Meteo = {
  elevation?: number;
  current?: { time?: string; temperature_2m?: number; apparent_temperature?: number; weather_code?: number; wind_speed_10m?: number; snow_depth?: number };
  hourly?: { time?: string[]; snowfall?: number[] };
  daily?: { time?: string[]; weather_code?: number[]; temperature_2m_max?: number[]; temperature_2m_min?: number[]; snowfall_sum?: number[]; sunrise?: string[] };
};

const condCache = new Map<string, { expiresAt: number; data: DigestConditions }>();

export async function fetchConditions(resortId: string): Promise<DigestConditions> {
  const cached = condCache.get(resortId);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  const resort = resortById[resortId];
  const empty: DigestConditions = {
    ok: false, temperature: null, apparent: null, weather: null, weatherCode: null, wind: null, snowDepthCm: null, newSnow24hCm: null,
    todayMax: null, todayMin: null, todayWeather: null, todaySnowCm: null, sunrise: null, elevation: null, fetchedAt: new Date().toISOString(),
  };
  if (!resort) return empty;
  const endpoint = new URL("https://api.open-meteo.com/v1/forecast");
  endpoint.searchParams.set("latitude", String(resort.lat));
  endpoint.searchParams.set("longitude", String(resort.lng));
  endpoint.searchParams.set("current", "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,snow_depth");
  endpoint.searchParams.set("hourly", "snowfall");
  endpoint.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,sunrise");
  endpoint.searchParams.set("past_days", "1");
  endpoint.searchParams.set("forecast_days", "1");
  endpoint.searchParams.set("timezone", "Europe/Ljubljana");
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let response: Response;
    try {
      response = await fetch(endpoint, { signal: controller.signal, headers: { Accept: "application/json" } });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) throw new Error("Open-Meteo HTTP " + response.status);
    const raw = (await response.json()) as Meteo;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const cur = raw.current ?? {};
    // Nov sneg v zadnjih 24 urah: vsota urnih padavin snega do trenutne ure.
    let newSnow: number | null = null;
    if (raw.hourly?.time && raw.hourly.snowfall && cur.time) {
      const nowHour = cur.time.slice(0, 13);
      let end = raw.hourly.time.findIndex((t) => t.slice(0, 13) >= nowHour);
      if (end < 0) end = raw.hourly.time.length - 1;
      const start = Math.max(0, end - 23);
      newSnow = 0;
      for (let i = start; i <= end; i++) newSnow += Number(raw.hourly.snowfall[i] ?? 0);
      newSnow = Math.round(newSnow * 10) / 10;
    }
    const days = raw.daily?.time ?? [];
    const today = days.length - 1;
    const depth = num(cur.snow_depth);
    const code = num(cur.weather_code);
    const data: DigestConditions = {
      ok: true,
      temperature: num(cur.temperature_2m),
      apparent: num(cur.apparent_temperature),
      weather: code === null ? null : weatherCodeLabel(code),
      weatherCode: code,
      wind: num(cur.wind_speed_10m),
      snowDepthCm: depth === null ? null : Math.round(depth * 100),
      newSnow24hCm: newSnow,
      todayMax: today >= 0 ? num(raw.daily?.temperature_2m_max?.[today]) : null,
      todayMin: today >= 0 ? num(raw.daily?.temperature_2m_min?.[today]) : null,
      todayWeather: today >= 0 && typeof raw.daily?.weather_code?.[today] === "number" ? weatherCodeLabel(raw.daily!.weather_code![today]!) : null,
      todaySnowCm: today >= 0 ? num(raw.daily?.snowfall_sum?.[today]) : null,
      sunrise: today >= 0 && raw.daily?.sunrise?.[today] ? raw.daily!.sunrise![today]!.slice(11, 16) : null,
      elevation: typeof raw.elevation === "number" ? Math.round(raw.elevation) : null,
      fetchedAt: new Date().toISOString(),
    };
    condCache.set(resortId, { expiresAt: Date.now() + 10 * 60 * 1000, data });
    return data;
  } catch (error) {
    console.error(`Jutranje obvestilo: vreme za ${resortId} ni dosegljivo:`, error);
    return empty;
  }
}

const esc = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const deg = (v: number | null) => (v === null ? "–" : `${Math.round(v)} °C`);
const cm = (v: number | null) => (v === null ? "–" : `${v < 10 && v % 1 !== 0 ? v.toFixed(1).replace(".", ",") : Math.round(v)} cm`);

function dateLabel(): string {
  return new Intl.DateTimeFormat("sl-SI", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/Ljubljana" }).format(new Date());
}

function timeLabel(): string {
  return new Intl.DateTimeFormat("sl-SI", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Ljubljana" }).format(new Date());
}


export type DigestSection = { resortId: string; resortName: string; link: string; image: DigestImage | null; conditions: DigestConditions; piste?: PisteSnow | null };

export type Digest = {
  resortIds: string[];
  resortId: string;
  resortName: string;
  subject: string;
  html: string;
  sms: string;
  link: string;
  image: DigestImage | null;
  conditions: DigestConditions;
  sections: DigestSection[];
};

function smsLine(name: string, c: DigestConditions): string {
  if (!c.ok) return name + ": razmere niso dosegljive";
  const parts = [
    c.temperature !== null ? deg(c.temperature) : null,
    c.weather ? c.weather.toLowerCase() : null,
    null,
    c.newSnow24hCm ? "nov sneg " + cm(c.newSnow24hCm) : null,
  ].filter(Boolean);
  return name + ": " + parts.join(", ");
}

/** Kratek SMS: ena vrstica na smučišče in ena povezava na koncu. */
export function renderSmsMulti(sections: DigestSection[], origin: string): string {
  const lines = sections.map((s) => smsLine(s.resortName, s.conditions));
  const link = sections.length === 1 ? sections[0]!.link : origin + "/";
  return "Jutranje razmere\n" + lines.join("\n") + "\nKamere: " + link;
}

export function renderSms(name: string, c: DigestConditions, link: string): string {
  return smsLine(name, c) + "\nKamere: " + link;
}

function sectionHtml(s: DigestSection, many: boolean): string {
  const { resortName, link, image, conditions: c } = s;
  const tile = (label: string, value: string, sub?: string) =>
    '<td width="50%" style="padding:6px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efece7;border-radius:16px;"><tr><td style="padding:14px 16px;">' +
    '<div style="font-size:12px;color:#5e5a55;font-weight:600;letter-spacing:.02em;">' + esc(label) + "</div>" +
    '<div style="font-size:22px;color:#1f1e1c;font-weight:700;margin-top:2px;">' + esc(value) + "</div>" +
    (sub ? '<div style="font-size:12px;color:#5e5a55;margin-top:2px;">' + esc(sub) + "</div>" : "") +
    "</td></tr></table></td>";
  const conditions = c.ok
    ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0">' +
      '<tr>' + tile("Temperatura", deg(c.temperature), c.apparent !== null ? "občutek " + deg(c.apparent) : undefined) + tile("Vreme", c.weather ?? "–", c.wind !== null ? "veter " + Math.round(c.wind) + " km/h" : undefined) + "</tr>" +
      '<tr>' + tile("Sneg na progah", pisteDepthText(s.piste), [pisteSlopesText(s.piste), pisteSourceText(s.piste)].filter(Boolean).join(" · ") || undefined) + tile("Nov sneg (24 h)", cm(c.newSnow24hCm)) + "</tr>" +
      "</table>" +
      '<p style="margin:10px 6px 0;font-size:14px;line-height:1.5;color:#5e5a55;">Danes: ' + esc((c.todayWeather ?? "–").toLowerCase()) + ", od " + esc(deg(c.todayMin)) + " do " + esc(deg(c.todayMax)) + (c.todaySnowCm ? ", napovedan sneg " + esc(cm(c.todaySnowCm)) : "") + (c.sunrise ? ", sončni vzhod ob " + esc(c.sunrise) : "") + ".</p>"
    : '<p style="margin:0 6px;font-size:15px;line-height:1.5;color:#5e5a55;">Vremenskih razmer trenutno ni bilo mogoče pridobiti. Poglejte kamero v živo.</p>';

  const imageBlock = image
    ? '<a href="' + esc(link) + '" style="display:block;text-decoration:none;">' +
      '<img src="' + esc(image.url) + '" width="552" alt="' + esc(resortName + " – " + image.view) + '" style="display:block;width:100%;max-width:552px;height:auto;border-radius:20px;border:0;" />' +
      "</a>" +
      '<p style="margin:8px 4px 0;font-size:12px;color:#5e5a55;">' + esc(image.view) + " · " + (image.kind === "video" ? "sličica kamere v živo" : "zadnja slika kamere") + " · vir: " + esc(image.source) + "</p>"
    : "";

  const heading = many
    ? '<tr><td style="padding:' + "22px 24px 0" + ';"><div style="border-top:1px solid #e3dfd8;padding-top:18px;"><h2 style="margin:0;font-size:22px;line-height:1.2;color:#1f1e1c;">' + esc(resortName) + "</h2></div></td></tr>"
    : "";
  return (
    heading +
    (image ? '<tr><td style="padding:16px 24px 4px;">' + imageBlock + "</td></tr>" : "") +
    '<tr><td style="padding:14px 18px 4px;">' + conditions + "</td></tr>" +
    '<tr><td align="center" style="padding:18px 24px 6px;">' +
    '<a href="' + esc(link) + '" style="display:inline-block;background:#0071e3;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:13px 26px;border-radius:999px;">▶ ' + (many ? esc(resortName) + ": kamere v živo" : "Poglej kamere v živo") + "</a>" +
    "</td></tr>" +
    '<tr><td align="center" style="padding:2px 24px ' + (many ? "14px" : "24px") + ';"><a href="' + esc(link) + '" style="font-size:13px;color:#0055b3;">' + esc(link.replace(/^https?:\/\//, "")) + "</a></td></tr>"
  );
}

export function renderEmailMulti(sections: DigestSection[], unsubscribeUrl?: string): string {
  const many = sections.length > 1;
  const names = sections.map((s) => s.resortName);
  const title = many ? "Jutranje razmere na smučiščih" : (names[0] ?? "") + " zjutraj";
  const preheader = sections.map((s) => smsLine(s.resortName, s.conditions)).join(" · ");
  return '<!doctype html>\n<html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>' + esc(title) + "</title></head>\n" +
    '<body style="margin:0;padding:0;background:#f4f2ef;font-family:-apple-system,BlinkMacSystemFont,\'SF Pro Display\',\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;">\n' +
    '<div style="display:none;max-height:0;overflow:hidden;">' + esc(preheader) + "</div>\n" +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ef;"><tr><td align="center" style="padding:24px 12px;">\n' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fbfaf8;border-radius:28px;overflow:hidden;">\n' +
    '  <tr><td style="padding:26px 24px 6px;">\n' +
    '    <div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0055b3;">Jutranje obvestilo · ' + esc(dateLabel()) + "</div>\n" +
    '    <h1 style="margin:6px 0 0;font-size:28px;line-height:1.15;color:#1f1e1c;">' + esc(title) + "</h1>\n" +
    '    <p style="margin:6px 0 0;font-size:14px;color:#5e5a55;">Razmere ob ' + esc(timeLabel()) + (many ? " · " + esc(names.join(", ")) : "") + "</p>\n" +
    "  </td></tr>\n" +
    sections.map((s) => sectionHtml(s, many)).join("\n") + "\n" +
    '  <tr><td style="padding:16px 24px;background:#efece7;font-size:12px;line-height:1.5;color:#5e5a55;">\n' +
    "    To sporočilo prejemate, ker ste na strani Smučišča vklopili »Vsak dan zjutraj« za " + esc(names.join(", ")) + ". Nastavitve spremenite v razdelku Moja obvestila." + (unsubscribeUrl ? ' <a href="' + esc(unsubscribeUrl) + '" style="color:#0055b3;">Odjava od obvestil</a>.' : "") + "<br>\n" +
    "    Vreme: Open-Meteo (modelska ocena).\n" +
    "  </td></tr>\n" +
    "</table>\n</td></tr></table>\n</body></html>";
}

export function renderEmail(d: { resortName: string; link: string; image: DigestImage | null; c: DigestConditions; origin: string }): string {
  return renderEmailMulti([{ resortId: "", resortName: d.resortName, link: d.link, image: d.image, conditions: d.c }]);
}

async function sectionFor(resortId: string, origin: string): Promise<DigestSection | null> {
  const resort = resortById[resortId];
  if (!resort) return null;
  const [conditions, piste, image] = await Promise.all([
    fetchConditions(resortId),
    pisteSnowFor(resortId).catch(() => null),
    (async () => {
      const picked = pickDigestImage(resortId);
      if (!picked) return null;
      if (picked.source === "YouTube" && !(await imageReachable(picked.url))) {
        const fallback = picked.url.replace("maxresdefault_live", "hqdefault_live");
        return (await imageReachable(fallback)) ? { ...picked, url: fallback } : null;
      }
      return picked;
    })(),
  ]);
  return { resortId, resortName: resort.name, link: origin + resortUrl(resortId), image, conditions, piste };
}

/** Jutranje obvestilo za eno ali več smučišč: razdelek za vsako smučišče. */
export async function composeDailyDigest(resortIds: string[], origin: string, unsubscribeUrl?: string): Promise<Digest | null> {
  const ids = [...new Set(resortIds)].filter((id) => resortById[id]);
  if (!ids.length) return null;
  const sections = (await Promise.all(ids.map((id) => sectionFor(id, origin)))).filter((s): s is DigestSection => Boolean(s));
  if (!sections.length) return null;
  const first = sections[0]!;
  const names = sections.map((s) => s.resortName);
  const c = first.conditions;
  const subject = sections.length === 1
    ? first.resortName + " zjutraj: " + (c.ok ? [c.weather, deg(c.temperature), c.newSnow24hCm ? "nov sneg " + cm(c.newSnow24hCm) : null].filter(Boolean).join(", ") : "jutranje razmere")
    : "Jutranje razmere: " + names.join(", ");
  return {
    resortIds: sections.map((s) => s.resortId),
    resortId: first.resortId,
    resortName: names.join(", "),
    subject,
    html: renderEmailMulti(sections, unsubscribeUrl),
    sms: renderSmsMulti(sections, origin),
    link: first.link,
    image: first.image,
    conditions: c,
    sections,
  };
}

export async function composeDigest(resortId: string, origin: string): Promise<Digest | null> {
  return composeDailyDigest([resortId], origin);
}
