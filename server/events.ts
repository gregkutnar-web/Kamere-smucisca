import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { resortById } from "../lib/catalog.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import curatedJson from "./events-curated.json" with { type: "json" };
import fisSnapshot from "./events-fis-snapshot.json" with { type: "json" };

/**
 * Dogodki na smučiščih.
 * Viri: koledar FIS (tekme), uradne strani smučišč (Krvavec, Kreischberg, Saalbach, Flachau)
 * in ročno preverjen seznam velikih dogodkov (events-curated.json).
 * Osvežitev na 6 ur; zadnji uspešen rezultat je shranjen v DATA_DIR, da preživi ponovni zagon.
 */

export type EventType = "tekma" | "nocna" | "zabava" | "druzinski" | "drugo";

export type SkiEvent = {
  id: string;
  title: string;
  resortId: string;
  /** YYYY-MM-DD */
  start: string;
  /** YYYY-MM-DD, vključno */
  end: string;
  /** HH:MM, če je znan */
  time?: string;
  type: EventType;
  description: string;
  url: string;
  image?: string;
  source: string;
  /** Ponavljajoč se dogodek, npr. "vsako sredo" */
  recurrence?: string;
};

type SourceStatus = { id: string; name: string; ok: boolean; count: number; fetchedAt: string | null; error?: string };
type Payload = { updatedAt: string; today: string; events: SkiEvent[]; sources: SourceStatus[] };
type CacheFile = { savedAt: string; sources: Record<string, { fetchedAt: string; events: SkiEvent[] }> };

const TTL = 6 * 60 * 60 * 1000;
const RETRY = 30 * 60 * 1000;
const UA = "Mozilla/5.0 (compatible; skikamera.si events; +https://skikamera.si)";
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), ".data");
const CACHE_PATH = path.join(DATA_DIR, "dogodki-cache.json");

const SOURCE_NAMES: Record<string, string> = {
  fis: "FIS – koledar tekem",
  krvavec: "RTC Krvavec – dogodki",
  kreischberg: "Kreischberg – Events & Dates",
  saalbach: "Saalbach Hinterglemm – Events",
  flachau: "Flachau – Events",
  curated: "Ročno preverjeni veliki dogodki",
};

let memory: { expiresAt: number; data: Payload } | null = null;
let disk: CacheFile | null = null;
let diskLoaded = false;
let inflight: Promise<Payload> | null = null;

export function ljubljanaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Ljubljana", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#8217;|&rsquo;/g, "'")
    .replace(/&#8211;|&ndash;/g, "–")
    .replace(/&#8212;|&mdash;/g, "—")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

function shortText(s: string, max = 220): string {
  const t = decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 80)).replace(/[,;:\s]+$/, "") + " …";
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(25000),
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "sl,en;q=0.8" },
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return await response.text();
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => y + "-" + pad(m) + "-" + pad(d);

/* ───────────── FIS ───────────── */

const FIS_SECTORS = ["AL", "JP", "SB", "FS", "CC", "NK"];

