import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resortById } from "../lib/catalog.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import { isSecureRequest, readCookie } from "./auth.ts";
import { composeDailyDigest, siteOrigin } from "./digest.ts";
import { currentSession, loadAccounts } from "./accounts-store.ts";
import { dataFile, readJson, writeJson } from "./storage.ts";

/**
 * Obvestila (alerts): naročnine se shranijo na strežnik v datoteko JSON.
 * Prijavljeni imajo obvestila vezana na profil (ključ »u:<id>«).
 * Neprijavljeni dobijo naključni piškotek naprave, zato vidijo samo obvestila te naprave.
 * Pošiljanje e-pošte/SMS je izklopljeno, dokler ni povezan Resend/Twilio.
 */
export const ALERTS_COOKIE = "smucisca_obvestila";
const DATA_FILE = dataFile("obvestila.json");
const MAX_PER_OWNER = 30;

export type StoredAlert = {
  resortId: string;
  snow: boolean;
  cm: number;
  sun: boolean;
  ops: boolean;
  useEmail: boolean;
  email: string;
  useSms: boolean;
  phone: string;
  paused: boolean;
  /** Vsak dan zjutraj: povzetek razmer s sliko in povezavo na video. */
  daily: boolean;
  /** Ura jutranjega obvestila, npr. "07:00". */
  dailyTime: string;
  /** Smučišča, ki jih pokriva jutranje obvestilo. */
  dailyResorts?: string[];
  /** Dan (YYYY-MM-DD), ko je bilo jutranje obvestilo nazadnje obdelano. */
  lastDailyDate?: string;
  createdAt: string;
  updatedAt: string;
};

/** Ključ samostojnega jutranjega obvestila, nastavljenega brez izbranega smučišča. */
export const DAILY_ID = "jutranje";

type Store = { version: 1; owners: Record<string, StoredAlert[]> };

let cache: Store | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** Starejše jutranje naročnine za eno smučišče pretvorimo v seznam z enim smučiščem. */
function migrate(store: Store) {
  for (const list of Object.values(store.owners)) {
    for (const alert of list) {
      if (alert.daily && (!Array.isArray(alert.dailyResorts) || alert.dailyResorts.length === 0) && resortById[alert.resortId]) {
        alert.dailyResorts = [alert.resortId];
      }
    }
  }
}

async function load(): Promise<Store> {
  if (cache) return cache;
  const parsed = await readJson<Store>(DATA_FILE);
  if (parsed && (typeof parsed !== "object" || !parsed.owners)) throw new Error("Neveljavna datoteka obvestil.");
  if (cache) return cache;
  cache = parsed ?? { version: 1, owners: {} };
  migrate(cache);
  return cache;
}

export function dailyResortsOf(alert: StoredAlert): string[] {
  if (!alert.daily) return [];
  const list = Array.isArray(alert.dailyResorts) ? alert.dailyResorts.filter((id) => resortById[id]) : [];
  if (list.length) return [...new Set(list)];
  return resortById[alert.resortId] ? [alert.resortId] : [];
}

async function save(store: Store) {
  try {
    await writeJson(DATA_FILE, store);
  } catch (error) {
    cache = null;
    throw error;
  }
}

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function json(res: ServerResponse, status: number, payload: unknown, extra: Record<string, string | string[]> = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
  res.end(JSON.stringify(payload));
}

