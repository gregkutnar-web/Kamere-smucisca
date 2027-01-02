import { resorts } from "../lib/catalog.ts";
import { dataFile, readJson, writeJson } from "./storage.ts";

/**
 * Sneg na progah, kot ga sporočajo smučišča (naravni + umetni sneg).
 *
 * Glavni vir: Skiresort.com, poročila o snegu, ki jih posredujejo smučišča
 * (višina na vrhu in ob vznožju, odprte proge in žičnice, datum posodobitve).
 * Rezervni vir za slovenska smučišča: Snežni telefon (ena višina snežne odeje).
 * Modelske višine snega Open-Meteo ne uporabljamo kot sneg na progah.
 * Če je poročilo starejše od 4 dni ali ga ni, podatka ne prikažemo.
 */

import type { PisteSnow } from "../lib/piste-snow.ts";
export type { PisteSnow };

type Stored = { version: 1; fetchedAt: string; reports: Record<string, PisteSnow> };

const SKIRESORT: Record<string, string> = {
  krvavec: "krvavec",
  vogel: "vogel-bohinj",
  rogla: "rogla",
  "trije-kralji": "trije-kralji",
  "kranjska-gora": "kranjska-gora",
  "soriska-planina": "soriska-planina",
  "mariborsko-pohorje": "mariborsko-pohorje-maribor",
  kope: "kope",
  golte: "golte",
  cerkno: "cerkno",
  "stari-vrh": "stari-vrh",
  nassfeld: "nassfeld-hermagor",
  gerlitzen: "gerlitzen",
  "bad-kleinkirchheim": "bad-kleinkirchheim",
  "moelltaler-gletscher": "moelltal-glacier-moelltaler-gletscher",
  kreischberg: "kreischberg",
  obertauern: "obertauern",
  schladming: "schladming-planai-hochwurzen-hauser-kaibling-reiteralm-4-berge-skischaukel",
  saalbach: "saalbach-hinterglemm-leogang-fieberbrunn-skicircus",
  kitzbuehel: "kitzski-kitzbuehel-kirchberg",
  "zell-am-see-kaprun": "schmittenhoehe-zell-am-see",
  flachau: "snow-space-salzburg-flachau-wagrain-st-johann-alpendorf",
  zillertal: "mayrhofen-penken-ahorn-rastkogel-eggalm-mountopolis",
  soelden: "soelden",
  obergurgl: "gurgl-obergurgl-hochgurgl",
  ischgl: "ischgl-samnaun-silvretta-arena",
  "st-anton": "st-anton-st-christoph-stuben-lech-zuers-warth-schroecken-ski-arlberg",
  "lech-zuers": "st-anton-st-christoph-stuben-lech-zuers-warth-schroecken-ski-arlberg",
  tarvisio: "tarvisio-monte-lussari",
  "sella-nevea": "kanin-sella-nevea-bovec",
  zoncolan: "zoncolan-ravascletto-sutrio",
  piancavallo: "piancavallo",
  cortina: "cortina-dampezzo",
  "val-gardena": "val-gardena-groeden",
  "alta-badia": "alta-badia",
  kronplatz: "kronplatz-plan-de-corones",
  arabba: "arabba-marmolada",
  "val-di-fassa": "belvedere-col-rodella-ciampac-buffaure-canazei-campitello-alba-pozza-di-fassa",
  "madonna-di-campiglio": "madonna-di-campiglio-pinzolo-folgarida-marilleva",
  livigno: "livigno",
  bormio: "bormio-cima-bianca",
  cervinia: "zermatt-breuil-cervinia-valtournenche-matterhorn",
  courmayeur: "courmayeur-checrouit-val-veny",
  sestriere: "via-lattea-sestriere-sauze-doulx-san-sicario-claviere-montgenevre",
  "passo-tonale": "ponte-di-legno-tonale-presena-glacier-temu-pontedilegno-tonale",
  "ski-civetta": "civetta-alleghe-selva-di-cadore-palafavera-zoldo",
  "san-martino": "san-martino-di-castrozza",
  "tre-cime": "3-zinnen-dolomites-helm-stiergarten-rotwand-kreuzbergpass",
  plose: "plose-brixen-bressanone",
};

