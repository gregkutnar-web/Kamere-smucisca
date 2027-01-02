import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { currentSession, loadAccounts } from "./accounts-store.ts";
import { DATA_DIR, dataFile, readJson, writeJson } from "./storage.ts";
import { allowRequest } from "../lib/rate-limit.ts";
import { resortById, cameraById } from "../lib/catalog.ts";
import { closedResortById } from "../lib/closed-resorts.ts";

/**
 * Lastna statistika obiskov (brez zunanjih storitev, brez piškotkov za statistiko).
 *
 * Surovi dogodki: /data/statistika/dogodki-LLLL-MM-DD.ndjson (ena vrstica na dogodek).
 * Dnevni povzetki: /data/statistika/povzetki.json (ostanejo tudi po brisanju surovih dogodkov).
 * Obiskovalec = zgoščena vrednost IP + brskalnik + dnevna naključna sol. Surovih IP ne shranjujemo,
 * sol se vsak dan zamenja, zato istega obiskovalca med dnevi ni mogoče povezati.
 */

export type StatEvent = {
  t: string;
  d: string;
  type: string;
  id?: string;
  label?: string;
  q?: string;
  closed?: boolean;
  v: string;
  dev: "telefon" | "tablica" | "racunalnik";
  br: string;
  ref?: string;
  cc?: string;
  user?: boolean;
};

type DaySummary = {
  visits: number;
  visitors: string[];
  types: Record<string, number>;
  tabs: Record<string, number>;
  resorts: Record<string, number>;
  cameras: Record<string, number>;
  searches: Record<string, number>;
  closedSearches: Record<string, number>;
  devices: Record<string, number>;
  browsers: Record<string, number>;
  referrers: Record<string, number>;
  countries: Record<string, number>;
  events: Record<string, number>;
  ics: number;
  shares: number;
  logins: number;
  registrations: number;
  emails: Record<string, number>;
  emailsFailed: Record<string, number>;
};

type Summaries = { version: 1; days: Record<string, DaySummary> };

const DIR = path.join(DATA_DIR, "statistika");
const SUMMARY_FILE = path.join(DIR, "povzetki.json");
const SALT_FILE = path.join(DIR, "sol.json");
const RAW_DAYS = 90;
const SUMMARY_DAYS = 400;

const CLIENT_TYPES = new Set(["page", "tab", "resort", "camera", "search", "event_open", "event_ics", "event_share", "favorite"]);
const BOT_RE = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|headless|lighthouse|pagespeed|pingdom|uptime|monitor|curl|wget|python-requests|axios|go-http|scrapy|phantom|puppeteer|playwright/i;

