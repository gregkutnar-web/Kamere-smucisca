import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { accountCookie, addSession, burnPasswordCheck, currentSession, dropSessions, findByEmail, hashPassword, loadAccounts, mutateAccounts, publicAccount, verifyPassword, type Account } from "./accounts-store.ts";
import { deleteAccountAlerts, deviceAlertCount, ensureDeviceCookie, moveDeviceAlerts } from "./alerts.ts";
import { isAdminRequest, trackAccount } from "./stats.ts";
import { resortById, cameraById } from "../lib/catalog.ts";

function favoriteResort(id: unknown): string | null {
  if (typeof id !== "string" || id.length > 120) return null;
  if (Object.prototype.hasOwnProperty.call(resortById, id)) return id;
  if (Object.prototype.hasOwnProperty.call(cameraById, id)) return cameraById[id].resortId;
  return null;
}

/**
 * Profili: registracija in prijava z e-pošto in geslom.
 * Vse poti so za zaklepom strani (preveri server/index.ts).
 */
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const MAX_ACCOUNTS = 5000;
const EMAIL_RE = /^[^\s@<>"',;:\\()\[\]]+@[^\s@<>"',;:\\()\[\]]+\.[^\s@<>"',;:\\()\[\]\d.]{2,}$/;

export function isAccountPath(pathname: string): boolean {
  return pathname === "/api/account" || pathname.startsWith("/api/account/");
}

class Fail extends Error {
  status: number;
  field?: string;
  constructor(status: number, message: string, field?: string) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

function json(res: ServerResponse, status: number, payload: unknown, cookie?: string) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) });
  res.end(JSON.stringify(payload));
}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return ((Array.isArray(v) ? v[0] : v) || "").split(",")[0]!.trim();
}

function clientIp(req: IncomingMessage): string {
  return header(req, "x-real-ip") || header(req, "x-forwarded-for") || req.socket.remoteAddress || "unknown";
}

/* ---------- Omejitev poskusov ---------- */
const limits = new Map<string, { count: number; resetAt: number }>();
const MIN = 60_000;

function used(key: string): number {
  const e = limits.get(key);
  if (!e) return 0;
  if (e.resetAt <= Date.now()) {
    limits.delete(key);
    return 0;
  }
  return e.count;
}
function hit(key: string, windowMs: number) {
  const now = Date.now();
  if (limits.size > 5000) for (const [k, e] of limits) if (e.resetAt <= now) limits.delete(k);
  const e = limits.get(key);
  if (!e || e.resetAt <= now) limits.set(key, { count: 1, resetAt: now + windowMs });
  else e.count += 1;
}
function guard(key: string, max: number) {
  if (used(key) >= max) throw new Fail(429, "Preveč poskusov. Počakajte nekaj minut in poskusite znova.");
}
function take(key: string, max: number, windowMs: number) {
  guard(key, max);
  hit(key, windowMs);
}

/* ---------- Preverjanje zahtev ---------- */
function checkOrigin(req: IncomingMessage) {
  const site = header(req, "sec-fetch-site");
  if (site && site !== "same-origin") throw new Fail(403, "Zahteva ni dovoljena.");
  const origin = header(req, "origin");
  let host = "";
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    throw new Fail(403, "Zahteva ni dovoljena.");
  }
  const allowed = [header(req, "host"), header(req, "x-forwarded-host"), process.env.RAILWAY_PUBLIC_DOMAIN || ""].filter(Boolean).map((h) => h.toLowerCase());
  if (!allowed.includes(host)) throw new Fail(403, "Zahteva ni dovoljena.");
  if (!header(req, "content-type").toLowerCase().startsWith("application/json")) throw new Fail(415, "Neveljavni podatki.");
}

function readJsonBody(req: IncomingMessage, limit = 4096): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) return reject(new Fail(413, "Podatki so predolgi."));
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
        resolve(body);
      } catch {
        reject(new Fail(400, "Neveljavni podatki."));
      }
    });
    req.on("error", reject);
  });
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const normalizeEmail = (v: unknown) => str(v).normalize("NFKC").trim().toLowerCase();

function validEmail(v: unknown): string {
  const email = normalizeEmail(v);
  if (!email) throw new Fail(400, "Vpišite e-poštni naslov.", "email");
  if (email.length > 200 || !EMAIL_RE.test(email)) throw new Fail(400, "Vpišite veljaven e-poštni naslov, na primer ime@primer.si.", "email");
  return email;
}