function readBody(req: IncomingMessage, limit = 8192): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("too big"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const OWNER_RE = /^[a-f0-9]{32}$/;

const accountOwner = (userId: string) => "u:" + userId;

function deviceOwner(req: IncomingMessage): string | null {
  let existing: string | undefined;
  try {
    existing = readCookie(req, ALERTS_COOKIE);
  } catch {
    return null;
  }
  return existing && OWNER_RE.test(existing) ? existing : null;
}

function ownerOf(req: IncomingMessage): { owner: string; isNew: boolean } {
  const existing = deviceOwner(req);
  if (existing) return { owner: existing, isNew: false };
  return { owner: randomBytes(16).toString("hex"), isNew: true };
}

export async function deviceAlertCount(req: IncomingMessage): Promise<number> {
  const device = deviceOwner(req);
  if (!device) return 0;
  return ((await load()).owners[device] ?? []).length;
}

/** Prenese obvestila te naprave v profil. Če profil za isto smučišče že ima obvestilo, obvelja tisto iz profila. */
export function moveDeviceAlerts(req: IncomingMessage, userId: string): Promise<{ moved: number; skipped: number }> {
  const device = deviceOwner(req);
  if (!device) return Promise.resolve({ moved: 0, skipped: 0 });
  return locked(async () => {
    const store = await load();
    const from = store.owners[device] ?? [];
    if (!from.length) return { moved: 0, skipped: 0 };
    const owner = accountOwner(userId);
    const list = [...(store.owners[owner] ?? [])];
    const rest: StoredAlert[] = [];
    let moved = 0;
    let skipped = 0;
    for (const alert of from) {
      if (list.some((a) => a.resortId === alert.resortId)) skipped += 1;
      else if (list.length >= MAX_PER_OWNER) rest.push(alert);
      else {
        list.push(alert);
        moved += 1;
      }
    }
    store.owners[owner] = list;
    if (rest.length) store.owners[device] = rest;
    else delete store.owners[device];
    await save(store);
    return { moved, skipped };
  });
}

export function deleteAccountAlerts(userId: string): Promise<void> {
  return locked(async () => {
    const store = await load();
    const owner = accountOwner(userId);
    if (!store.owners[owner]) return;
    delete store.owners[owner];
    await save(store);
  });
}

/** Če je bil profil medtem izbrisan, obvestil ne zapisujemo več. */
async function ownerGone(owner: string): Promise<boolean> {
  return owner.startsWith("u:") && !(await loadAccounts()).users[owner.slice(2)];
}

function ownerCookie(req: IncomingMessage, owner: string): string {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${ALERTS_COOKIE}=${owner}; Path=/; Max-Age=${365 * 24 * 60 * 60}; HttpOnly; SameSite=Lax${secure}`;
}

/** Piškotek naprave izdamo že ob prvem klicu, da ga poznejši klici ne podvojijo. */
export function ensureDeviceCookie(req: IncomingMessage): string | undefined {
  return deviceOwner(req) ? undefined : ownerCookie(req, randomBytes(16).toString("hex"));
}

function headersOf(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const DAILY_TIMES = ["06:00", "06:30", "07:00", "07:30", "08:00", "08:30", "09:00"];

function clean(input: unknown, resortId: string, previous?: StoredAlert): StoredAlert | string {
  const standalone = resortId === DAILY_ID;
  if (!standalone && !resortById[resortId]) return "Neznano smučišče";
  const b = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const bool = (v: unknown, d = false) => (typeof v === "boolean" ? v : d);
  const snow = bool(b.snow);
  const sun = bool(b.sun);
  const ops = bool(b.ops);
  const cm = [5, 10, 20, 30].includes(Number(b.cm)) ? Number(b.cm) : 10;
  const useEmail = bool(b.useEmail);
  const useSms = bool(b.useSms);
  const email = typeof b.email === "string" ? b.email.trim().slice(0, 200) : "";
  const phone = typeof b.phone === "string" ? b.phone.trim().slice(0, 30) : "";
  const daily = standalone ? true : bool(b.daily);
  const dailyTime = typeof b.dailyTime === "string" && DAILY_TIMES.includes(b.dailyTime) ? b.dailyTime : "07:00";
  let dailyResorts: string[] = [];
  if (daily) {
    if (Array.isArray(b.dailyResorts)) {
      dailyResorts = [...new Set(b.dailyResorts.filter((id): id is string => typeof id === "string" && Boolean(resortById[id])))];
    } else if (Array.isArray(previous?.dailyResorts) && previous!.dailyResorts!.length) {
      dailyResorts = previous!.dailyResorts!.filter((id) => resortById[id]);
    } else if (!standalone) {
      dailyResorts = [resortId];
    }
    if (!dailyResorts.length) return "Izberite vsaj eno smučišče za jutranje obvestilo.";
  }
  if (!snow && !sun && !ops && !daily) return "Izberite vsaj en pogoj ali »Vsak dan zjutraj«.";
  if (!useEmail && !useSms) return "Izberite e-pošto ali SMS.";
  if (useEmail && !EMAIL_RE.test(email)) return "Vpišite veljaven e-poštni naslov.";
  if (useSms && phone.replace(/\D/g, "").length < 8) return "Vpišite veljavno telefonsko številko.";
  const now = new Date().toISOString();
  return {
    resortId,
    snow,
    cm,
    sun,
    ops,
    useEmail,
    email: useEmail ? email : "",
    useSms,
    phone: useSms ? phone : "",
    paused: bool(b.paused),
    daily,
    dailyTime,
    ...(daily ? { dailyResorts } : {}),
    ...(previous?.lastDailyDate ? { lastDailyDate: previous.lastDailyDate } : {}),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
}

export function sendingStatus() {
  const email = Boolean(process.env.RESEND_API_KEY && process.env.ALERTS_FROM_EMAIL);
  const sms = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
  return { email, sms };
}

function payload(list: StoredAlert[]) {
  return { alerts: list, sending: sendingStatus() };
}

function requestOrigin(req: IncomingMessage): string {
  return siteOrigin(req.headers.host, isSecureRequest(req));
}

function payloadFor(list: StoredAlert[], scope: string) {
  return { ...payload(list), scope };
}

export function isAlertsPath(pathname: string): boolean {
  return pathname === "/api/alerts" || pathname.startsWith("/api/alerts/");
}

/** Returns true if the request was handled. Caller must already have checked the password lock. */
export async function handleAlerts(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!isAlertsPath(url.pathname)) return false;
  const method = req.method || "GET";
  const session = await currentSession(req);
  const { owner, isNew } = session ? { owner: accountOwner(session.user.id), isNew: false } : ownerOf(req);
  const scope = session ? session.user.id : "device";
  const reply = (list: StoredAlert[]) => payloadFor(list, scope);
  const setCookie: Record<string, string> = isNew ? { "Set-Cookie": ownerCookie(req, owner) } : {};

  if (method !== "GET" && method !== "HEAD") {
    if (!sameOrigin(req)) {
      json(res, 403, { error: "Zahteva ni dovoljena" });
      return true;
    }
    const expected = req.headers["x-alerts-scope"];
    if (typeof expected === "string" && expected !== scope) {
      json(res, 409, { error: "Prijava se je spremenila. Osvežite stran in poskusite znova.", scopeChanged: true });
      return true;
    }
    if (!allowRequest(`alerts:${clientKey(headersOf(req))}`, 60, 60_000)) {
      json(res, 429, { error: "Preveč zahtev" });
      return true;
    }
  }

  if (url.pathname === "/api/alerts") {
    if (method === "GET" || method === "HEAD") {
      const store = await load();
      json(res, 200, reply(store.owners[owner] ?? []), setCookie);
      return true;
    }
    if (method === "POST") {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      } catch {
        json(res, 400, { error: "Neveljavni podatki" });
        return true;
      }
      const resortId = typeof body?.resortId === "string" ? body.resortId : "";
      await locked(async () => {
        if (await ownerGone(owner)) {
          json(res, 409, { error: "Prijava se je spremenila. Osvežite stran in poskusite znova.", scopeChanged: true });
          return;
        }
        const store = await load();
        const list = store.owners[owner] ?? [];
        const index = list.findIndex((a) => a.resortId === resortId);
        const cleaned = clean(body, resortId, index >= 0 ? list[index] : undefined);
        if (typeof cleaned === "string") {
          json(res, 400, { error: cleaned });
          return;
        }
        if (index >= 0) list[index] = cleaned;
        else {
          if (list.length >= MAX_PER_OWNER) {
            json(res, 400, { error: "Doseženo je največje število obvestil." });
            return;
          }
          list.unshift(cleaned);
        }
        store.owners[owner] = list;
        await save(store);
        json(res, index >= 0 ? 200 : 201, { ...reply(list), alert: cleaned }, setCookie);
      });
      return true;
    }
    json(res, 405, { error: "Method not allowed" });
    return true;
  }

  const previewMulti = url.pathname === "/api/alerts/preview";
  const preview = url.pathname.match(/^\/api\/alerts\/preview\/([a-z0-9-]{2,40})$/);
  if (preview || previewMulti) {
    const ids = previewMulti
      ? (url.searchParams.get("resorts") || "").split(",").map((x) => x.trim()).filter(Boolean)
      : [preview![1]!];
    if (method !== "GET" && method !== "HEAD") {
      json(res, 405, { error: "Method not allowed" });
      return true;
    }
    const digest = await composeDailyDigest(ids, requestOrigin(req));
    if (!digest) {
      json(res, 404, { error: "Neznano smučišče" });
      return true;
    }
    if (url.searchParams.get("format") === "html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...setCookie });
      res.end(digest.html);
      return true;
    }
    json(res, 200, { ...digest, sending: sendingStatus() }, setCookie);
    return true;
  }

  const match = url.pathname.match(/^\/api\/alerts\/([a-z0-9-]{2,40})$/);
  if (!match) {
    json(res, 404, { error: "Ni najdeno" });
    return true;
  }
  const resortId = match[1]!;

  if (method === "DELETE") {
    await locked(async () => {
      const store = await load();
      const list = store.owners[owner] ?? [];
      const next = list.filter((a) => a.resortId !== resortId);
      if (next.length) store.owners[owner] = next;
      else delete store.owners[owner];
      await save(store);
      json(res, 200, reply(next), setCookie);
    });
    return true;
  }

  if (method === "PATCH") {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    } catch {
      json(res, 400, { error: "Neveljavni podatki" });
      return true;
    }
    await locked(async () => {
      const store = await load();
      const list = store.owners[owner] ?? [];
      const index = list.findIndex((a) => a.resortId === resortId);
      if (index < 0) {
        json(res, 404, { error: "Obvestilo ni najdeno" });
        return;
      }
      const cleaned = clean({ ...list[index], ...body }, resortId, list[index]);
      if (typeof cleaned === "string") {
        json(res, 400, { error: cleaned });
        return;
      }
      list[index] = cleaned;
      store.owners[owner] = list;
      await save(store);
      json(res, 200, { ...reply(list), alert: cleaned }, setCookie);
    });
    return true;
  }

  json(res, 405, { error: "Method not allowed" });
  return true;
}


type DueItem = { owner: string; alert: StoredAlert };

function ljubljanaNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Ljubljana",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: get("year") + "-" + get("month") + "-" + get("day"), time: get("hour") + ":" + get("minute") };
}

async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.ALERTS_FROM_EMAIL, to: [to], subject, html }),
  });
  if (!response.ok) throw new Error("Resend HTTP " + response.status);
}

async function sendSms(to: string, text: string): Promise<void> {
  const sid = process.env.TWILIO_ACCOUNT_SID!;
  const body = new URLSearchParams({ To: to, From: process.env.TWILIO_FROM!, Body: text });
  const response = await fetch("https://api.twilio.com/2010-04-01/Accounts/" + sid + "/Messages.json", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(sid + ":" + process.env.TWILIO_AUTH_TOKEN).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) throw new Error("Twilio HTTP " + response.status);
}

function mask(value: string): string {
  if (!value) return "";
  if (value.includes("@")) {
    const [u, d] = value.split("@");
    return (u ?? "").slice(0, 2) + "…@" + d;
  }
  return "…" + value.slice(-3);
}

/** Poišče jutranja obvestila, ki so danes že na vrsti in še niso bila obdelana. */
export async function runDailyScheduler(): Promise<number> {
  const { date, time } = ljubljanaNow();
  const due: DueItem[] = [];
  await locked(async () => {
    const store = await load();
    for (const [owner, list] of Object.entries(store.owners)) {
      for (const alert of list) {
        if (!alert.daily || alert.paused) continue;
        const at = alert.dailyTime || "07:00";
        const late = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) - (Number(at.slice(0, 2)) * 60 + Number(at.slice(3)));
        if (late < 0 || late > 120) continue;
        if (alert.lastDailyDate === date) continue;
        due.push({ owner, alert });
      }
    }
  });
  if (!due.length) return 0;
  const status = sendingStatus();
  const origin = siteOrigin();
  for (const item of due) {
    const digest = await composeDailyDigest(dailyResortsOf(item.alert), origin);
    if (!digest) continue;
    const channels: string[] = [];
    if (item.alert.useEmail) channels.push("e-pošta " + mask(item.alert.email));
    if (item.alert.useSms) channels.push("SMS " + mask(item.alert.phone));
    const canEmail = status.email && item.alert.useEmail;
    const canSms = status.sms && item.alert.useSms;
    if (!canEmail && !canSms) {
      console.log("[obvestila] jutranje obvestilo " + digest.resortName + " ob " + item.alert.dailyTime + " bi bilo poslano (" + channels.join(", ") + "), pošiljanje je izklopljeno. Zadeva: " + digest.subject);
    } else {
      try {
        if (canEmail) await sendEmail(item.alert.email, digest.subject, digest.html);
        if (canSms) {
          const phone = item.alert.phone.startsWith("+") ? item.alert.phone : "+386" + item.alert.phone.replace(/^0/, "").replace(/\D/g, "");
          await sendSms(phone, digest.sms);
        }
        console.log("[obvestila] jutranje obvestilo " + digest.resortName + " poslano (" + channels.join(", ") + ")");
      } catch (error) {
        console.error("[obvestila] pošiljanje jutranjega obvestila " + digest.resortName + " ni uspelo:", error);
        continue;
      }
    }
    await locked(async () => {
      const store = await load();
      const list = store.owners[item.owner] ?? [];
      const found = list.find((a) => a.resortId === item.alert.resortId);
      if (found) {
        found.lastDailyDate = date;
        await save(store);
      }
    });
  }
  return due.length;
}

export function startDailyScheduler() {
  const tick = () => {
    runDailyScheduler().catch((error) => console.error("[obvestila] razporejevalnik:", error));
  };
  setTimeout(tick, 15_000);
  setInterval(tick, 60_000);
  const status = sendingStatus();
  console.log("[obvestila] jutranji razporejevalnik teče; pošiljanje e-pošta=" + (status.email ? "vklopljeno" : "izklopljeno") + ", SMS=" + (status.sms ? "vklopljeno" : "izklopljeno"));
}