export function ljubljanaDay(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Ljubljana", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function addDays(day: string, n: number): string {
  return new Date(Date.parse(day + "T12:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return ((Array.isArray(v) ? v[0] : v) || "").split(",")[0]!.trim();
}

function clientIp(req: IncomingMessage): string {
  return header(req, "x-real-ip") || header(req, "x-forwarded-for") || req.socket.remoteAddress || "unknown";
}

export function deviceOf(ua: string): StatEvent["dev"] {
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) return "tablica";
  if (/mobi|iphone|ipod|android|windows phone/i.test(ua)) return "telefon";
  return "racunalnik";
}

export function browserOf(ua: string): string {
  if (/edg(e|a|ios)?\//i.test(ua)) return "Edge";
  if (/samsungbrowser/i.test(ua)) return "Samsung Internet";
  if (/opr\/|opera/i.test(ua)) return "Opera";
  if (/firefox|fxios/i.test(ua)) return "Firefox";
  if (/chrome|crios/i.test(ua)) return "Chrome";
  if (/safari/i.test(ua)) return "Safari";
  return "Drugo";
}

function isBot(ua: string): boolean {
  return !ua || BOT_RE.test(ua);
}

/* ---------- Sol ---------- */
let saltCache: { day: string; salt: string } | null = null;
async function dailySalt(day: string): Promise<string> {
  if (saltCache && saltCache.day === day) return saltCache.salt;
  let stored: { day: string; salt: string } | null = null;
  try { stored = await readJson(SALT_FILE); } catch { stored = null; }
  if (!stored || stored.day !== day || !stored.salt) {
    stored = { day, salt: randomBytes(24).toString("hex") };
    await mkdir(DIR, { recursive: true });
    await writeJson(SALT_FILE, stored).catch(() => undefined);
  }
  saltCache = stored;
  return stored.salt;
}

async function visitorId(req: IncomingMessage, day: string): Promise<string> {
  const salt = await dailySalt(day);
  return createHash("sha256").update(salt + "|" + clientIp(req) + "|" + header(req, "user-agent")).digest("hex").slice(0, 16);
}

/* ---------- Skrbnik ---------- */
/** Skrbnik: naslovi iz ADMIN_EMAILS (ločeni z vejico), sicer najstarejši profil. */
export async function adminInfo(): Promise<{ emails: string[]; rule: "ADMIN_EMAILS" | "najstarejsi" }> {
  const env = (process.env.ADMIN_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (env.length) return { emails: env, rule: "ADMIN_EMAILS" };
  const store = await loadAccounts();
  const oldest = Object.values(store.users).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  return { emails: oldest ? [oldest.email] : [], rule: "najstarejsi" };
}

export async function isAdminRequest(req: IncomingMessage): Promise<boolean> {
  const session = await currentSession(req);
  if (!session) return false;
  const admin = await adminInfo();
  return admin.emails.includes(session.user.email.toLowerCase());
}

/* ---------- Zapisovanje ---------- */
let summaries: Summaries | null = null;
let queue: Promise<void> = Promise.resolve();
let lastPrune = "";

function emptyDay(): DaySummary {
  return {
    visits: 0, visitors: [], types: {}, tabs: {}, resorts: {}, cameras: {}, searches: {}, closedSearches: {},
    devices: {}, browsers: {}, referrers: {}, countries: {}, events: {}, ics: 0, shares: 0, logins: 0, registrations: 0,
    emails: {}, emailsFailed: {},
  };
}

function bump(map: Record<string, number>, key: string | undefined, n = 1) {
  if (!key) return;
  map[key] = (map[key] ?? 0) + n;
}

async function loadSummaries(): Promise<Summaries> {
  if (summaries) return summaries;
  let stored: Summaries | null = null;
  try { stored = await readJson<Summaries>(SUMMARY_FILE); } catch { stored = null; }
  summaries = stored && stored.days ? stored : { version: 1, days: {} };
  return summaries;
}

function apply(day: DaySummary, e: StatEvent) {
  bump(day.types, e.type);
  switch (e.type) {
    case "page":
      day.visits += 1;
      if (!day.visitors.includes(e.v)) day.visitors.push(e.v);
      bump(day.devices, e.dev);
      bump(day.browsers, e.br);
      bump(day.referrers, e.ref || "neposredno");
      if (e.cc) bump(day.countries, e.cc);
      break;
    case "tab": bump(day.tabs, e.id); break;
    case "resort": bump(day.resorts, e.id); break;
    case "camera": bump(day.cameras, e.id); break;
    case "search":
      bump(day.searches, e.q);
      if (e.closed) bump(day.closedSearches, e.q);
      break;
    case "event_open": bump(day.events, e.label || e.id); break;
    case "event_ics": day.ics += 1; break;
    case "event_share": day.shares += 1; break;
    case "login": day.logins += 1; break;
    case "register": day.registrations += 1; break;
    case "email": bump(day.emails, e.id); break;
    case "email_failed": bump(day.emailsFailed, e.id); break;
  }
}

async function prune(today: string) {
  if (lastPrune === today) return;
  lastPrune = today;
  const cutoff = addDays(today, -RAW_DAYS);
  try {
    for (const name of await readdir(DIR)) {
      const m = name.match(/^dogodki-(\d{4}-\d{2}-\d{2})\.ndjson$/);
      if (m && m[1]! < cutoff) await unlink(path.join(DIR, name)).catch(() => undefined);
    }
  } catch { /* mapa še ne obstaja */ }
  const s = await loadSummaries();
  const keep = addDays(today, -SUMMARY_DAYS);
  for (const d of Object.keys(s.days)) if (d < keep) delete s.days[d];
}

function record(e: StatEvent): Promise<void> {
  queue = queue.then(async () => {
    await mkdir(DIR, { recursive: true });
    await appendFile(path.join(DIR, "dogodki-" + e.d + ".ndjson"), JSON.stringify(e) + "\n", "utf8");
    const s = await loadSummaries();
    const day = (s.days[e.d] ??= emptyDay());
    apply(day, e);
    await prune(e.d);
    await writeJson(SUMMARY_FILE, s);
  }).catch((error) => console.error("[statistika] zapis ni uspel:", error instanceof Error ? error.message : error));
  return queue;
}

function base(req: IncomingMessage, day: string, v: string): Pick<StatEvent, "t" | "d" | "v" | "dev" | "br"> {
  const ua = header(req, "user-agent");
  return { t: new Date().toISOString(), d: day, v, dev: deviceOf(ua), br: browserOf(ua) };
}

function country(req: IncomingMessage): string | undefined {
  const c = (header(req, "cf-ipcountry") || header(req, "x-vercel-ip-country") || header(req, "x-country-code")).toUpperCase();
  return /^[A-Z]{2}$/.test(c) && c !== "XX" ? c : undefined;
}

function refHost(value: unknown, req: IncomingMessage): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
    const own = [header(req, "host"), header(req, "x-forwarded-host")].map((h) => h.toLowerCase().replace(/:\d+$/, "").replace(/^www\./, ""));
    if (!host || own.includes(host)) return undefined;
    return host.slice(0, 80);
  } catch {
    return undefined;
  }
}

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Prijava ali registracija profila. */
export async function trackAccount(req: IncomingMessage, type: "login" | "register", email: string): Promise<void> {
  try {
    const ua = header(req, "user-agent");
    if (isBot(ua)) return;
    const admin = await adminInfo();
    if (admin.emails.includes(email.toLowerCase())) return;
    const day = ljubljanaDay();
    const v = await visitorId(req, day);
    await record({ ...base(req, day, v), type, user: true });
  } catch { /* statistika ne sme motiti prijave */ }
}

/** Poslana e-pošta (kind: jutranje, powder, nov-sneg, sonce, ponastavitev, drugo). */
export function trackEmail(kind: string, ok: boolean): void {
  const day = ljubljanaDay();
  void record({ t: new Date().toISOString(), d: day, type: ok ? "email" : "email_failed", id: kind, v: "", dev: "racunalnik", br: "" });
}

export function emailKind(subject: string): string {
  if (/^Ponastavitev gesla/i.test(subject)) return "ponastavitev";
  if (/^Powder alert/i.test(subject)) return "powder";
  if (/^Nov sneg/i.test(subject)) return "nov-sneg";
  if (/^Sonce/i.test(subject)) return "sonce";
  if (/zjutraj|Jutranje/i.test(subject)) return "jutranje";
  return "drugo";
}

/* ---------- Branje surovih dogodkov (za zadnje prijave) ---------- */
async function readRaw(day: string): Promise<StatEvent[]> {
  try {
    const text = await readFile(path.join(DIR, "dogodki-" + day + ".ndjson"), "utf8");
    return text.split("\n").filter(Boolean).map((line) => { try { return JSON.parse(line) as StatEvent; } catch { return null; } }).filter((e): e is StatEvent => Boolean(e));
  } catch {
    return [];
  }
}

/* ---------- Povzetek za skrbniško stran ---------- */
function top(map: Record<string, number>, n = 10): { key: string; count: number }[] {
  return Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([key, count]) => ({ key, count }));
}
function merge(into: Record<string, number>, from: Record<string, number>) {
  for (const [k, v] of Object.entries(from)) into[k] = (into[k] ?? 0) + v;
}