function newPassword(v: unknown, confirm: unknown, field: string): string {
  const pw = str(v);
  if ([...pw].length < MIN_PASSWORD) throw new Fail(400, "Geslo mora imeti vsaj " + MIN_PASSWORD + " znakov.", field);
  if (pw.length > MAX_PASSWORD) throw new Fail(400, "Geslo je predolgo (največ " + MAX_PASSWORD + " znakov).", field);
  if (!pw.trim()) throw new Fail(400, "Geslo ne sme biti sestavljeno samo iz presledkov.", field);
  if (str(confirm) !== pw) throw new Fail(400, "Gesli se ne ujemata.", "confirm");
  return pw;
}

function givenPassword(v: unknown, field = "password"): string {
  const pw = str(v);
  if (!pw) throw new Fail(400, "Vpišite geslo.", field);
  if (pw.length > MAX_PASSWORD) throw new Fail(400, "Geslo je predolgo.", field);
  return pw;
}

async function requireSession(req: IncomingMessage) {
  const session = await currentSession(req);
  if (!session) throw new Fail(401, "Niste prijavljeni. Prijavite se znova.");
  return session;
}

async function confirmPassword(user: Account, pw: string, field: string) {
  const key = "confirm:" + user.id;
  take(key, 8, 15 * MIN);
  if (!(await verifyPassword(pw, user.passwordHash))) throw new Fail(400, "Geslo ni pravilno.", field);
  limits.delete(key);
}

async function state(req: IncomingMessage, user: Account | null, extra: Record<string, unknown> = {}) {
  return { user: user ? publicAccount(user) : null, deviceAlerts: await deviceAlertCount(req), admin: user ? await isAdminRequest(req) : false, ...extra };
}

async function maybeMove(req: IncomingMessage, user: Account, body: Record<string, unknown>) {
  if (body.moveAlerts !== true) return { moved: 0, skipped: 0 };
  try {
    return await moveDeviceAlerts(req, user.id);
  } catch (error) {
    console.error("[profili] prenos obvestil ni uspel:", error);
    return { moved: 0, skipped: 0 };
  }
}

