import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isSecureRequest, readCookie } from "./auth.ts";
import { createLock, dataFile, readJson, writeJson } from "./storage.ts";

export const ACCOUNT_COOKIE = "smucisca_profil";
export const ACCOUNT_SESSION_SECONDS = 90 * 24 * 60 * 60;
const MAX_SESSIONS_PER_USER = 20;
const FILE = dataFile("profili.json");

export type Account = { id: string; email: string; passwordHash: string; createdAt: string; updatedAt: string; favorites?: string[] };
type Session = { userId: string; createdAt: number; expiresAt: number };
export type AccountStore = { version: 1; users: Record<string, Account>; sessions: Record<string, Session> };
export type PublicAccount = { id: string; email: string; createdAt: string };
export type ActiveSession = { key: string; user: Account };

let cache: AccountStore | null = null;
const locked = createLock();

export async function loadAccounts(): Promise<AccountStore> {
  if (cache) return cache;
  const parsed = await readJson<AccountStore>(FILE);
  if (parsed && (typeof parsed.users !== "object" || typeof parsed.sessions !== "object")) throw new Error("Neveljavna datoteka profilov.");
  cache ??= parsed ?? { version: 1, users: {}, sessions: {} };
  return cache;
}

/** Spremembe na kopiji; v pomnilnik gredo šele po uspešnem zapisu. */
export function mutateAccounts<T>(fn: (draft: AccountStore) => T | Promise<T>): Promise<T> {
  return locked(async () => {
    const draft = structuredClone(await loadAccounts());
    const now = Date.now();
    for (const [key, s] of Object.entries(draft.sessions)) if (s.expiresAt <= now || !draft.users[s.userId]) delete draft.sessions[key];
    const result = await fn(draft);
    await writeJson(FILE, draft);
    cache = draft;
    return result;
  });
}

export function publicAccount(user: Account): PublicAccount {
  return { id: user.id, email: user.email, createdAt: user.createdAt };
}

export function findByEmail(store: AccountStore, email: string): Account | undefined {
  return Object.values(store.users).find((u) => u.email === email);
}

/* ---------- Gesla (scrypt) ---------- */
const N = 32768, R = 8, P = 1, KEYLEN = 64;
let running = 0;
const waiting: (() => void)[] = [];

async function derive(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await new Promise<Buffer>((resolve, reject) =>
      scrypt(password.normalize("NFKC"), salt, KEYLEN, { N: n, r, p, maxmem: 96 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
    );
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, N, R, P);
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

let dummy: Promise<string> | null = null;
/** Pri neznanem naslovu porabimo enak čas kot pri znanem. */
export async function burnPasswordCheck(password: string) {
  dummy ??= hashPassword(randomBytes(12).toString("hex"));
  await verifyPassword(password, await dummy);
}

/* ---------- Seje ---------- */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const tokenKey = (token: string) => createHash("sha256").update(token).digest("hex");

export function addSession(store: AccountStore, userId: string): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const mine = Object.entries(store.sessions).filter(([, s]) => s.userId === userId).sort((a, b) => b[1].createdAt - a[1].createdAt);
  for (const [key] of mine.slice(MAX_SESSIONS_PER_USER - 1)) delete store.sessions[key];
  store.sessions[tokenKey(token)] = { userId, createdAt: now, expiresAt: now + ACCOUNT_SESSION_SECONDS * 1000 };
  return token;
}

export function dropSessions(store: AccountStore, userId: string) {
  for (const [key, s] of Object.entries(store.sessions)) if (s.userId === userId) delete store.sessions[key];
}

export async function currentSession(req: IncomingMessage): Promise<ActiveSession | null> {
  let token: string | undefined;
  try {
    token = readCookie(req, ACCOUNT_COOKIE);
  } catch {
    return null;
  }
  if (!token || !TOKEN_RE.test(token)) return null;
  const store = await loadAccounts();
  const key = tokenKey(token);
  const session = store.sessions[key];
  if (!session || session.expiresAt <= Date.now()) return null;
  const user = store.users[session.userId];
  return user ? { key, user } : null;
}

export function accountCookie(req: IncomingMessage, token: string | null): string {
  const secure = isSecureRequest(req) || process.env.RAILWAY_ENVIRONMENT_ID ? "; Secure" : "";
  return ACCOUNT_COOKIE + "=" + (token ?? "") + "; Path=/; Max-Age=" + (token ? ACCOUNT_SESSION_SECONDS : 0) + "; HttpOnly; SameSite=Lax" + secure;
}
