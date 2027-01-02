import type { IncomingMessage, ServerResponse } from "node:http";
import { resorts } from "../lib/catalog.ts";
import { weatherCodeLabel } from "../lib/resorts.ts";
import { pickDigestImage } from "./digest.ts";
import { cameraById } from "../lib/catalog.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import { getPisteSnow, pisteScoreDepth, type PisteSnow } from "./piste-snow.ts";

/**
 * Top 10 smučišč: ocena snežnih razmer in vremenske napovedi za danes, jutri in pojutrišnjem.
 *
 * Ocena je od 0 do 100 in je vsota šestih delov:
 *  1. Sneg na progah (do 30 točk): višina, ki jo sporoči smučišče (povprečje vznožja in vrha),
 *     0 cm = 0, 60 cm ali več = 30, vmes sorazmerno. Brez svežega poročila nevtralnih 15 točk.
 *     Dodatek za odprte proge: do 5 točk glede na delež odprtih prog.
 *  2. Nov sneg (do 25 točk): danes vsota zadnjih 24 ur, za prihodnja dneva napoved sneženja
 *     od prejšnjega dne ob 18.00 do izbranega dne ob 9.00 (čez noč). 20 cm ali več = 25.
 *  3. Sonce (do 15 točk): delež sončnih ur glede na dolžino dneva.
 *  4. Temperatura (do 15 točk): najbolje med −12 in −2 °C (15 točk); topleje od −2 °C
 *     izgubi 2 točki na stopinjo, hladneje od −12 °C izgubi 1,5 točke na stopinjo.
 *  5. Veter: najmočnejši sunki čez dan (8.00–17.00):
 *     - do 30 km/h: brez odbitka,
 *     - nad 30 do 50 km/h: od 0 do −10 točk,
 *     - nad 50 do 70 km/h: od −25 do −45 točk,
 *     - nad 70 km/h: −60 točk, končna ocena največ 15 (žičnice se verjetno ustavijo);
 *       taka smučišča so na lestvici za vsemi drugimi.
 *  6. Padavine čez dan, 8.00–17.00 (odšteje do 10 točk): dež −5 na mm (največ −10),
 *     sneženje čez dan −1 na cm zaradi slabše vidljivosti (največ −4).
 * Rezultat je omejen na 0–100. Upoštevamo samo lokacije, ki nimajo oznake rankable: false. Vreme, nov sneg, temperatura, veter in sonce so modelska ocena Open-Meteo na nadmorski višini lokacije smučišča. Sneg na progah je podatek smučišča (Skiresort.com, za slovenska smučišča tudi Snežni telefon).
 */

export type Top10Day = {
  date: string;
  score: number;
  snowDepthCm: number | null;
  newSnowCm: number | null;
  temperature: number | null;
  windGustKmh: number | null;
  windKmh: number | null;
  weatherCode: number | null;
  weather: string | null;
  sunShare: number | null;
  rainMm: number | null;
  daySnowCm: number | null;
  parts: { snow: number; fresh: number; sun: number; temp: number; wind: number; precip: number };
};

export type Top10Resort = {
  id: string;
  elevation: number | null;
  thumb: { cameraId: string; url: string } | null;
  days: (Top10Day | null)[];
  piste: PisteSnow | null;
};

type Payload = { updatedAt: string; dates: string[]; resorts: Top10Resort[]; source: string };

const TTL = 45 * 60_000;
const RETRY = 5 * 60_000;
let cache: { expiresAt: number; data: Payload } | null = null;
let pending: Promise<Payload> | null = null;

type Hourly = {
  time?: string[];
  temperature_2m?: (number | null)[];
  snowfall?: (number | null)[];
  rain?: (number | null)[];
  snow_depth?: (number | null)[];
  wind_speed_10m?: (number | null)[];
  wind_gusts_10m?: (number | null)[];
  weather_code?: (number | null)[];
};
type Daily = {
  time?: string[];
  weather_code?: (number | null)[];
  temperature_2m_max?: (number | null)[];
  temperature_2m_min?: (number | null)[];
  sunshine_duration?: (number | null)[];
  daylight_duration?: (number | null)[];
  wind_gusts_10m_max?: (number | null)[];
  wind_speed_10m_max?: (number | null)[];
};
type Raw = { elevation?: number; current?: { time?: string }; hourly?: Hourly; daily?: Daily };

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

function ljubljanaToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Ljubljana", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return g("year") + "-" + g("month") + "-" + g("day");
}

function addDays(date: string, n: number): string {
  return new Date(Date.parse(date + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
}

function sumWhere(h: Hourly, values: (number | null)[] | undefined, pick: (t: string) => boolean): number | null {
  if (!h.time || !values) return null;
  let sum = 0;
  let any = false;
  for (let i = 0; i < h.time.length; i++) {
    if (!pick(h.time[i]!)) continue;
    const v = values[i];
    if (num(v)) { sum += v; any = true; }
  }
  return any ? sum : null;
}

function valueAt(h: Hourly, values: (number | null)[] | undefined, key: string): number | null {
  if (!h.time || !values) return null;
  const i = h.time.findIndex((t) => t.slice(0, 13) === key.slice(0, 13));
  const v = i >= 0 ? values[i] : undefined;
  return num(v) ? v : null;
}

export function scoreDay(input: { snowDepthCm: number | null; slopesOpenPct?: number | null; newSnowCm: number | null; sunShare: number | null; temperature: number | null; gust: number | null; rainMm: number | null; daySnowCm: number | null }) {
  // Brez poročila smučišča nevtralna polovica točk, da manjkajoč podatek smučišča ne kaznuje.
  const snow = input.snowDepthCm === null ? 15 : 30 * clamp(input.snowDepthCm / 60, 0, 1);
  const openBonus = input.slopesOpenPct === null || input.slopesOpenPct === undefined ? 0 : 5 * clamp(input.slopesOpenPct / 100, 0, 1);
  const fresh = 25 * clamp((input.newSnowCm ?? 0) / 20, 0, 1);
  const sun = 15 * clamp(input.sunShare ?? 0, 0, 1);
  let temp = 0;
  if (input.temperature !== null) {
    const t = input.temperature;
    temp = t >= -12 && t <= -2 ? 15 : t > -2 ? Math.max(0, 15 - 2 * (t + 2)) : Math.max(0, 15 - 1.5 * (-12 - t));
  }
  const g = input.gust;
  let wind = 0;
  if (g !== null) {
    if (g <= 30) wind = 0;
    else if (g <= 50) wind = -10 * (g - 30) / 20;
    else if (g <= 70) wind = -25 - 20 * (g - 50) / 20;
    else wind = -60;
  }
  const rainPenalty = Math.min(10, 5 * (input.rainMm ?? 0));
  const snowPenalty = Math.min(4, input.daySnowCm ?? 0);
  const precip = -(rainPenalty + snowPenalty);
  const raw = clamp(snow + openBonus + fresh + sun + temp + wind + precip, 0, 100);
  const total = Math.round(g !== null && g > 70 ? Math.min(raw, 15) : raw);
  return { score: total, parts: { snow: r1(snow + openBonus), fresh: r1(fresh), sun: r1(sun), temp: r1(temp), wind: r1(wind), precip: r1(precip) } };
}

function daysFor(raw: Raw, today: string, nowKey: string, piste: PisteSnow | null): (Top10Day | null)[] {
  const h = raw.hourly ?? {};
  const d = raw.daily ?? {};
  const out: (Top10Day | null)[] = [];
  for (let k = 0; k < 3; k++) {
    const date = addDays(today, k);
    const di = d.time?.indexOf(date) ?? -1;
    if (di < 0 || !h.time) { out.push(null); continue; }
    const dayHours = (from: number, to: number) => (t: string) => t.startsWith(date) && Number(t.slice(11, 13)) >= from && Number(t.slice(11, 13)) <= to;

    // Samo sneg na progah, ki ga sporoči smučišče. Modelske višine ne prikazujemo.
    const snowDepthCm = pisteScoreDepth(piste);

    let newSnowCm: number | null;
    if (k === 0) {
      const end = h.time.findIndex((t) => t.slice(0, 13) === nowKey.slice(0, 13));
      if (end < 0 || !h.snowfall) newSnowCm = null;
      else {
        const vals = h.snowfall.slice(Math.max(0, end - 23), end + 1).filter(num);
        newSnowCm = vals.length ? r1(vals.reduce((a, b) => a + b, 0)) : null;
      }
    } else {
      const prev = addDays(date, -1);
      const v = sumWhere(h, h.snowfall, (t) => (t.startsWith(prev) && Number(t.slice(11, 13)) >= 18) || (t.startsWith(date) && Number(t.slice(11, 13)) <= 9));
      newSnowCm = v === null ? null : r1(v);
    }

    const temps: number[] = [];
    for (let i = 0; i < h.time.length; i++) {
      if (dayHours(9, 15)(h.time[i]!)) {
        const v = h.temperature_2m?.[i];
        if (num(v)) temps.push(v);
      }
    }
    let temperature = temps.length ? r1(temps.reduce((a, b) => a + b, 0) / temps.length) : null;
    if (temperature === null && num(d.temperature_2m_max?.[di]) && num(d.temperature_2m_min?.[di])) {
      temperature = r1((d.temperature_2m_max![di]! + d.temperature_2m_min![di]!) / 2);
    }

    const sun = d.sunshine_duration?.[di];
    const light = d.daylight_duration?.[di];
    const sunShare = num(sun) && num(light) && light > 0 ? Math.round(clamp(sun / light, 0, 1) * 100) / 100 : null;
    // Veter čez dan (8.00–17.00), ker nočni sunki ne vplivajo na smuko.
    const dayMax = (values: (number | null)[] | undefined) => {
      if (!h.time || !values) return null;
      const vals = h.time.map((t, i) => (dayHours(8, 17)(t) ? values[i] : null)).filter(num);
      return vals.length ? Math.max(...vals) : null;
    };
    const gustDay = dayMax(h.wind_gusts_10m);
    const windDay = dayMax(h.wind_speed_10m);
    const gust = gustDay !== null ? Math.round(gustDay) : num(d.wind_gusts_10m_max?.[di]) ? Math.round(d.wind_gusts_10m_max![di]!) : null;
    const wind = windDay !== null ? Math.round(windDay) : num(d.wind_speed_10m_max?.[di]) ? Math.round(d.wind_speed_10m_max![di]!) : null;
    const rain = sumWhere(h, h.rain, dayHours(8, 17));
    const daySnow = sumWhere(h, h.snowfall, dayHours(8, 17));
    const code = num(d.weather_code?.[di]) ? d.weather_code![di]! : null;
    const scored = scoreDay({ snowDepthCm, slopesOpenPct: piste && piste.fresh ? piste.slopesOpenPct : null, newSnowCm, sunShare, temperature, gust, rainMm: rain, daySnowCm: daySnow });
    out.push({
      date,
      score: scored.score,
      snowDepthCm,
      newSnowCm,
      temperature,
      windGustKmh: gust,
      windKmh: wind,
      weatherCode: code,
      weather: code === null ? null : weatherCodeLabel(code),
      sunShare,
      rainMm: rain === null ? null : r1(rain),
      daySnowCm: daySnow === null ? null : r1(daySnow),
      parts: scored.parts,
    });
  }
  return out;
}

async function fetchBatch(list: typeof resorts): Promise<Raw[]> {
  const endpoint = new URL("https://api.open-meteo.com/v1/forecast");
  endpoint.searchParams.set("latitude", list.map((r) => r.lat).join(","));
  endpoint.searchParams.set("longitude", list.map((r) => r.lng).join(","));
  endpoint.searchParams.set("hourly", "temperature_2m,snowfall,rain,snow_depth,wind_speed_10m,wind_gusts_10m,weather_code");
  endpoint.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,sunshine_duration,daylight_duration,wind_gusts_10m_max,wind_speed_10m_max");
  endpoint.searchParams.set("current", "temperature_2m");
  endpoint.searchParams.set("past_days", "1");
  endpoint.searchParams.set("forecast_days", "3");
  endpoint.searchParams.set("timezone", "Europe/Ljubljana");
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(15_000), headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Open-Meteo HTTP " + response.status);
  const json = (await response.json()) as Raw | Raw[];
  const arr = Array.isArray(json) ? json : [json];
  if (arr.length !== list.length) throw new Error("Open-Meteo: nepričakovano število lokacij");
  return arr;
}

async function build(): Promise<Payload> {
  const rankable = resorts.filter((r) => r.rankable !== false);
  const batches: (typeof resorts)[] = [];
  for (let i = 0; i < rankable.length; i += 20) batches.push(rankable.slice(i, i + 20));
  const [results, pisteAll] = await Promise.all([Promise.all(batches.map((b) => fetchBatch(b))), getPisteSnow().catch(() => ({} as Record<string, PisteSnow>))]);
  const today = ljubljanaToday();
  const out: Top10Resort[] = [];
  for (let b = 0; b < batches.length; b++) {
    for (let j = 0; j < batches[b]!.length; j++) {
      const resort = batches[b]![j]!;
      const raw = results[b]![j]!;
      const nowKey = raw.current?.time ?? today + "T08:00";
      const image = pickDigestImage(resort.id);
      let thumb: Top10Resort["thumb"] = null;
      if (image) {
        // Sličice YouTube in zunanjih virov naložimo neposredno; slike ARSO in Vogla posreduje naš strežnik.
        const proxied = /^https:\/\/(meteo\.arso\.gov\.si|vreme\.arso\.gov\.si|www\.vogel\.si|vogel\.si)\//.test(image.url);
        const yt = cameraById[image.cameraId]?.youtubeId;
        thumb = { cameraId: image.cameraId, url: image.source === "YouTube" && yt ? "https://i.ytimg.com/vi/" + yt + "/mqdefault.jpg" : proxied ? "/api/camera/" + encodeURIComponent(image.cameraId) : image.url };
      } else {
        thumb = null;
      }
      out.push({ id: resort.id, elevation: num(raw.elevation) ? Math.round(raw.elevation) : null, thumb, days: daysFor(raw, today, nowKey, pisteAll[resort.id] ?? null), piste: pisteAll[resort.id] ?? null });
    }
  }
  return { updatedAt: new Date().toISOString(), dates: [today, addDays(today, 1), addDays(today, 2)], resorts: out, source: "Open-Meteo" };
}

async function getTop10(): Promise<Payload> {
  const now = Date.now();
  if (cache && cache.expiresAt > now && cache.data.dates[0] === ljubljanaToday()) return cache.data;
  if (!pending) {
    pending = build()
      .then((data) => { cache = { expiresAt: Date.now() + TTL, data }; return data; })
      .catch((error) => {
        console.error("[top10] Open-Meteo ni dosegljiv:", error instanceof Error ? error.message : error);
        if (cache) { cache.expiresAt = Date.now() + RETRY; return cache.data; }
        throw error;
      })
      .finally(() => { pending = null; });
  }
  return pending;
}

function json(res: ServerResponse, status: number, payload: unknown, cacheControl = "no-store") {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cacheControl });
  res.end(JSON.stringify(payload));
}