async function route(req: IncomingMessage, res: ServerResponse, url: URL) {
  const method = req.method || "GET";
  if (url.pathname === "/api/account") {
    if (method !== "GET" && method !== "HEAD") throw new Fail(405, "Metoda ni dovoljena.");
    const session = await currentSession(req);
    return json(res, 200, await state(req, session?.user ?? null), session ? undefined : ensureDeviceCookie(req));
  }
  if (method !== "POST") throw new Fail(405, "Metoda ni dovoljena.");
  checkOrigin(req);
  if (url.pathname === "/api/account/favorites") {
    const session = await requireSession(req);
    take("favorites:" + session.user.id, 240, 5 * MIN);
    const data = await readJsonBody(req, 65536);
    if (data.userId !== session.user.id) throw new Fail(409, "Profil se je spremenil. Osvežite stran.");
    const merge = data.merge ?? [];
    const changes = data.changes ?? [];
    if (!Array.isArray(merge) || !Array.isArray(changes) || merge.length > 1000 || changes.length > 1000) {
      throw new Fail(400, "Neveljavne priljubljene.");
    }
    if (merge.length === 0 && changes.length === 0) {
      return json(res, 200, { favorites: session.user.favorites ?? [] });
    }
    const favorites = await mutateAccounts((store) => {
      const user = store.users[session.user.id];
      if (!user || !store.sessions[session.key]) throw new Fail(401, "Niste prijavljeni. Prijavite se znova.");
      let next = [...(user.favorites ?? [])];
      for (const id of merge) {
        const resort = favoriteResort(id);
        if (resort && !next.includes(resort)) next.push(resort);
      }
      for (const change of changes) {
        if (!change || typeof change !== "object") continue;
        const c = change as Record<string, unknown>;
        const resort = favoriteResort(c.resort);
        if (!resort || typeof c.on !== "boolean") continue;
        next = next.filter((id) => id !== resort);
        if (c.on) next.unshift(resort);
      }
      user.favorites = next.slice(0, 1000);
      user.updatedAt = new Date().toISOString();
      return user.favorites;
    });
    return json(res, 200, { favorites });
  }
  const ip = clientIp(req);
  take("all:" + ip, 60, 5 * MIN);
  const body = await readJsonBody(req);

  switch (url.pathname) {
    case "/api/account/register": {
      const email = validEmail(body.email);
      const pw = newPassword(body.password, body.confirm, "password");
      take("reg:" + ip, 10, 60 * MIN);
      const taken = () => new Fail(409, "Profil s tem e-poštnim naslovom že obstaja. Prijavite se.", "email");
      if (findByEmail(await loadAccounts(), email)) throw taken();
      const passwordHash = await hashPassword(pw);
      const previous = await currentSession(req);
      const { user, token } = await mutateAccounts((store) => {
        if (findByEmail(store, email)) throw taken();
        if (Object.keys(store.users).length >= MAX_ACCOUNTS) throw new Fail(503, "Registracija trenutno ni mogoča.");
        const now = new Date().toISOString();
        const user: Account = { id: randomBytes(12).toString("hex"), email, passwordHash, createdAt: now, updatedAt: now };
        store.users[user.id] = user;
        if (previous) delete store.sessions[previous.key];
        return { user, token: addSession(store, user.id) };
      });
      void trackAccount(req, "register", user.email);
      return json(res, 201, await state(req, user, await maybeMove(req, user, body)), accountCookie(req, token));
    }

    case "/api/account/login": {
      const email = validEmail(body.email);
      const pw = givenPassword(body.password);
      const ipKey = "login-ip:" + ip;
      const emailKey = "login-email:" + email;
      guard(ipKey, 20);
      guard(emailKey, 8);
      hit(ipKey, 15 * MIN);
      hit(emailKey, 15 * MIN);
      const found = findByEmail(await loadAccounts(), email);
      const ok = found ? await verifyPassword(pw, found.passwordHash) : (await burnPasswordCheck(pw), false);
      if (!found || !ok) throw new Fail(401, "E-poštni naslov ali geslo ni pravilno.");
      limits.delete(emailKey);
      const ipEntry = limits.get(ipKey);
      if (ipEntry) ipEntry.count -= 1;
      const previous = await currentSession(req);
      const token = await mutateAccounts((store) => {
        if (store.users[found.id]?.passwordHash !== found.passwordHash) throw new Fail(401, "E-poštni naslov ali geslo ni pravilno.");
        if (previous) delete store.sessions[previous.key];
        return addSession(store, found.id);
      });
      void trackAccount(req, "login", found.email);
      return json(res, 200, await state(req, found, await maybeMove(req, found, body)), accountCookie(req, token));
    }

    case "/api/account/logout": {
      const session = await currentSession(req);
      if (session) await mutateAccounts((store) => void delete store.sessions[session.key]);
      return json(res, 200, await state(req, null), accountCookie(req, null));
    }

    case "/api/account/password": {
      const { user } = await requireSession(req);
      const current = givenPassword(body.current, "current");
      const next = newPassword(body.password, body.confirm, "password");
      await confirmPassword(user, current, "current");
      if (current === next) throw new Fail(400, "Novo geslo mora biti drugačno od trenutnega.", "password");
      const passwordHash = await hashPassword(next);
      const token = await mutateAccounts((store) => {
        const u = store.users[user.id];
        if (!u || u.passwordHash !== user.passwordHash) throw new Fail(401, "Niste prijavljeni. Prijavite se znova.");
        u.passwordHash = passwordHash;
        u.updatedAt = new Date().toISOString();
        dropSessions(store, user.id);
        return addSession(store, user.id);
      });
      return json(res, 200, await state(req, user), accountCookie(req, token));
    }

    case "/api/account/delete": {
      const { user } = await requireSession(req);
      await confirmPassword(user, givenPassword(body.password), "password");
      await deleteAccountAlerts(user.id);
      await mutateAccounts((store) => {
        delete store.users[user.id];
        dropSessions(store, user.id);
      });
      await deleteAccountAlerts(user.id);
      try {
        const { deleteAccountResetTokens } = await import("./reset.ts");
        await deleteAccountResetTokens(user.id);
      } catch {
        console.error("[profili] povezav izbrisanega profila ni bilo mogoče odstraniti");
      }
      return json(res, 200, await state(req, null), accountCookie(req, null));
    }

    case "/api/account/move-alerts": {
      const { user } = await requireSession(req);
      return json(res, 200, await state(req, user, await moveDeviceAlerts(req, user.id)));
    }

    default:
      throw new Fail(404, "Ni najdeno.");
  }
}

export async function handleAccount(req: IncomingMessage, res: ServerResponse, url: URL) {
  try {
    await route(req, res, url);
  } catch (error) {
    if (error instanceof Fail) return json(res, error.status, { error: error.message, ...(error.field ? { field: error.field } : {}) });
    console.error("[profili] napaka:", error);
    if (!res.headersSent) json(res, 500, { error: "Prišlo je do napake. Poskusite znova." });
  }
}