/** Snežni telefon: rezervni vir za slovenska smučišča. */
const SNEZNI: Record<string, string> = {
  krvavec: "krvavec",
  vogel: "vogel",
  rogla: "rogla",
  "trije-kralji": "trije-kralji",
  "kranjska-gora": "kranjska-gora",
  "soriska-planina": "soriska-planina",
  "mariborsko-pohorje": "mariborsko-pohorje",
  kope: "kope",
  golte: "golte",
  cerkno: "cerkno",
  "stari-vrh": "stari-vrh",
};

const TTL = 2 * 60 * 60_000;
const MAX_AGE_DAYS = 4;
const UA = "Mozilla/5.0 (compatible; KamereSmucisc/1.0; +https://skikamera.si)";
const FILE = dataFile("sneg-proge.json");

let memory: { expiresAt: number; reports: Record<string, PisteSnow> } | null = null;
let pending: Promise<Record<string, PisteSnow>> | null = null;

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function ljubljanaToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Ljubljana", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
}

function isFresh(updated: string | null, hasDepth: boolean): boolean {
  if (!updated || !hasDepth) return false;
  const age = daysBetween(updated, ljubljanaToday());
  return age >= -1 && age <= MAX_AGE_DAYS;
}

function field(html: string, name: string): string | null {
  const m = html.match(new RegExp('data-live-field="' + name + '"[^>]*>([\\s\\S]*?)</', "i"));
  if (!m) return null;
  return m[1]!.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
}

function cm(value: string | null): number | null {
  if (!value) return null;
  const m = value.replace(",", ".").match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n >= 0 && n < 1000 ? Math.round(n) : null;
}

function englishDate(value: string | null): string | null {
  if (!value) return null;
  const m = value.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[2]!.toLowerCase()];
  if (!month) return null;
  return m[3] + "-" + String(month).padStart(2, "0") + "-" + m[1]!.padStart(2, "0");
}

function slovenianDate(value: string | null): string | null {
  if (!value) return null;
  const m = value.match(/(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})/);
  if (!m) return null;
  return m[3] + "-" + m[2]!.padStart(2, "0") + "-" + m[1]!.padStart(2, "0");
}

function pair(label: string | null, unit: "km" | "lifts"): { open: number; total: number; pct: number | null } | null {
  if (!label) return null;
  const re = unit === "km" ? /([\d.,]+)\s+of\s+([\d.,]+)\s+km/i : /(\d+)\s+of\s+(\d+)\s+lifts/i;
  const m = label.match(re);
  if (!m) return null;
  const open = Number(m[1]!.replace(",", "."));
  const total = Number(m[2]!.replace(",", "."));
  if (!Number.isFinite(open) || !Number.isFinite(total) || total <= 0) return null;
  return { open, total, pct: Math.round((open / total) * 100) };
}

async function getHtml(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(15_000),
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en" },
      redirect: "follow",
    });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

function empty(resortId: string): PisteSnow {
  return {
    resortId, baseCm: null, topCm: null, slopesOpenKm: null, slopesTotalKm: null, slopesOpenPct: null,
    liftsOpen: null, liftsTotal: null, updated: null, source: "", sourceUrl: "", fresh: false,
  };
}

export function parseSkiresort(resortId: string, html: string, url: string): PisteSnow {
  const topCm = cm(field(html, "snowTop"));
  const baseCm = cm(field(html, "snowBase"));
  const updated = englishDate(field(html, "snowreportChangeDateLabel"));
  const slopes = pair(field(html, "slopeLabel"), "km");
  const lifts = pair(field(html, "liftLabel"), "lifts");
  const hasDepth = topCm !== null || baseCm !== null;
  return {
    resortId,
    baseCm,
    topCm,
    slopesOpenKm: slopes?.open ?? null,
    slopesTotalKm: slopes?.total ?? null,
    slopesOpenPct: slopes?.pct ?? null,
    liftsOpen: lifts?.open ?? null,
    liftsTotal: lifts?.total ?? null,
    updated,
    source: "Skiresort.com",
    sourceUrl: url,
    fresh: isFresh(updated, hasDepth),
  };
}

function textOf(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ");
}