function clientIp(req: IncomingMessage): string {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  return clientKey(headers);
}

export function isTop10Path(pathname: string): boolean {
  return pathname === "/api/top10" || pathname === "/api/places";
}

export async function handleTop10(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") { json(res, 405, { error: "Method not allowed" }); return; }
  if (!allowRequest("top10:" + clientIp(req), 90, 60_000)) { json(res, 429, { error: "Preveč zahtev" }); return; }

  if (url.pathname === "/api/top10") {
    try {
      json(res, 200, await getTop10(), "private, max-age=300");
    } catch {
      json(res, 502, { error: "Vremenskih podatkov trenutno ni mogoče naložiti." });
    }
    return;
  }

  const q = (url.searchParams.get("q") || "").trim().slice(0, 60);
  if (q.length < 2) { json(res, 200, { places: [] }); return; }
  try {
    const endpoint = new URL("https://geocoding-api.open-meteo.com/v1/search");
    endpoint.searchParams.set("name", q);
    endpoint.searchParams.set("count", "30");
    endpoint.searchParams.set("language", "sl");
    endpoint.searchParams.set("format", "json");
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(7000), headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("HTTP " + response.status);
    const data = (await response.json()) as { results?: { name?: string; latitude?: number; longitude?: number; country?: string; admin1?: string }[] };
    // Samo kraji v bližini Alp, da iskanje ne ponudi krajev z drugih celin.
    const places = (data.results ?? [])
      .filter((p) => p.name && num(p.latitude) && num(p.longitude))
      .filter((p) => p.latitude! >= 44 && p.latitude! <= 48.6 && p.longitude! >= 8.5 && p.longitude! <= 17.5)
      .map((p) => ({ name: p.name!, lat: p.latitude!, lng: p.longitude!, detail: [p.admin1, p.country].filter(Boolean).join(", ") }));
    json(res, 200, { places }, "private, max-age=3600");
  } catch {
    json(res, 502, { error: "Iskanje kraja trenutno ni mogoče." });
  }
}
