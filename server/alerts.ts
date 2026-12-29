import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resortById } from "../lib/catalog.ts";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import { isSecureRequest, readCookie } from "./auth.ts";

/**
 * Obvestila (alerts): naročnine se shranijo na strežnik v datoteko JSON.
 * Vsaka naprava dobi svoj naključni piškotek, zato vidi samo svoja obvestila.
 * Pošiljanje e-pošte/SMS je izklopljeno, dokler ni povezan Resend/Twilio.
 */
export const ALERTS_COOKIE = "smucisca_obvestila";
const DATA_DIR = process.env.ALERTS_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.resolve(process.cwd(), "data");
const DATA_FILE = path.join(DATA_DIR, "obvestila.json");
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
  createdAt: string;
  updatedAt: string;
};

type Store = { version: 1; owners: Record<string, StoredAlert[]> };

let cache: Store | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<Store> {
  if (cache) return cache;
  try {
    const raw = await readFile(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw) as Store;
    cache = parsed && typeof parsed === "object" && parsed.owners ? parsed : { version: 1, owners: {} };
  } catch {
    cache = { version: 1, owners: {} };
  }
  return cache;
}

async function save(store: Store) {
  await mkdir(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + ".tmp";
  await writeFile(tmp, JSON.stringify(store, null, 2), "utf8");
  await rename(tmp, DATA_FILE);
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

function ownerOf(req: IncomingMessage): { owner: string; isNew: boolean } {
  const existing = readCookie(req, ALERTS_COOKIE);
  if (existing && OWNER_RE.test(existing)) return { owner: existing, isNew: false };
  return { owner: randomBytes(16).toString("hex"), isNew: true };
}

function ownerCookie(req: IncomingMessage, owner: string): string {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${ALERTS_COOKIE}=${owner}; Path=/; Max-Age=${365 * 24 * 60 * 60}; HttpOnly; SameSite=Lax${secure}`;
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

function clean(input: unknown, resortId: string, previous?: StoredAlert): StoredAlert | string {
  if (!resortById[resortId]) return "Neznano smučišče";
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
  if (!snow && !sun && !ops) return "Izberite vsaj en pogoj.";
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
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
  };
}

function payload(list: StoredAlert[]) {
  return { alerts: list, sending: { email: false, sms: false } };
}

export function isAlertsPath(pathname: string): boolean {
  return pathname === "/api/alerts" || pathname.startsWith("/api/alerts/");
}

/** Returns true if the request was handled. Caller must already have checked the password lock. */
export async function handleAlerts(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (!isAlertsPath(url.pathname)) return false;
  const method = req.method || "GET";
  const { owner, isNew } = ownerOf(req);
  const setCookie: Record<string, string> = isNew ? { "Set-Cookie": ownerCookie(req, owner) } : {};

  if (method !== "GET" && method !== "HEAD") {
    if (!sameOrigin(req)) {
      json(res, 403, { error: "Zahteva ni dovoljena" });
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
      json(res, 200, payload(store.owners[owner] ?? []), setCookie);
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
      const resortId = typeof body.resortId === "string" ? body.resortId : "";
      await locked(async () => {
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
        json(res, index >= 0 ? 200 : 201, { ...payload(list), alert: cleaned }, setCookie);
      });
      return true;
    }
    json(res, 405, { error: "Method not allowed" });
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
      json(res, 200, payload(next), setCookie);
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
      json(res, 200, { ...payload(list), alert: cleaned }, setCookie);
    });
    return true;
  }

  json(res, 405, { error: "Method not allowed" });
  return true;
}
