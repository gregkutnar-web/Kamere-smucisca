import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resortById } from "../lib/catalog.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import { isSecureRequest, readCookie } from "./auth.ts";
import { composeDailyDigest, fetchConditions, siteOrigin } from "./digest.ts";
import { emailConfigured, mailShell, sendEmail, button, esc } from "./mail.ts";
import { handleUnsubscribe, unsubscribeUrl } from "./unsubscribe.ts";
import { fetchPowderConditions, isPowder, powderSubject, renderPowderEmail } from "./powder.ts";
import { resortUrl } from "../lib/resorts.ts";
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
const MAX_PER_OWNER = 40;

export type StoredAlert = {
  resortId: string;
  snow: boolean;
  cm: number;
  powder?: boolean;
  powderCm?: number;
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
  /** Dan, ko je bilo obvestilo o novem snegu nazadnje poslano. */
  lastSnowDate?: string;
  /** Dan, ko je bilo obvestilo o soncu nazadnje poslano. */
  lastSunDate?: string;
  /** Dan, ko je bil Powder alert preverjen. */
  lastPowderDate?: string;
  /** Dan, ko je bil Powder alert dejansko poslan. */
  powderSentDate?: string;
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
  preserveOtherDailyResorts(cache);
  return cache;
}

export function dailyResortsOf(alert: StoredAlert): string[] {
  if (!alert.daily) return [];
  const list = Array.isArray(alert.dailyResorts) ? alert.dailyResorts.filter((id) => resortById[id]) : [];
  if (list.length) return [...new Set(list)];
  return resortById[alert.resortId] ? [alert.resortId] : [];
}

function knownAlert(alert: StoredAlert): boolean {
  return alert.resortId === DAILY_ID || Boolean(resortById[alert.resortId]);
}