/** Ime kraja v koledarju FIS → id smučišča na strani. Samo lokacije, ki so na strani. */
const FIS_PLACES: [RegExp, string][] = [
  [/^kranjska gora$/i, "kranjska-gora"],
  [/^planica$/i, "planica"],
  [/^soriska planina$/i, "soriska-planina"],
  [/^stari vrh$/i, "stari-vrh"],
  [/^rogla$/i, "rogla"],
  [/^krvavec$/i, "krvavec"],
  [/^nassfeld/i, "nassfeld"],
  [/^bad kleinkirchheim$/i, "bad-kleinkirchheim"],
  [/^kreischberg$/i, "kreischberg"],
  [/^obertauern$/i, "obertauern"],
  [/^tarvisio$/i, "tarvisio"],
  [/^sella nevea$/i, "sella-nevea"],
  [/^zoncolan/i, "zoncolan"],
  [/^piancavallo/i, "piancavallo"],
  [/^cortina d'ampezzo$/i, "cortina"],
  [/^(val gardena-groeden|gardena\/groeden|santa cristina val gardena)$/i, "val-gardena"],
  [/^badia\/abtei$/i, "alta-badia"],
  [/^kronplatz/i, "kronplatz"],
  [/^alleghe$/i, "ski-civetta"],
  [/^(val di fassa|fassa \| san giovanni.*)$/i, "val-di-fassa"],
  [/^(madonna di campiglio.*|pinzolo)$/i, "madonna-di-campiglio"],
  [/^schladming( planai)?$/i, "schladming"],
  [/^saalbach/i, "saalbach"],
  [/^kitzbuehel$/i, "kitzbuehel"],
  [/^flachau( \(aut\))?$/i, "flachau"],
  [/^mayrhofen( \(aut\))?$/i, "zillertal"],
  [/^soelden$/i, "soelden"],
  [/^obergurgl$/i, "obergurgl"],
  [/^ischgl$/i, "ischgl"],
  [/^st\. anton am arlberg$/i, "st-anton"],
  [/^lech(-zuers|\/zürs)?$/i, "lech-zuers"],
  [/^livigno$/i, "livigno"],
  [/^bormio$/i, "bormio"],
  [/^cervinia$/i, "cervinia"],
  [/^courmayeur$/i, "courmayeur"],
  [/^sestriere$/i, "sestriere"],
  [/^passo tonale/i, "passo-tonale"],
  [/^passo rolle/i, "san-martino"],
];

const SECTOR_NAMES: Record<string, string> = {
  AL: "alpskem smučanju",
  JP: "smučarskih skokih",
  SB: "deskanju na snegu",
  FS: "freestyle smučanju",
  CC: "smučarskem teku",
  NK: "nordijski kombinaciji",
};

const CATEGORY_NAMES: Record<string, string> = {
  WC: "Svetovni pokal",
  WSC: "Svetovno prvenstvo",
  EC: "Evropski pokal",
  COC: "Celinski pokal",
  FIS: "Tekma FIS",
  NJR: "Tekma FIS",
  NJC: "Tekma FIS",
  NC: "Državno prvenstvo",
  JUN: "Mladinska tekma",
  CHI: "Otroška tekma",
  UNI: "Univerzijada",
  CIT: "Tekma FIS",
  FESA: "Tekma FIS",
  ECP: "Evropski pokal",
  NCJ: "Državno prvenstvo",
};

const DISCIPLINES: Record<string, string> = {
  DH: "smuk",
  SG: "superveleslalom",
  GS: "veleslalom",
  SL: "slalom",
  AC: "kombinacija",
  PGS: "paralelni veleslalom",
  PSL: "paralelni slalom",
  PRT: "ekipna tekma",
  BA: "big air",
  SS: "slopestyle",
  HP: "halfpipe",
  SX: "smučarski kros",
  SBX: "deskarski kros",
  BXT: "ekipni kros",
  IND: "posamična tekma",
  TE: "ekipna tekma",
  MO: "grbine",
  DM: "paralelne grbine",
  AE: "akrobatski skoki",
};

function joinSl(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return items.slice(0, -1).join(", ") + " in " + items[items.length - 1];
}

function fisTitle(sector: string, cats: string[], discs: string[], genders: string): string {
  const main = cats.find((c) => c !== "TRA" && c !== "QUA") ?? cats[0] ?? "FIS";
  let base = CATEGORY_NAMES[main] ?? "Tekma " + main;
  if (main === "WC" && sector === "AL") base = "Svetovni pokal";
  const names = [...new Set(discs.map((d) => DISCIPLINES[d]).filter(Boolean))];
  const sport = SECTOR_NAMES[sector] ?? "";
  let title = base;
  if (sector === "AL" || sector === "SB") title += names.length ? " v " + joinSl(names) : " v " + sport;
  else title += " v " + sport;
  if (genders === "M") title += " – moški";
  else if (genders === "W") title += " – ženske";
  else if (genders === "MW") title += " – moški in ženske";
  return title;
}

function parseFisPage(html: string, sector: string, season: number): SkiEvent[] {
  const out: SkiEvent[] = [];
  const parts = html.split(/<div class="table-row[^"]*"/).slice(1);
  for (const p of parts) {
    const id = (p.match(/eventid=(\d+)/) || [])[1];
    const head = p.match(/data-navstart="(\d+)" data-navend="(\d+)" data-navmonth="(\d+)"/);
    if (!id || !head) continue;
    if (/status__item_cancelled" title="Cancelled"/.test(p)) continue;
    const toks = p.replace(/<[^>]+>/g, "\n").split("\n").map((t) => decodeEntities(t).trim()).filter(Boolean);
    const ni = toks.findIndex((t, i) => i >= 5 && i + 1 < toks.length && toks[i + 1] === sector && /^[A-Z]{3}$/.test(t));
    if (ni < 0) continue;
    let j = ni - 1;
    while (j > 0 && toks[j] === "live") j--;
    const place = toks[j];
    const resortId = FIS_PLACES.find(([re]) => re.test(place))?.[1];
    if (!resortId || !resortById[resortId]) continue;
    const cat = toks[ni + 2] ?? "";
    const disc = toks[ni + 3] ?? "";
    const genders = [...new Set(toks.slice(ni + 4).filter((t) => t === "W" || t === "M"))].sort().reverse().join("");
    const month = Number(head[3]);
    const year = month >= 7 ? season - 1 : season;
    const start = iso(year, month, Number(head[1]));
    const end = iso(year, month, Number(head[2]));
    const cats = cat.split("•").map((c) => c.trim()).filter(Boolean);
    const discs = disc.split(/\s+/).map((d) => d.replace(/^\d+x/, "")).filter(Boolean);
    const resortName = resortById[resortId].name;
    out.push({
      id: "fis-" + sector + "-" + id,
      title: fisTitle(sector, cats, discs, genders),
      resortId,
      start,
      end,
      type: "tekma",
      description: "Uradni koledar FIS: " + place.replace(/ \(AUT\)$/, "") + " · " + [cat, disc].filter(Boolean).join(" · ") + (resortName ? "" : ""),
      url: "https://www.fis-ski.com/DB/general/event-details.html?sectorcode=" + sector + "&eventid=" + id + "&seasoncode=" + season,
      source: "FIS",
    });
  }
  return out;
}

async function fetchFis(): Promise<SkiEvent[]> {
  const today = ljubljanaToday();
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const season = m >= 7 ? y + 1 : y;
  const months: string[] = [];
  for (let k = 0; k < 4; k++) {
    const mm = ((m - 1 + k) % 12) + 1;
    months.push(pad(mm));
  }
  const urls: { url: string; sector: string }[] = [];
  for (const s of FIS_SECTORS) {
    for (const mm of months) {
      const yy = Number(mm) >= 7 ? season - 1 : season;
      urls.push({ url: "https://www.fis-ski.com/DB/general/calendar-results.html?sectorcode=" + s + "&seasoncode=" + season + "&seasonmonth=" + mm + "-" + yy, sector: s });
    }
  }
  // Omejimo sočasne prenose, ker so strani koledarja FIS velike.
  const results: SkiEvent[][] = [];
  const errors: string[] = [];
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      const job = urls[next++];
      try {
        let html: string;
        try { html = await fetchText(job.url); }
        catch (first) {
          if (results.length === 0 && errors.length >= 2) throw first;
          await new Promise((r) => setTimeout(r, 800));
          html = await fetchText(job.url);
        }
        results.push(parseFisPage(html, job.sector, season));
      } catch (err) {
        const e = err as Error & { cause?: { code?: string } };
        errors.push(e.message + (e.cause?.code ? " (" + e.cause.code + ")" : ""));
      }
      // Če FIS s strežnika sploh ni dosegljiv, ne čakamo na vse strani.
      if (results.length === 0 && errors.length >= 3) { next = urls.length; }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (results.length === 0) {
    const reason = [...new Set(errors)].join("; ");
    console.warn("[dogodki] FIS ni dosegljiv:", reason);
    throw new Error("FIS ni dosegljiv" + (reason ? ": " + reason : ""));
  }
  if (errors.length) {
    console.warn("[dogodki] Del koledarja FIS ni dosegljiv:", [...new Set(errors)].join("; "));
    // Ne nadomestimo popolnega seznama z delnim.
    throw new Error("Del koledarja FIS ni dosegljiv");
  }
  const map = new Map<string, SkiEvent>();
  for (const r of results) for (const e of r) map.set(e.id, e);
  // Big Air na Kreischbergu je v koledarju dvakrat (deskanje in freestyle) – združimo.
  const list = [...map.values()];
  const merged: SkiEvent[] = [];
  for (const e of list) {
    const ba = (x: SkiEvent) => /big air/i.test(x.title) || /BA\b/.test(x.description);
    const dup = merged.find((x) => x.resortId === e.resortId && x.start === e.start && ba(x) && ba(e) && (/big air/i.test(x.title) || /big air/i.test(e.title)));
    if (dup) {
      dup.title = dup.title.replace(/ v freestyle smučanju| v deskanju na snegu/, " – freestyle smučanje in deskanje");
      continue;
    }
    merged.push({ ...e });
  }
  // Ista mladinska tekma je včasih v koledarju freestyle in deskanja.
  const unique: SkiEvent[] = [];
  for (const e of merged) {
    const disc = (e.description.match(/\b\d+x[A-Z]{2}(?:\s+\d+x[A-Z]{2})*\b/) || [])[0] ?? "";
    const dup = disc && unique.find((x) => x.resortId === e.resortId && x.start === e.start && x.end === e.end && x.description.includes(disc) && /mladinska/i.test(x.title) && /mladinska/i.test(e.title));
    if (dup) {
      if (/slopestyle/i.test(e.title + " " + dup.title) && !/slopestyle/i.test(dup.title)) dup.title = e.title;
      continue;
    }
    unique.push(e);
  }
  return unique;
}

/* ───────────── Krvavec ───────────── */

const SL_MONTHS: Record<string, number> = {
  januar: 1, februar: 2, marec: 3, april: 4, maj: 5, junij: 6, julij: 7, avgust: 8, september: 9, oktober: 10, november: 11, december: 12,
};

function parseSlDate(text: string): { start: string; end: string } | null {
  const t = text.toLowerCase().replace(/\s+/g, " ").trim();
  let m = t.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})$/);
  if (m) { const d = iso(Number(m[3]), Number(m[2]), Number(m[1])); return { start: d, end: d }; }
  m = t.match(/^(\d{1,2})\.\s*(?:-|–|in|&)\s*(\d{1,2})\.\s*([a-zčšž]+)\s*(\d{4})$/);
  if (m && SL_MONTHS[m[3]]) { const mo = SL_MONTHS[m[3]]; return { start: iso(Number(m[4]), mo, Number(m[1])), end: iso(Number(m[4]), mo, Number(m[2])) }; }
  m = t.match(/^(\d{1,2})\.\s*([a-zčšž]+)\s*(\d{4})$/);
  if (m && SL_MONTHS[m[2]]) { const d = iso(Number(m[3]), SL_MONTHS[m[2]], Number(m[1])); return { start: d, end: d }; }
  return null;
}