export function parseSnezni(resortId: string, html: string, url: string): PisteSnow {
  const text = textOf(html);
  const depth = text.match(/(\d+)\s*cm\s*SNEŽNA ODEJA/i);
  const updatedMatch = text.match(/Zadnjič posodobljeno:\s*([0-9.\s]+)/i);
  const snow = depth ? cm(depth[1]!) : null;
  const updated = slovenianDate(updatedMatch?.[1] ?? null);
  return {
    resortId,
    baseCm: snow,
    topCm: snow,
    slopesOpenKm: null,
    slopesTotalKm: null,
    slopesOpenPct: null,
    liftsOpen: null,
    liftsTotal: null,
    updated,
    source: "Snežni telefon",
    sourceUrl: url,
    fresh: isFresh(updated, snow !== null),
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function refresh(): Promise<Record<string, PisteSnow>> {
  const ids = resorts.map((r) => r.id).filter((id) => SKIRESORT[id] || SNEZNI[id]);
  const reports: Record<string, PisteSnow> = {};
  await mapLimit(ids, 3, async (id) => {
    let report = empty(id);
    const slug = SKIRESORT[id];
    if (slug) {
      const url = "https://www.skiresort.com/en/ski-resort/" + slug + "/snow-report/";
      const html = await getHtml(url);
      if (html) report = parseSkiresort(id, html, url);
    }
    if (!report.fresh && SNEZNI[id]) {
      const url = "https://snezni-telefon.si/" + SNEZNI[id];
      const html = await getHtml(url);
      if (html) {
        const fallback = parseSnezni(id, html, url);
        if (fallback.fresh) {
          // Odprte proge ohranimo iz glavnega vira, če je ta svež, a brez višine snega.
          if (report.updated && isFresh(report.updated, true)) {
            fallback.slopesOpenKm = report.slopesOpenKm;
            fallback.slopesTotalKm = report.slopesTotalKm;
            fallback.slopesOpenPct = report.slopesOpenPct;
            fallback.liftsOpen = report.liftsOpen;
            fallback.liftsTotal = report.liftsTotal;
          }
          report = fallback;
        }
      }
    }
    reports[id] = report;
  });
  const stored: Stored = { version: 1, fetchedAt: new Date().toISOString(), reports };
  await writeJson(FILE, stored).catch((error) => console.error("[sneg] shranjevanje ni uspelo:", error instanceof Error ? error.message : error));
  const withData = Object.values(reports).filter((r) => r.fresh).length;
  console.log("[sneg] poročila osvežena, s podatkom: " + withData + "/" + ids.length);
  return reports;
}

async function loadDisk(): Promise<Stored | null> {
  try {
    const stored = await readJson<Stored>(FILE);
    return stored && stored.reports ? stored : null;
  } catch {
    return null;
  }
}

function recheck(reports: Record<string, PisteSnow>): Record<string, PisteSnow> {
  const out: Record<string, PisteSnow> = {};
  for (const [id, r] of Object.entries(reports)) {
    out[id] = { ...r, fresh: isFresh(r.updated, r.baseCm !== null || r.topCm !== null) };
  }
  return out;
}

export async function getPisteSnow(): Promise<Record<string, PisteSnow>> {
  return recheck(await loadPisteSnow());
}

async function loadPisteSnow(): Promise<Record<string, PisteSnow>> {
  const now = Date.now();
  if (memory && memory.expiresAt > now) return memory.reports;
  if (!pending) {
    pending = (async () => {
      if (!memory) {
        const disk = await loadDisk();
        if (disk) {
          const age = now - Date.parse(disk.fetchedAt);
          memory = { expiresAt: Date.parse(disk.fetchedAt) + TTL, reports: disk.reports };
          if (Number.isFinite(age) && age < TTL) return disk.reports;
        }
      }
      try {
        const reports = await refresh();
        memory = { expiresAt: Date.now() + TTL, reports };
        return reports;
      } catch (error) {
        console.error("[sneg] osvežitev ni uspela:", error instanceof Error ? error.message : error);
        if (memory) {
          memory.expiresAt = Date.now() + 15 * 60_000;
          return memory.reports;
        }
        return {};
      }
    })().finally(() => { pending = null; });
  }
  return pending;
}

export async function pisteSnowFor(resortId: string): Promise<PisteSnow | null> {
  const all = await getPisteSnow();
  return all[resortId] ?? null;
}

/** Besedilo višine: "30–35 cm", "35 cm" ali "ni podatka". */


/** Višina za oceno: povprečje vznožja in vrha. */
export function pisteScoreDepth(report: PisteSnow | null | undefined): number | null {
  if (!report || !report.fresh) return null;
  const vals = [report.baseCm, report.topCm].filter((v): v is number => v !== null);
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}