const TAB_LABELS: Record<string, string> = { kamere: "Kamere (Domov)", top10: "Top 10", zemljevid: "Zemljevid", novice: "Novice", dogodki: "Dogodki", priljubljene: "Priljubljene", obvestila: "Obvestila" };
const DEV_LABELS: Record<string, string> = { telefon: "Telefon", tablica: "Tablica", racunalnik: "Računalnik" };
const EMAIL_LABELS: Record<string, string> = { jutranje: "Jutranje obvestilo", powder: "Powder alert", "nov-sneg": "Nov sneg", sonce: "Sonce", ponastavitev: "Ponastavitev gesla", drugo: "Drugo" };

async function alertsStats() {
  let store: { owners?: Record<string, { resortId: string; snow: boolean; powder?: boolean; sun: boolean; ops?: boolean; daily: boolean; dailyResorts?: string[]; paused?: boolean }[]> } | null = null;
  try { store = await readJson(dataFile("obvestila.json")); } catch { store = null; }
  const counts = { jutranje: 0, "nov-sneg": 0, sonce: 0, powder: 0, skupaj: 0 };
  const resorts: Record<string, number> = {};
  for (const list of Object.values(store?.owners ?? {})) {
    for (const a of list) {
      if (a.paused) continue;
      let any = false;
      if (a.daily) { counts.jutranje += 1; any = true; for (const id of a.dailyResorts ?? []) if (resortById[id]) bump(resorts, id); }
      if (a.snow) { counts["nov-sneg"] += 1; any = true; }
      if (a.sun) { counts.sonce += 1; any = true; }
      if (a.powder) { counts.powder += 1; any = true; }
      if (!a.daily && (a.snow || a.sun || a.powder || a.ops) && resortById[a.resortId]) bump(resorts, a.resortId);
      if (any) counts.skupaj += 1;
    }
  }
  return { counts, resorts: top(resorts, 10).map((r) => ({ name: resortById[r.key]?.name ?? r.key, count: r.count })) };
}