/** Jutranji povzetek, vezan na odstranjeno smučišče, ohrani preostala smučišča. */
function preserveOtherDailyResorts(store: Store): void {
  for (const list of Object.values(store.owners)) {
    list.forEach((alert, index) => {
      if (knownAlert(alert) || !alert.daily) return;
      const remaining = dailyResortsOf(alert);
      if (!remaining.length) return;
      const target = !list.some((a) => a.resortId === DAILY_ID)
        ? DAILY_ID
        : remaining.find((id) => !list.some((a) => a.resortId === id));
      if (!target) {
        // Vsa smučišča že imajo obvestilo: preostala dodamo v obstoječe jutranje obvestilo.
        const existing = list.find((a) => a.resortId === DAILY_ID);
        if (existing) {
          existing.dailyResorts = [...new Set([...dailyResortsOf(existing), ...remaining])];
          alert.daily = false;
        }
        return;
      }
      list[index] = {
        ...alert,
        resortId: target,
        snow: false,
        powder: false,
        sun: false,
        ops: false,
        daily: true,
        dailyResorts: remaining,
      };
    });
  }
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
  return payload((await load()).owners[device] ?? []).alerts.length;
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
    preserveOtherDailyResorts(store);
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
  const powder = standalone ? false : bool(b.powder, previous?.powder ?? false);
  const wantedPowder = b.powderCm === undefined ? previous?.powderCm : Number(b.powderCm);
  const powderCm = wantedPowder !== undefined && [10, 20, 30].includes(wantedPowder) ? wantedPowder : 20;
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
  if (!snow && !powder && !sun && !ops && !daily) return "Izberite vsaj en pogoj ali »Vsak dan zjutraj«.";
  if (!useEmail && !useSms) return "Izberite e-pošto ali SMS.";
  if (useEmail && !EMAIL_RE.test(email)) return "Vpišite veljaven e-poštni naslov.";
  if (useSms && phone.replace(/\D/g, "").length < 8) return "Vpišite veljavno telefonsko številko.";
  const now = new Date().toISOString();
  return {
    resortId,
    snow,
    cm,
    powder,
    powderCm,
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
    ...(previous?.lastSnowDate ? { lastSnowDate: previous.lastSnowDate } : {}),
    ...(previous?.lastPowderDate ? { lastPowderDate: previous.lastPowderDate } : {}),
    ...(previous?.powderSentDate ? { powderSentDate: previous.powderSentDate } : {}),
    ...(previous?.lastSunDate ? { lastSunDate: previous.lastSunDate } : {}),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
}

export function sendingStatus() {
  const email = emailConfigured();
  const sms = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
  return { email, sms };
}

function payload(list: StoredAlert[]) {
  const alerts = list
    .filter((alert) => knownAlert(alert) && !(alert.resortId === DAILY_ID && Array.isArray(alert.dailyResorts) && alert.dailyResorts.length > 0 && dailyResortsOf(alert).length === 0))
    .map((alert) => alert.dailyResorts ? { ...alert, dailyResorts: alert.dailyResorts.filter((id) => resortById[id]) } : alert);
  return { alerts, sending: sendingStatus() };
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
        const next = [...list];
        if (index >= 0) next[index] = cleaned;
        else next.unshift(cleaned);

        // Dodatna smučišča za Powder alert shranimo kot ločena obvestila in ohranimo njihove druge nastavitve.
        const more = cleaned.powder && Array.isArray(body.powderMore)
          ? [...new Set(body.powderMore.filter((id): id is string => typeof id === "string" && Boolean(resortById[id]) && id !== resortId))]
          : [];
        for (const id of more) {
          const at = next.findIndex((a) => a.resortId === id);
          const prev = at >= 0 ? next[at] : undefined;
          const base: Record<string, unknown> = prev && !prev.paused
            ? { ...prev }
            : { snow: false, cm: prev?.cm ?? 10, sun: false, ops: false, daily: false };
          // Dostavo vzamemo iz obrazca, v katerem je uporabnik pravkar vklopil Powder alert.
          const merged = clean({
            ...base,
            powder: true,
            powderCm: cleaned.powderCm,
            paused: false,
            useEmail: cleaned.useEmail || Boolean(prev && !prev.paused && prev.useEmail),
            email: cleaned.useEmail ? cleaned.email : (prev && !prev.paused ? prev.email : ""),
            useSms: cleaned.useSms || Boolean(prev && !prev.paused && prev.useSms),
            phone: cleaned.useSms ? cleaned.phone : (prev && !prev.paused ? prev.phone : ""),
          }, id, prev);
          if (typeof merged === "string") {
            json(res, 400, { error: merged });
            return;
          }
          if (at >= 0) next[at] = merged;
          else next.unshift(merged);
        }
        if (next.length > MAX_PER_OWNER) {
          json(res, 400, { error: "Doseženo je največje število obvestil." });
          return;
        }
        store.owners[owner] = next;
        await save(store);
        json(res, index >= 0 ? 200 : 201, { ...reply(next), alert: cleaned }, setCookie);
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

function minutesOf(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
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

function plainFromHtml(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 4000);
}

async function markDaily(items: DueItem[], date: string) {
  await locked(async () => {
    const store = await load();
    for (const item of items) {
      const list = store.owners[item.owner] ?? [];
      const found = list.find((a) => a.resortId === item.alert.resortId);
      if (found) found.lastDailyDate = date;
    }
    await save(store);
  });
}

/** Jutranja obvestila ob izbrani uri. Isti naslov dobi eno sporočilo, tudi če se je naročil večkrat. */
export async function runDailyScheduler(): Promise<number> {
  const { date, time } = ljubljanaNow();
  const due: DueItem[] = [];
  await locked(async () => {
    const store = await load();
    for (const [owner, list] of Object.entries(store.owners)) {
      for (const alert of list) {
        if (!alert.daily || alert.paused) continue;
        if (!knownAlert(alert) || dailyResortsOf(alert).length === 0) continue;
        const at = alert.dailyTime || "07:00";
        const late = minutesOf(time) - minutesOf(at);
        if (late < 0 || late > 120) continue;
        if (alert.lastDailyDate === date) continue;
        due.push({ owner, alert });
      }
    }
  });
  if (!due.length) return 0;
  const status = sendingStatus();
  const origin = siteOrigin();

  const groups = new Map<string, DueItem[]>();
  for (const item of due) {
    const key = item.alert.useEmail && item.alert.email ? "e:" + item.alert.email.trim().toLowerCase() : "o:" + item.owner + ":" + item.alert.resortId;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  for (const items of groups.values()) {
    const first = items[0]!;
    const resorts = [...new Set(items.flatMap((item) => dailyResortsOf(item.alert)))];
    const email = first.alert.useEmail ? first.alert.email.trim() : "";
    const unsub = email ? await unsubscribeUrl(email) : undefined;
    const digest = await composeDailyDigest(resorts, origin, unsub);
    if (!digest) continue;
    const canEmail = Boolean(status.email && email);
    const smsItems = items.filter((item) => item.alert.useSms);
    if (!canEmail && !(status.sms && smsItems.length)) {
      console.log("[obvestila] jutranje obvestilo " + digest.resortName + " bi bilo poslano, pošiljanje e-pošte ni nastavljeno. Zadeva: " + digest.subject);
      await markDaily(items, date);
      continue;
    }
    try {
      if (canEmail) {
        const sent = await sendEmail(email, digest.subject, digest.html, plainFromHtml(digest.html) + (unsub ? "\nOdjava: " + unsub : ""), unsub);
        if (!sent.ok) throw new Error(sent.reason);
        console.log("[obvestila] jutranje obvestilo " + digest.resortName + " poslano na " + mask(email));
      }
      if (status.sms) {
        for (const item of smsItems) {
          const phone = item.alert.phone.startsWith("+") ? item.alert.phone : "+386" + item.alert.phone.replace(/^0/, "").replace(/\D/g, "");
          await sendSms(phone, digest.sms);
        }
      }
    } catch (error) {
      console.error("[obvestila] pošiljanje jutranjega obvestila " + digest.resortName + " ni uspelo:", error instanceof Error ? error.message : error);
      continue;
    }
    await markDaily(items, date);
  }
  return due.length;
}

async function morningSun(resortId: string): Promise<{ sunny: boolean; label: string } | null> {
  const resort = resortById[resortId];
  if (!resort) return null;
  const endpoint = new URL("https://api.open-meteo.com/v1/forecast");
  endpoint.searchParams.set("latitude", String(resort.lat));
  endpoint.searchParams.set("longitude", String(resort.lng));
  endpoint.searchParams.set("hourly", "weather_code");
  endpoint.searchParams.set("forecast_days", "1");
  endpoint.searchParams.set("timezone", "Europe/Ljubljana");
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const raw = (await response.json()) as { hourly?: { time?: string[]; weather_code?: number[] } };
    const times = raw.hourly?.time ?? [];
    const codes = raw.hourly?.weather_code ?? [];
    const morning: number[] = [];
    for (let i = 0; i < times.length; i++) {
      const hour = Number((times[i] || "").slice(11, 13));
      if (hour >= 7 && hour <= 11 && typeof codes[i] === "number") morning.push(codes[i]!);
    }
    if (!morning.length) return null;
    const clear = morning.filter((code) => code === 0 || code === 1).length;
    return { sunny: clear >= Math.ceil(morning.length / 2), label: clear >= Math.ceil(morning.length / 2) ? "Za dopoldne je napovedano jasno ali pretežno jasno nebo." : "Dopoldne ni napovedano jasno nebo." };
  } catch (error) {
    console.error("[obvestila] napoved sonca ni dosegljiva:", error instanceof Error ? error.message : error);
    return null;
  }
}

function alertHtml(title: string, lead: string, resortName: string, link: string, imageUrl: string | null, unsub: string): string {
  const image = imageUrl
    ? '<p><a href="' + esc(link) + '"><img src="' + esc(imageUrl) + '" width="552" alt="' + esc(resortName) + '" style="display:block;width:100%;max-width:552px;height:auto;border-radius:18px;border:0;"></a></p>'
    : "";
  const body = "<p>" + esc(lead) + "</p>" + image + button(link, "Poglej kamere v živo");
  const footer = "To sporočilo prejemate, ker ste vklopili obvestila za " + esc(resortName) + '. <a href="' + esc(unsub) + '" style="color:#0055b3;">Odjava od obvestil</a>.<br>Vreme: Open-Meteo (modelska ocena).';
  return mailShell(title, body, footer);
}

async function markField(owner: string, resortId: string, field: "lastSnowDate" | "lastSunDate", date: string) {
  await locked(async () => {
    const store = await load();
    const found = (store.owners[owner] ?? []).find((a) => a.resortId === resortId);
    if (found) {
      found[field] = date;
      await save(store);
    }
  });
}

const POWDER_START = 6 * 60 + 30;
const POWDER_END = 9 * 60;
const powderRetryAt = new Map<string, number>();

const emailActive = (a: StoredAlert) => !a.paused && a.useEmail && Boolean(a.email);
const recipientKey = (a: StoredAlert) => a.email.trim().toLowerCase() + "|" + a.resortId;

async function snapshotAlerts(): Promise<DueItem[]> {
  return locked(async () => {
    const store = await load();
    const out: DueItem[] = [];
    for (const [owner, list] of Object.entries(store.owners)) {
      for (const alert of list) out.push({ owner, alert: { ...alert } });
    }
    return out;
  });
}

async function finishPowder(key: string, checked: DueItem[], date: string, sent: boolean): Promise<void> {
  await locked(async () => {
    const store = await load();
    for (const [owner, list] of Object.entries(store.owners)) {
      for (const alert of list) {
        const same = emailActive(alert) && recipientKey(alert) === key;
        const wasChecked = checked.some((item) => item.owner === owner && item.alert.resortId === alert.resortId);
        if (sent && same) {
          alert.lastPowderDate = date;
          alert.powderSentDate = date;
          // Powder alert vsebuje tudi količino snega, zato istega dne ne pošljemo še obvestila Nov sneg.
          alert.lastSnowDate = date;
        } else if (!sent && same && wasChecked && alert.powder) {
          alert.lastPowderDate = date;
        }
      }
    }
    await save(store);
  });
}

/** Powder alert ob 6.30 po ljubljanskem času: eno sporočilo na jutro, smučišče in prejemnika. */
async function runPowderAlerts(date: string, nowMin: number): Promise<void> {
  if (nowMin < POWDER_START || nowMin >= POWDER_END) return;
  for (const [key, until] of powderRetryAt) {
    if (!key.startsWith(date + "|") || until <= Date.now()) powderRetryAt.delete(key);
  }
  const all = await snapshotAlerts();
  const groups = new Map<string, DueItem[]>();
  for (const item of all) {
    const a = item.alert;
    if (!emailActive(a) || !a.powder || !resortById[a.resortId]) continue;
    const key = recipientKey(a);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  const origin = siteOrigin();
  for (const [key, group] of groups) {
    const pending = group.filter((item) => item.alert.lastPowderDate !== date);
    if (!pending.length) continue;
    if (all.some((item) => emailActive(item.alert) && recipientKey(item.alert) === key && item.alert.powderSentDate === date)) {
      await finishPowder(key, pending, date, true);
      continue;
    }
    const retryKey = date + "|" + key;
    if ((powderRetryAt.get(retryKey) ?? 0) > Date.now()) continue;
    const first = pending[0]!.alert;
    const resort = resortById[first.resortId]!;
    try {
      const c = await fetchPowderConditions(first.resortId);
      if (!c) continue;
      const eligibleIds = new Set(pending.filter((item) => isPowder(c, item.alert.powderCm ?? 20)).map((item) => item.owner));
      if (!eligibleIds.size) {
        await finishPowder(key, pending, date, false);
        continue;
      }
      const eligible = pending.filter((item) => eligibleIds.has(item.owner));
      const recipient = eligible[0]!.alert.email;
      const unsub = await unsubscribeUrl(recipient);
      const digest = await composeDailyDigest([first.resortId], origin, unsub);
      const link = origin + resortUrl(first.resortId);

      // Prejemnik se je med pripravo sporočila morda odjavil.
      const fresh = await snapshotAlerts();
      const still = eligible.filter((item) => fresh.some((f) =>
        f.owner === item.owner && f.alert.resortId === item.alert.resortId &&
        emailActive(f.alert) && f.alert.powder && recipientKey(f.alert) === key &&
        isPowder(c, f.alert.powderCm ?? 20)));
      if (!still.length) continue;

      const to = still[0]!.alert.email;
      const unsubscribe = to === recipient ? unsub : await unsubscribeUrl(to);
      const image = digest?.image;
      const html = renderPowderEmail({
        resortName: resort.name, link, imageUrl: image?.url ?? null,
        imageLabel: image ? image.view + " · " + image.source : undefined,
        c, unsubscribe, piste: digest?.sections[0]?.piste ?? null,
      });
      const subject = powderSubject(resort.name, c);
      const text = subject + "\nNov sneg v zadnjih 24 urah: " + String(c.snow).replace(".", ",") + " cm\nTemperatura: " +
        String(c.temperature).replace(".", ",") + " °C\nVeter: " + Math.round(c.wind) + " km/h, sunki do " + Math.round(c.gust) +
        " km/h\nDopoldne: " + c.morningWeather + (c.sunny ? "\nPršič + sonce." : "") +
        "\n" + link + "\nOdjava: " + unsubscribe;
      const sent = await sendEmail(to, subject, html, text, unsubscribe);
      if (!sent.ok) {
        powderRetryAt.set(retryKey, Date.now() + 10 * 60_000);
        console.error("[obvestila] Powder alert ni bil poslan:", sent.reason);
        continue;
      }
      await finishPowder(key, pending, date, true);
      console.log("[obvestila] Powder alert " + resort.name + " poslan na " + mask(to));
    } catch (error) {
      console.error("[obvestila] Powder alert " + resort.name + ":", error instanceof Error ? error.message : error);
    }
  }
}

async function snowGate(alert: StoredAlert, date: string, nowMin: number): Promise<"send" | "wait" | "covered"> {
  const key = recipientKey(alert);
  const all = await snapshotAlerts();
  const same = all.map((item) => item.alert).filter((a) => emailActive(a) && recipientKey(a) === key);
  if (same.some((a) => a.powderSentDate === date)) return "covered";
  if (nowMin < POWDER_END && same.some((a) => a.powder && a.lastPowderDate !== date)) return "wait";
  return "send";
}

let conditionsRunning = false;

/** Nov sneg in sonce ob 6.00. Odprtje prog nima vira podatkov, zato ga ne pošiljamo. */
export async function runConditionAlerts(): Promise<void> {
  if (conditionsRunning) return;
  conditionsRunning = true;
  try {
    await checkConditionAlerts();
  } finally {
    conditionsRunning = false;
  }
}

async function checkConditionAlerts(): Promise<void> {
  const { date, time } = ljubljanaNow();
  const nowMin = minutesOf(time);
  const status = sendingStatus();
  if (!status.email) return;
  const origin = siteOrigin();
  const items: DueItem[] = [];
  await locked(async () => {
    const store = await load();
    for (const [owner, list] of Object.entries(store.owners)) {
      for (const alert of list) {
        if (alert.paused || !alert.useEmail || !alert.email) continue;
        if (alert.snow || alert.sun) items.push({ owner, alert });
      }
    }
  });

  await runPowderAlerts(date, nowMin);
  const sentSnow = new Set<string>();
  const sentSun = new Set<string>();

  for (const item of items) {
    const alert = item.alert;
    const email = alert.email.trim().toLowerCase();
    const resort = resortById[alert.resortId];
    if (!resort) continue;
    const link = origin + resortUrl(alert.resortId);

    let snowCovered = false;
    if (alert.snow && alert.lastSnowDate !== date && nowMin >= 6 * 60) {
      // Če je uporabnik za isto smučišče vklopil tudi Powder alert, Nov sneg počaka do 6.30.
      const gate = await snowGate(alert, date, nowMin);
      if (gate === "covered") await markField(item.owner, alert.resortId, "lastSnowDate", date);
      snowCovered = gate !== "send";
    }
    if (!snowCovered && alert.snow && alert.lastSnowDate !== date && nowMin >= 6 * 60) {
      const conditions = await fetchConditions(alert.resortId);
      const snow = conditions.ok ? conditions.newSnow24hCm : null;
      if (snow !== null && snow >= alert.cm) {
        const dedupe = email + "|" + alert.resortId + "|snow";
        if (!sentSnow.has(dedupe)) {
          const unsub = await unsubscribeUrl(alert.email);
          const digest = await composeDailyDigest([alert.resortId], origin, unsub);
          const lead = "V zadnjih 24 urah je na smučišču " + resort.name + " zapadlo približno " + String(snow).replace(".", ",") + " cm snega. Vaš prag je " + alert.cm + " cm.";
          const html = alertHtml("Nov sneg · " + resort.name, lead, resort.name, link, digest?.image?.url ?? null, unsub);
          const sent = await sendEmail(alert.email, "Nov sneg: " + resort.name, html, lead + "\n" + link + "\nOdjava: " + unsub, unsub);
          if (!sent.ok) {
            console.error("[obvestila] obvestilo o novem snegu ni bilo poslano:", sent.reason);
            continue;
          }
          sentSnow.add(dedupe);
          console.log("[obvestila] nov sneg " + resort.name + " poslan na " + mask(alert.email));
        }
        await markField(item.owner, alert.resortId, "lastSnowDate", date);
      }
    }

    if (alert.sun && alert.lastSunDate !== date && nowMin >= 6 * 60 && nowMin <= 8 * 60) {
      const sun = await morningSun(alert.resortId);
      if (!sun) continue;
      if (!sun.sunny) {
        await markField(item.owner, alert.resortId, "lastSunDate", date);
        continue;
      }
      const dedupe = email + "|" + alert.resortId + "|sun";
      if (!sentSun.has(dedupe)) {
        const unsub = await unsubscribeUrl(alert.email);
        const digest = await composeDailyDigest([alert.resortId], origin, unsub);
        const html = alertHtml("Sonce ob 6.00 · " + resort.name, sun.label, resort.name, link, digest?.image?.url ?? null, unsub);
        const sent = await sendEmail(alert.email, "Sonce: " + resort.name, html, sun.label + "\n" + link + "\nOdjava: " + unsub, unsub);
        if (!sent.ok) {
          console.error("[obvestila] obvestilo o soncu ni bilo poslano:", sent.reason);
          continue;
        }
        sentSun.add(dedupe);
        console.log("[obvestila] sonce " + resort.name + " poslano na " + mask(alert.email));
      }
      await markField(item.owner, alert.resortId, "lastSunDate", date);
    }
  }
}

export async function unsubscribeEmail(email: string): Promise<number> {
  const key = email.trim().toLowerCase();
  let count = 0;
  await locked(async () => {
    const store = await load();
    for (const list of Object.values(store.owners)) {
      for (const alert of list) {
        if (alert.useEmail && alert.email.trim().toLowerCase() === key) {
          alert.useEmail = false;
          alert.email = "";
          if (!alert.useSms) alert.paused = true;
          alert.updatedAt = new Date().toISOString();
          count += 1;
        }
      }
    }
    if (count) await save(store);
  });
  return count;
}

export function isUnsubscribePath(pathname: string): boolean {
  return pathname === "/odjava";
}

export async function handleUnsubscribeRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  await handleUnsubscribe(req, res, url, unsubscribeEmail);
}

export function startDailyScheduler() {
  const tick = () => {
    runDailyScheduler().catch((error) => console.error("[obvestila] razporejevalnik:", error));
    runConditionAlerts().catch((error) => console.error("[obvestila] pogoji:", error));
  };
  setTimeout(tick, 15_000);
  setInterval(tick, 60_000);
  const status = sendingStatus();
  console.log("[obvestila] razporejevalnik teče; e-pošta=" + (status.email ? "vklopljena" : "ni nastavljena") + ", SMS=" + (status.sms ? "vklopljen" : "izklopljen"));
}