function classify(title: string): EventType {
  const t = title.toLowerCase();
  if (/nočn[a-zčšž]* smuk|night ski|nachtskilauf|flutlicht/.test(t)) return "nocna";
  if (/tekm|pokal|cup|race|rennen|prvenstv|championship|weltcup|fis |games|challenge|ski wm|snowmania|marat/.test(t)) return "tekma";
  if (/otro|kids|family|družin|druzin|božičk|dedek mraz|pust|ferien|mini dj|šola smučanja|tecaj|tečaj|vrtec/.test(t)) return "druzinski";
  if (/après|apres|party|žur|zur|koncert|concert|dj|band|live|show|glasb|silvestrovanje|festival|opening|welcome|winterzauber|zabav|ples/.test(t)) return "zabava";
  return "drugo";
}

async function fetchKrvavec(): Promise<SkiEvent[]> {
  const base = "https://www.rtc-krvavec.si/";
  const html = await fetchText(base + "dogodki-novice-reportaze");
  const a = html.indexOf("AKTUALNI DOGODKI");
  const z = html.indexOf("ARHIV DOGODKOV");
  if (a < 0) throw new Error("Krvavec: ni razdelka z aktualnimi dogodki");
  const section = html.slice(a, z > a ? z : undefined);
  const out: SkiEvent[] = [];
  const re = /<div class="col-lg-4 col-sm-6 event-item([^"]*)">\s*<a href="([^"]+)">([\s\S]*?)<\/a>/g;
  for (const m of section.matchAll(re)) {
    if (/d-none/.test(m[1])) continue;
    const inner = m[3];
    const title = stripTags((inner.match(/<h5>([\s\S]*?)<\/h5>/) || [])[1] ?? "");
    const dateText = stripTags((inner.match(/<h5>[\s\S]*?<\/h5>\s*<p>([\s\S]*?)<\/p>/) || [])[1] ?? "");
    const dates = parseSlDate(dateText);
    if (!title || !dates) continue;
    const img = (inner.match(/<img src="([^"]+)"/) || [])[1];
    const href = m[2];
    out.push({
      id: "krvavec-" + href.replace(/[^a-z0-9-]/gi, ""),
      title: title.replace(/^APRÈS-SKI:\s*/i, "Après-ski: ").replace(/\bApres ski\b/i, "après-ski"),
      resortId: "krvavec",
      start: dates.start,
      end: dates.end,
      type: classify(title),
      description: "",
      url: /^https?:/.test(href) ? href : base + href,
      image: img ? (/^https?:/.test(img) ? img : base + img) : undefined,
      source: "RTC Krvavec",
    });
  }
  return out;
}

/* ───────────── Kreischberg ───────────── */

const EN_MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

const KREISCHBERG_TITLES: [RegExp, string, EventType][] = [
  [/^Pisten Welcome Show$/i, "Pisten Welcome Show – predstavitev šol in parada teptalcev", "zabava"],
  [/^BIG AIR World Cup$/i, "Svetovni pokal v big airu – freestyle smučanje in deskanje", "tekma"],
  [/^Snowmania Raiffeisen Skitag$/i, "Snowmania – Raiffeisen smučarski dan", "druzinski"],
  [/^Ferien-Opening/i, "Ferien-Opening z Antenne Steiermark in brezplačnim testom smuči", "druzinski"],
  [/^Handwerk Ski WM$/i, "Svetovno prvenstvo v smučanju za obrtnike", "tekma"],
];

const KREISCHBERG_DESC: Record<string, string> = {
  "Pisten Welcome Show": "Predstavitvene vožnje smučarskih in deskarskih šol, šov in parada teptalcev.",
  "BIG AIR World Cup": "Svetovni pokal v big airu za freestyle smučarje in deskarje, finala zvečer pod reflektorji. Spremljevalni program z glasbenimi skupinami in DJ-ji. Vstop prost.",
  "Radio Steiermark Winterzauber": "Radio Steiermark Winterzauber v živo iz Kastanienbara, od 12. do 15. ure.",
  "Snowmania Raiffeisen Skitag": "Raiffeisen smučarski dan Snowmania na Kreischbergu.",
  "Ferien-Opening": "Otvoritev počitnic z Antenne Steiermark in brezplačnim testom smuči Intersport Pintar.",
  "Handwerk Ski WM": "Svetovno prvenstvo v smučanju za obrtnice in obrtnike: tekmovanje, zabava in ekipni duh.",
};

async function fetchKreischberg(): Promise<SkiEvent[]> {
  const page = "https://www.kreischberg.at/en/events/";
  const html = await fetchText(page);
  const items = html.split('<div class="item post-id-').slice(1);
  if (items.length === 0) throw new Error("Kreischberg: ni dogodkov");
  const out: SkiEvent[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    const postId = (it.match(/^(\d+)/) || [])[1] ?? "";
    const clean = it.replace(/<(picture|img)[\s\S]*?(<\/picture>|\/>)/g, "");
    const toks = clean.replace(/<[^>]+>/g, "\n").split("\n").map((t) => decodeEntities(t).trim()).filter(Boolean);
    const mi = toks.findIndex((t, i) => EN_MONTHS[t.toLowerCase()] && /^\d{1,2}$/.test(toks[i - 1] ?? "") && /^\d{4}$/.test(toks[i + 1] ?? ""));
    if (mi < 0) continue;
    const date = iso(Number(toks[mi + 1]), EN_MONTHS[toks[mi].toLowerCase()], Number(toks[mi - 1]));
    let k = mi + 2;
    let time: string | undefined;
    if (/^\d{1,2}:\d{2}$/.test(toks[k] ?? "")) { time = toks[k].padStart(5, "0"); k++; }
    let location = "";
    if (/^Location\b/.test(toks[k] ?? "")) {
      const loc = toks[k];
      if (loc.includes("|")) { location = loc.split("|").slice(1).join("|").trim(); k++; }
      else { location = toks[k + 1] ?? ""; k += 2; }
    }
    const title = toks[k] ?? "";
    if (!title) continue;
    const descParts: string[] = [];
    for (let q = k + 1; q < toks.length && q < k + 5; q++) {
      if (/^(Mehr Infos?|More Info|World Championships & World Cups)$/i.test(toks[q])) break;
      descParts.push(toks[q]);
    }
    const link = (it.match(/href="(https?:\/\/[^"]+)"/) || [])[1];
    const img = (it.match(/<img[^>]*\ssrc="([^"]+)"/) || [])[1];
    const mapped = KREISCHBERG_TITLES.find(([re]) => re.test(title));
    const id = "kreischberg-" + postId;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: mapped ? mapped[1] : title,
      resortId: "kreischberg",
      start: date,
      end: date,
      time,
      type: mapped ? mapped[2] : classify(title),
      description: [location ? "Lokacija: " + location : "", KREISCHBERG_DESC[title] ?? descParts.join(" · ")].filter(Boolean).join(" · "),
      url: link && !/uploads/.test(link) ? link : page,
      image: img,
      source: "Kreischberg",
    });
  }
  return out;
}