export async function buildStats(days: number) {
  await queue;
  const s = await loadSummaries();
  const today = ljubljanaDay();
  const range = (n: number) => Array.from({ length: n }, (_, i) => addDays(today, -(n - 1 - i)));
  const sumRange = (list: string[]) => {
    let visits = 0;
    let visitors = 0;
    for (const d of list) {
      const day = s.days[d];
      if (!day) continue;
      visits += day.visits;
      visitors += day.visitors.length;
    }
    return { visits, visitors };
  };

  const acc = emptyDay();
  const chart: { day: string; visits: number; visitors: number }[] = [];
  for (const d of range(days)) {
    const day = s.days[d];
    chart.push({ day: d, visits: day?.visits ?? 0, visitors: day?.visitors.length ?? 0 });
    if (!day) continue;
    for (const k of ["tabs", "resorts", "cameras", "searches", "closedSearches", "devices", "browsers", "referrers", "countries", "events", "emails", "emailsFailed"] as const) merge(acc[k], day[k]);
    acc.ics += day.ics; acc.shares += day.shares; acc.logins += day.logins; acc.registrations += day.registrations;
  }

  // Profili
  const users = Object.values((await loadAccounts()).users);
  const perDay: Record<string, number> = {};
  for (const u of users) bump(perDay, ljubljanaDay(new Date(u.createdAt)));
  const week = range(days).filter((_, i, arr) => (arr.length - 1 - i) % 7 === 0);
  const newPerDay = range(Math.min(days, 30)).map((d) => ({ day: d, count: perDay[d] ?? 0 }));
  const newPerWeek = week.map((end) => {
    let count = 0;
    for (let i = 0; i < 7; i++) count += perDay[addDays(end, -i)] ?? 0;
    return { from: addDays(end, -6), to: end, count };
  }).reverse();
  const inPeriod = range(days);
  const newInPeriod = inPeriod.reduce((n, d) => n + (perDay[d] ?? 0), 0);

  const logins: { t: string; dev: string; br: string }[] = [];
  for (let i = 0; i < Math.min(RAW_DAYS, 30) && logins.length < 15; i++) {
    const raw = await readRaw(addDays(today, -i));
    for (const e of raw.reverse()) {
      if (e.type === "login" || e.type === "register") {
        logins.push({ t: e.t, dev: DEV_LABELS[e.dev] ?? e.dev, br: e.br });
        if (logins.length >= 15) break;
      }
    }
  }

  const admin = await adminInfo();
  return {
    days,
    today: sumRange([today]),
    week: sumRange(range(7)),
    month: sumRange(range(30)),
    chart,
    tabs: top(acc.tabs, 10).map((r) => ({ name: TAB_LABELS[r.key] ?? r.key, count: r.count })),
    resorts: top(acc.resorts, 15).map((r) => ({ name: closedResortById(r.key)?.name ?? resortById[r.key]?.name ?? r.key, count: r.count })),
    cameras: top(acc.cameras, 15).map((r) => {
      const c = cameraById[r.key];
      const resort = c ? resortById[c.resortId]?.name : undefined;
      return { name: c ? (resort ? resort + " · " : "") + c.view : r.key, count: r.count };
    }),
    searches: top(acc.searches, 15).map((r) => ({ name: r.key, count: r.count })),
    closedSearches: top(acc.closedSearches, 10).map((r) => ({ name: r.key, count: r.count })),
    devices: top(acc.devices, 5).map((r) => ({ name: DEV_LABELS[r.key] ?? r.key, count: r.count })),
    browsers: top(acc.browsers, 8).map((r) => ({ name: r.key, count: r.count })),
    referrers: top(acc.referrers, 10).map((r) => ({ name: r.key, count: r.count })),
    countries: top(acc.countries, 10).map((r) => ({ name: r.key, count: r.count })),
    profiles: { total: users.length, newInPeriod, newPerDay, newPerWeek, logins, loginsInPeriod: acc.logins, registrationsInPeriod: acc.registrations },
    alerts: await alertsStats(),
    emails: {
      sent: top(acc.emails, 10).map((r) => ({ name: EMAIL_LABELS[r.key] ?? r.key, count: r.count })),
      failed: top(acc.emailsFailed, 10).map((r) => ({ name: EMAIL_LABELS[r.key] ?? r.key, count: r.count })),
      total: Object.values(acc.emails).reduce((a, b) => a + b, 0),
    },
    events: { top: top(acc.events, 10).map((r) => ({ name: r.key, count: r.count })), ics: acc.ics, shares: acc.shares },
    adminRule: admin.rule,
  };
}

