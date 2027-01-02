import { pisteDepthText, pisteSlopesText, pisteSourceText, type PisteSnow } from "../lib/piste-snow.ts";
import { resortById } from "../lib/catalog.ts";
import { weatherCodeLabel } from "../lib/resorts.ts";
import { button, esc, mailShell } from "./mail.ts";

export type PowderConditions = {
  snow: number;
  temperature: number;
  wind: number;
  gust: number;
  elevation: number | null;
  sunny: boolean;
  morningWeather: string;
};

const cache = new Map<string, { expiresAt: number; data: PowderConditions | null }>();

type Raw = {
  elevation?: number;
  current?: { time?: string; temperature_2m?: number; wind_speed_10m?: number; wind_gusts_10m?: number };
  hourly?: { time?: string[]; snowfall?: (number | null)[]; temperature_2m?: (number | null)[]; wind_speed_10m?: (number | null)[]; wind_gusts_10m?: (number | null)[]; weather_code?: (number | null)[] };
};

/** Isti vir in ista višina kot pri obvestilu Nov sneg. */
export async function fetchPowderConditions(resortId: string): Promise<PowderConditions | null> {
  const known = cache.get(resortId);
  if (known && known.expiresAt > Date.now()) return known.data;
  const resort = resortById[resortId];
  if (!resort) return null;
  const endpoint = new URL("https://api.open-meteo.com/v1/forecast");
  endpoint.searchParams.set("latitude", String(resort.lat));
  endpoint.searchParams.set("longitude", String(resort.lng));
  endpoint.searchParams.set("current", "temperature_2m,wind_speed_10m,wind_gusts_10m");
  endpoint.searchParams.set("hourly", "snowfall,temperature_2m,wind_speed_10m,wind_gusts_10m,weather_code");
  endpoint.searchParams.set("past_days", "1");
  endpoint.searchParams.set("forecast_days", "1");
  endpoint.searchParams.set("timezone", "Europe/Ljubljana");
  let data: PowderConditions | null = null;
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Open-Meteo HTTP " + response.status);
    const raw = (await response.json()) as Raw;
    const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
    const cur = raw.current;
    const h = raw.hourly;
    if (!cur?.time || !h?.time || !h.snowfall || !num(cur.temperature_2m) || !num(cur.wind_speed_10m) || !num(cur.wind_gusts_10m)) throw new Error("Nepopolni vremenski podatki");
    const nowHour = cur.time.slice(0, 13);
    const end = h.time.findIndex((t) => t.slice(0, 13) === nowHour);
    if (end < 0) throw new Error("Manjka trenutna ura");
    // Ob prehodu na poletni čas manjka ena ura; vzamemo največ 24 razpoložljivih urnih vrednosti.
    const values = h.snowfall.slice(Math.max(0, end - 23), end + 1);
    if (!values.length || !values.every(num)) throw new Error("Manjkajo podatki o snegu");
    const today = cur.time.slice(0, 10);
    const gusts = [cur.wind_gusts_10m];
    const codes: number[] = [];
    for (let i = 0; i < h.time.length; i++) {
      const t = h.time[i]!;
      if (!t.startsWith(today)) continue;
      const hour = Number(t.slice(11, 13));
      if (hour >= 6 && hour <= 11) {
        const gust = h.wind_gusts_10m?.[i];
        if (!num(gust)) throw new Error("Manjka napoved vetra");
        gusts.push(gust);
      }
      if (hour >= 7 && hour <= 11) {
        const code = h.weather_code?.[i];
        if (num(code)) codes.push(code);
      }
    }
    const clear = codes.filter((code) => code === 0 || code === 1).length;
    const sunny = codes.length > 0 && clear >= Math.ceil(codes.length / 2);
    // Najpogostejše dopoldansko vreme za opis v sporočilu.
    const counts = new Map<number, number>();
    for (const code of codes) counts.set(code, (counts.get(code) ?? 0) + 1);
    const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    data = {
      snow: Math.round(values.reduce<number>((sum, v) => sum + (v ?? 0), 0) * 10) / 10,
      temperature: cur.temperature_2m,
      wind: cur.wind_speed_10m,
      gust: Math.max(...gusts),
      elevation: num(raw.elevation) ? Math.round(raw.elevation) : null,
      sunny,
      morningWeather: codes.length === 0 ? "–" : sunny ? "Sonce" : weatherCodeLabel(common!),
    };
  } catch (error) {
    console.error("[obvestila] vreme za Powder alert " + resortId + " ni dosegljivo:", error instanceof Error ? error.message : error);
  }
  cache.set(resortId, { expiresAt: Date.now() + (data ? 10 : 5) * 60_000, data });
  return data;
}