/* ───────────── Saalbach ───────────── */

const SAALBACH_EXCLUDE = /hike|hiking|snow ?shoe|walk|padel|mountain bike|bike|balance|recovery|farmers|markt|market|ausstellung|exhibition/i;

async function fetchSaalbach(): Promise<SkiEvent[]> {
  const html = await fetchText("https://www.saalbach.com/en/events");
  const blocks = [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)];
  const out: SkiEvent[] = [];
  for (const b of blocks) {
    let data: unknown;
    try { data = JSON.parse(b[1]); } catch { continue; }
    const items = Array.isArray(data) ? data : [data];
    for (const raw of items) {
      const it = raw as Record<string, unknown>;
      if (!it || typeof it !== "object" || !/Event/.test(String(it["@type"] ?? ""))) continue;
      const name = decodeEntities(String(it.name ?? "")).trim();
      const startRaw = String(it.startDate ?? "");
      if (!name || !/^\d{4}-\d{2}-\d{2}/.test(startRaw)) continue;
      if (SAALBACH_EXCLUDE.test(name)) continue;
      const endRaw = String(it.endDate ?? startRaw);
      const start = startRaw.slice(0, 10);
      const end = /^\d{4}-\d{2}-\d{2}/.test(endRaw) ? endRaw.slice(0, 10) : start;
      const time = startRaw.slice(11, 16);
      const url = String(it.url ?? "https://www.saalbach.com/en/events");
      const image = typeof it.image === "string" ? it.image : Array.isArray(it.image) ? String(it.image[0]) : undefined;
      out.push({
        id: "saalbach-" + (url.match(/_e_(\d+)/)?.[1] ?? name.toLowerCase().replace(/[^a-z0-9]+/g, "-")) + "-" + start,
        title: name,
        resortId: "saalbach",
        start,
        end: end < start ? start : end,
        time: time && time !== "00:00" ? time : undefined,
        type: classify(name),
        description: shortText(String(it.description ?? "")),
        url,
        image,
        source: "Saalbach Hinterglemm",
      });
    }
  }
  if (out.length === 0 && blocks.length === 0) throw new Error("Saalbach: ni strukturiranih podatkov");
  return out;
}