/* ---------- HTTP ---------- */
function json(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function readBody(req: IncomingMessage, limit = 2048): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => { size += chunk.length; if (size <= limit) chunks.push(chunk); });
    req.on("end", () => {
      if (size > limit) return reject(new Error("too large"));
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        resolve(body && typeof body === "object" && !Array.isArray(body) ? body : {});
      } catch { reject(new Error("bad json")); }
    });
    req.on("error", reject);
  });
}

export function isStatsPath(pathname: string): boolean {
  return pathname === "/api/stats/event" || pathname === "/api/stats" || pathname === "/api/stats/admin";
}

export async function handleStats(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  if (url.pathname === "/api/stats/event") {
    if (req.method !== "POST") return json(res, 405, { error: "Metoda ni dovoljena." });
    const site = header(req, "sec-fetch-site");
    if (site && site !== "same-origin") return json(res, 403, { error: "Ni dovoljeno." });
    if (!allowRequest("stats:" + clientIp(req), 240, 60_000)) return json(res, 429, { error: "Preveč zahtev." });
    let body: Record<string, unknown>;
    try { body = await readBody(req); } catch { return json(res, 400, { error: "Neveljavni podatki." }); }
    const type = clean(body.type, 20);
    if (!CLIENT_TYPES.has(type)) return json(res, 400, { error: "Neznan dogodek." });
    const ua = header(req, "user-agent");
    if (isBot(ua) || (await isAdminRequest(req))) { res.writeHead(204, { "Cache-Control": "no-store" }); res.end(); return; }
    const day = ljubljanaDay();
    const v = await visitorId(req, day);
    const session = await currentSession(req);
    const e: StatEvent = { ...base(req, day, v), type, user: Boolean(session) };
    const id = clean(body.id, 80);
    const label = clean(body.label, 120);
    if (id) e.id = id;
    if (label) e.label = label;
    if (type === "search") {
      const q = clean(body.q, 60).toLowerCase();
      if (q.length < 2) { res.writeHead(204); res.end(); return; }
      e.q = q;
      if (body.closed === true) e.closed = true;
    }
    if (type === "page") {
      const ref = refHost(body.ref, req);
      if (ref) e.ref = ref;
      const cc = country(req);
      if (cc) e.cc = cc;
    }
    await record(e);
    res.writeHead(204, { "Cache-Control": "no-store" });
    res.end();
    return;
  }

  if (url.pathname === "/api/stats/admin") {
    if (req.method !== "GET") return json(res, 405, { error: "Metoda ni dovoljena." });
    return json(res, 200, { admin: await isAdminRequest(req) });
  }

  if (req.method !== "GET") return json(res, 405, { error: "Metoda ni dovoljena." });
  if (!(await isAdminRequest(req))) return json(res, 403, { error: "Statistika je na voljo samo skrbniku." });
  const days = [7, 30, 90].includes(Number(url.searchParams.get("days"))) ? Number(url.searchParams.get("days")) : 7;
  try {
    json(res, 200, await buildStats(days));
  } catch (error) {
    console.error("[statistika] povzetek ni uspel:", error);
    json(res, 500, { error: "Statistike trenutno ni mogoče pripraviti." });
  }
}