export function isPowder(c: PowderConditions | null, threshold = 20): c is PowderConditions {
  return Boolean(c && c.snow >= threshold && c.temperature <= -2 && c.gust < 40);
}

export function powderSubject(resortName: string, c: PowderConditions): string {
  return "Powder alert: " + resortName + " – " + Math.round(c.snow) + " cm svežega pršiča";
}

const decimal = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",").replace("-", "−");

export function renderPowderEmail(d: { resortName: string; link: string; imageUrl: string | null; imageLabel?: string; c: PowderConditions; unsubscribe: string; example?: boolean; piste?: PisteSnow | null }): string {
  const { c } = d;
  const tile = (label: string, value: string, sub: string) =>
    '<td width="50%" valign="top" style="padding:5px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efece7;border-radius:16px;"><tr><td valign="top" style="padding:12px 10px;">' +
    '<div style="font-size:12px;color:#5e5a55;font-weight:600;">' + esc(label) + "</div>" +
    '<div style="font-size:21px;color:#1f1e1c;font-weight:700;margin-top:2px;">' + esc(value) + "</div>" +
    '<div style="font-size:12px;line-height:1.4;color:#5e5a55;margin-top:2px;">' + esc(sub) + "</div></td></tr></table></td>";
  const lead = "V zadnjih 24 urah je na smučišču " + d.resortName + " zapadlo " + decimal(c.snow) + " cm svežega snega. Hladno je in veter ni premočan, zato so razmere dobre za smuko po pršiču.";
  const image = d.imageUrl
    ? '<p style="margin:16px 0 4px;"><a href="' + esc(d.link) + '"><img src="' + esc(d.imageUrl) + '" width="552" alt="' + esc(d.resortName) + '" style="display:block;width:100%;max-width:552px;height:auto;border-radius:18px;border:0;"></a></p>' +
      (d.imageLabel ? '<p style="margin:6px 0 0;font-size:12px;color:#5e5a55;">' + esc(d.imageLabel) + "</p>" : "")
    : "";
  const bonus = c.sunny
    ? '<p style="margin:14px 0 0;padding:12px 10px;background:#e8f2fd;border-radius:14px;color:#0055b3;font-weight:700;">☀️ Pršič + sonce: za dopoldne je napovedano pretežno jasno nebo.</p>'
    : "";
  const body =
    (d.example ? '<p style="display:inline-block;margin:0;padding:5px 12px;border-radius:999px;background:#fff0c2;color:#6b4c00;font-size:12px;font-weight:700;">PRIMER – izmišljeni vremenski podatki</p>' : "") +
    "<p>" + esc(lead) + "</p>" + image +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;table-layout:fixed;">' +
    "<tr>" + tile("Nov sneg", decimal(c.snow) + " cm", "v zadnjih 24 urah") + tile("Temperatura", decimal(c.temperature) + " °C", c.elevation !== null ? "na " + c.elevation + " m n. v." : "na smučišču") + "</tr>" +
    "<tr>" + tile("Veter", Math.round(c.wind) + " km/h", "sunki do " + Math.round(c.gust) + " km/h") + tile("Dopoldne", c.morningWeather, c.sunny ? "po napovedi" : "vremenska napoved") + "</tr>" +
    "</table>" +
    '<p style="margin:10px 6px 0;font-size:14px;line-height:1.5;color:#1f1e1c;">Sneg na progah: <strong>' + esc(pisteDepthText(d.piste)) + "</strong>" +
    (pisteSlopesText(d.piste) ? " · " + esc(pisteSlopesText(d.piste)) : "") +
    (pisteSourceText(d.piste) ? '<br><span style="font-size:12px;color:#5e5a55;">' + esc(pisteSourceText(d.piste)) + "</span>" : "") + "</p>" + bonus +
    '<div style="text-align:center;">' + button(d.link, "Poglej kamere v živo") + "</div>";
  const footer = "To sporočilo prejemate, ker ste vklopili Powder alert za " + esc(d.resortName) + '. <a href="' + esc(d.unsubscribe) + '" style="color:#0055b3;">Odjava od obvestil</a>.<br>Vreme: ' + (d.example ? "primer podatkov" : "Open-Meteo (modelska ocena)") + ".";
  return mailShell(powderSubject(d.resortName, c), body, footer);
}