/* ───────────── Flachau ───────────── */

async function fetchFlachau(): Promise<SkiEvent[]> {
  const html = await fetchText("https://www.flachau.com/en/events.html");
  const groups = html.split('<p class="uASdvG_groupDate">').slice(1);
  if (groups.length === 0) throw new Error("Flachau: ni seznama");
  const out: SkiEvent[] = [];
  const seen = new Set<string>();
  for (const g of groups) {
    const label = stripTags(g.slice(0, g.indexOf("</p>")));
    const dm = label.match(/(\d{1,2}), (\d{4})$/);
    const monthName = (label.match(/(January|February|March|April|May|June|July|August|September|October|November|December)/) || [])[1];
    if (!dm || !monthName) continue;
    const month = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].indexOf(monthName) + 1;
    const date = iso(Number(dm[2]), month, Number(dm[1]));
    for (const t of g.split('<div class="R1rsUG_teaser">').slice(1)) {
      const href = (t.match(/class="R1rsUG_link" href="([^"]+)"/) || [])[1] ?? "";
      const title = stripTags((t.match(/class="R1rsUG_link" href="[^"]+">([\s\S]*?)<\/a>/) || [])[1] ?? "");
      if (!title) continue;
      const timeRaw = stripTags((t.match(/R1rsUG_dateTimeDurationString[\s\S]*?<span>([\s\S]*?)<\/span>/) || [])[1] ?? "");
      const tm = timeRaw.match(/(\d{1,2}):(\d{2})/);
      const place = stripTags((t.match(/R1rsUG_address"><p>[\s\S]*?<span>([\s\S]*?)<\/span>/) || [])[1] ?? "");
      const desc = shortText((t.match(/R1rsUG_description">([\s\S]*?)<\/div>/) || [])[1] ?? "");
      const img = (t.match(/<img[^>]*\ssrc="([^"]+)"/) || [])[1];
      const key = title + "|" + date;
      if (seen.has(key)) continue;
      seen.add(key);
      const slug = href.split("?")[0].replace(/[^a-z0-9]+/gi, "-");
      out.push({
        id: "flachau-" + slug + "-" + date,
        title,
        resortId: "flachau",
        start: date,
        end: date,
        time: tm ? tm[1].padStart(2, "0") + ":" + tm[2] : undefined,
        type: classify(title),
        description: [place, desc].filter(Boolean).join(" · "),
        url: href ? new URL(href, "https://www.flachau.com/").toString() : "https://www.flachau.com/en/events.html",
        image: img,
        source: "Flachau",
      });
    }
  }
  return out;
}

/* ───────────── Ročno preverjeni dogodki ───────────── */

type Curated = {
  id: string;
  title: string;
  resortId: string;
  start: string;
  end?: string;
  time?: string;
  type: EventType;
  description: string;
  url: string;
  source: string;
  recurrence?: { freq: "daily" | "weekly"; weekdays?: number[]; from: string; until: string; except?: string[] };
};

function addDays(date: string, n: number): string {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function weekday(date: string): number {
  return new Date(date + "T12:00:00Z").getUTCDay();
}

function curatedEvents(today: string): SkiEvent[] {
  const out: SkiEvent[] = [];
  for (const c of curatedJson as Curated[]) {
    if (!resortById[c.resortId]) continue;
    if (c.recurrence) {
      const from = c.recurrence.from > today ? c.recurrence.from : today;
      const horizon = addDays(today, 120);
      const until = c.recurrence.until < horizon ? c.recurrence.until : horizon;
      for (let d = from; d <= until; d = addDays(d, 1)) {
        if (c.recurrence.freq === "weekly" && !(c.recurrence.weekdays ?? []).includes(weekday(d))) continue;
        if (c.recurrence.except?.includes(d)) continue;
        out.push({ id: c.id + "-" + d, title: c.title, resortId: c.resortId, start: d, end: d, time: c.time, type: c.type, description: c.description, url: c.url, source: c.source, recurrence: c.recurrence.freq === "daily" ? "vsak dan" : "vsak teden" });
      }
      continue;
    }
    out.push({ id: c.id, title: c.title, resortId: c.resortId, start: c.start, end: c.end ?? c.start, time: c.time, type: c.type, description: c.description, url: c.url, source: c.source });
  }
  return out;
}

/* ───────────── Združevanje in predpomnilnik ───────────── */

async function loadDisk() {
  if (diskLoaded) return;
  diskLoaded = true;
  try { disk = JSON.parse(await readFile(CACHE_PATH, "utf8")) as CacheFile; } catch { disk = { savedAt: "", sources: {} }; }
  const snapshot = fisSnapshot as { fetchedAt: string; events: SkiEvent[] };
  if (!disk!.sources.fis || disk!.sources.fis.fetchedAt < snapshot.fetchedAt) disk!.sources.fis = snapshot;
}
async function saveDisk() {
  if (!disk) return;
  try { await mkdir(DATA_DIR, { recursive: true }); await writeFile(CACHE_PATH, JSON.stringify(disk)); } catch { /* shramba ni na voljo */ }
}

const FETCHERS: Record<string, () => Promise<SkiEvent[]>> = {
  fis: fetchFis,
  krvavec: fetchKrvavec,
  kreischberg: fetchKreischberg,
  saalbach: fetchSaalbach,
  flachau: fetchFlachau,
};

async function refresh(): Promise<Payload> {
  await loadDisk();
  const today = ljubljanaToday();
  const statuses: SourceStatus[] = [];
  const ids = Object.keys(FETCHERS);
  const results = await Promise.allSettled(ids.map((id) => FETCHERS[id]()));
  const all: SkiEvent[] = [];
  results.forEach((r, i) => {
    const id = ids[i];
    if (r.status === "fulfilled") {
      disk!.sources[id] = { fetchedAt: new Date().toISOString(), events: r.value };
      statuses.push({ id, name: SOURCE_NAMES[id], ok: true, count: r.value.length, fetchedAt: disk!.sources[id].fetchedAt });
    } else {
      const prev = disk!.sources[id];
      statuses.push({ id, name: SOURCE_NAMES[id], ok: false, count: prev?.events.length ?? 0, fetchedAt: prev?.fetchedAt ?? null, error: String((r.reason as Error)?.message ?? r.reason) });
    }
    all.push(...(disk!.sources[id]?.events ?? []));
  });
  disk!.savedAt = new Date().toISOString();
  await saveDisk();
  const curated = curatedEvents(today);
  statuses.push({ id: "curated", name: SOURCE_NAMES.curated, ok: true, count: curated.length, fetchedAt: null });
  all.push(...curated);

  // Odstranimo dvojnike: ista lokacija in isti dan, če gre za tekmo iz FIS in iz strani smučišča.
  const fisKeys = new Set(all.filter((e) => e.source === "FIS").map((e) => e.resortId + "|" + e.start));
  const fisRanges = all.filter((e) => e.source === "FIS");
  const deduped = all.filter((e) => {
    if (e.source === "FIS" || e.type !== "tekma") return true;
    if (fisKeys.has(e.resortId + "|" + e.start)) return false;
    return !fisRanges.some((f) => f.resortId === e.resortId && f.start <= e.start && e.start <= f.end && /svetovni pokal|world cup|evropski pokal|europacup/i.test(e.title + " " + f.title));
  });

  // Ponavljajoče se dogodke (npr. nočna smuka vsak dan) pokažemo samo enkrat, z naslednjim terminom.
  const seenRecurring = new Set<string>();
  const collapsed = deduped.filter((e) => {
    if (!e.recurrence || e.end < today) return true;
    const key = e.resortId + "|" + e.title;
    if (seenRecurring.has(key)) return false;
    seenRecurring.add(key);
    return true;
  });

  const events = collapsed
    .filter((e) => e.end >= today && e.start <= "2027-04-30")
    .sort((a, b) => a.start.localeCompare(b.start) || (a.time ?? "").localeCompare(b.time ?? "") || a.title.localeCompare(b.title));
  const anyFail = statuses.some((s) => !s.ok);
  const data: Payload = { updatedAt: new Date().toISOString(), today, events, sources: statuses };
  memory = { expiresAt: Date.now() + (anyFail ? RETRY : TTL), data };
  return data;
}

export async function getEvents(): Promise<Payload> {
  if (memory && memory.expiresAt > Date.now() && memory.data.today === ljubljanaToday()) return memory.data;
  if (!inflight) inflight = refresh().finally(() => { inflight = null; });
  if (memory) return memory.data; // star podatek vrnemo takoj, osvežitev teče v ozadju
  return inflight;
}

export function isEventsPath(pathname: string): boolean {
  return pathname === "/api/dogodki";
}

export async function handleEvents(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  if (!allowRequest("dogodki:" + clientKey(headers), 90, 60_000)) {
    res.writeHead(429, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Preveč zahtev" }));
    return;
  }
  try {
    const data = await getEvents();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=300" });
    res.end(JSON.stringify(data));
  } catch {
    res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Dogodkov trenutno ni mogoče naložiti." }));
  }
}
