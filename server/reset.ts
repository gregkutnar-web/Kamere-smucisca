import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { allowRequest, clientKey } from "../lib/rate-limit.ts";
import { accountCookie, addSession, dropSessions, findByEmail, hashPassword, mutateAccounts } from "./accounts-store.ts";
import { appUrl, button, emailConfigured, esc, mailShell, sendEmail } from "./mail.ts";
import { createLock, dataFile, readJson, writeJson } from "./storage.ts";

type ResetRecord = { hash: string; userId: string; expiresAt: number; usedAt: number | null };
type ResetStore = { version: 1; tokens: ResetRecord[] };

const FILE = dataFile("ponastavitve.json");
const TTL_MS = 60 * 60 * 1000;
const locked = createLock();
const NEUTRAL = "Če profil s tem e-poštnim naslovom obstaja, smo poslali povezavo za ponastavitev gesla. Preverite tudi mapo z neželeno pošto.";

async function load(): Promise<ResetStore> {
  const parsed = await readJson<ResetStore>(FILE);
  if (parsed && Array.isArray(parsed.tokens)) return parsed;
  return { version: 1, tokens: [] };
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function prune(store: ResetStore) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  store.tokens = store.tokens.filter((t) => t.expiresAt > cutoff);
}

function headersOf(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value) continue;
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

function json(res: ServerResponse, status: number, payload: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
  res.end(JSON.stringify(payload));
}

function html(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.end(body);
}

function readBody(req: IncomingMessage, limit = 4096): Promise<string> {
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

function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const EMAIL_RE = /^[^\s@<>"',;:\\()\[\]]+@[^\s@<>"',;:\\()\[\]]+\.[^\s@<>"',;:\\()\[\]\d.]{2,}$/;

async function requestReset(req: IncomingMessage, res: ServerResponse) {
  if (!sameOrigin(req)) return json(res, 403, { error: "Zahteva ni dovoljena." });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await readBody(req)) as Record<string, unknown>;
  } catch {
    return json(res, 400, { error: "Neveljavni podatki." });
  }
  const email = typeof body.email === "string" ? body.email.normalize("NFKC").trim().toLowerCase() : "";
  if (!email || email.length > 200 || !EMAIL_RE.test(email)) return json(res, 400, { error: "Vpišite veljaven e-poštni naslov, na primer ime@primer.si.", field: "email" });

  const ip = clientKey(headersOf(req));
  const emailKey = createHash("sha256").update(email).digest("hex").slice(0, 24);
  if (!allowRequest("reset-ip:" + ip, 8, 15 * 60_000) || !allowRequest("reset-email:" + emailKey, 4, 15 * 60_000)) {
    return json(res, 429, { error: "Preveč zahtev. Počakajte nekaj minut in poskusite znova." });
  }

  const { loadAccounts } = await import("./accounts-store.ts");
  const user = findByEmail(await loadAccounts(), email);
  if (user && emailConfigured()) {
    const token = randomBytes(32).toString("base64url");
    await locked(async () => {
      const store = await load();
      prune(store);
      for (const item of store.tokens) if (item.userId === user.id && !item.usedAt) item.usedAt = Date.now();
      store.tokens.push({ hash: hashToken(token), userId: user.id, expiresAt: Date.now() + TTL_MS, usedAt: null });
      await writeJson(FILE, store);
    });
    const link = appUrl() + "/ponastavitev?zeton=" + encodeURIComponent(token);
    const htmlBody =
      "<p>Prejeli smo zahtevo za novo geslo profila na strani Kamere smučišč.</p>" +
      button(link, "Nastavi novo geslo") +
      "<p>Povezava velja 1 uro in jo lahko uporabite samo enkrat.</p>" +
      "<p>Stran je zaščitena z geslom strani. Če vas najprej vpraša za geslo strani, ga vpišite, nato boste lahko nastavili novo geslo profila.</p>" +
      '<p style="font-size:13px;color:#5e5a55;">Če ponastavitve niste zahtevali, to sporočilo prezrite. Geslo ostane nespremenjeno.</p>' +
      '<p style="font-size:13px;word-break:break-all;"><a href="' + esc(link) + '" style="color:#0055b3;">' + esc(link) + "</a></p>";
    const text = "Ponastavitev gesla\n\nOdprite povezavo (velja 1 uro, samo enkrat):\n" + link + "\n\nČe stran najprej vpraša za geslo strani, ga vpišite. Nato nastavite novo geslo profila.\n\nČe ponastavitve niste zahtevali, sporočilo prezrite.";
    const sent = await sendEmail(user.email, "Ponastavitev gesla · Kamere smučišč", mailShell("Ponastavitev gesla", htmlBody, "Kamere smučišč · skikamera.si"), text);
    if (!sent.ok) console.error("[profili] e-pošta za ponastavitev ni bila poslana:", sent.reason);
  } else if (user && !emailConfigured()) {
    console.error("[profili] ponastavitev gesla: pošiljanje e-pošte ni nastavljeno");
  }
  return json(res, 200, { ok: true, message: NEUTRAL });
}

async function findValid(token: string): Promise<ResetRecord | null> {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const store = await load();
  const hash = hashToken(token);
  const found = store.tokens.find((t) => t.hash === hash);
  if (!found || found.usedAt || found.expiresAt <= Date.now()) return null;
  return found;
}

function page(options: { token?: string; error?: string; invalid?: boolean; done?: boolean }): string {
  const eye = '<button type="button" class="eye" data-eye aria-label="Pokaži geslo" aria-pressed="false"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.75 12S6 5.75 12 5.75 21.25 12 21.25 12 18 18.25 12 18.25 2.75 12 2.75 12Z"/><circle cx="12" cy="12" r="2.75"/><path class="slash" d="m4.5 4.5 15 15" style="display:none"/></svg></button>';
  let content = "";
  if (options.done) {
    content = '<p>Geslo je spremenjeno in ste prijavljeni.</p><p><a class="btn" href="/">Odpri domačo stran</a></p>';
  } else if (options.invalid) {
    content = '<p>Ta povezava ni veljavna ali je potekla. Povezava velja 1 uro in samo enkrat.</p><p><a class="btn" href="/">Nazaj na začetek</a></p><p class="muted">Novo povezavo lahko zahtevate v profilu z izbiro »Pozabljeno geslo?«.</p>';
  } else {
    content = '<form method="post" action="/ponastavitev" autocomplete="on">' +
      '<input type="hidden" name="zeton" value="' + esc(options.token || "") + '">' +
      '<label for="geslo">Novo geslo</label><div class="pw"><input id="geslo" name="password" type="password" autocomplete="new-password" minlength="8" required placeholder="Vsaj 8 znakov">' + eye + "</div>" +
      '<label for="potrdi">Ponovi geslo</label><div class="pw"><input id="potrdi" name="confirm" type="password" autocomplete="new-password" minlength="8" required>' + eye + "</div>" +
      (options.error ? '<p class="error" role="alert">' + esc(options.error) + "</p>" : "") +
      '<button class="btn" type="submit">Shrani novo geslo</button></form>';
  }
  return '<!doctype html><html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Novo geslo · Kamere smučišč</title>' +
    "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f5f7;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}main{width:min(420px,calc(100% - 32px));background:#fff;border-radius:24px;padding:28px 24px;box-shadow:0 12px 40px rgba(0,0,0,.08)}h1{font-size:28px;margin:0 0 12px}p{line-height:1.5}label{display:block;font-weight:600;margin:14px 0 6px}.pw{position:relative}input{width:100%;box-sizing:border-box;font-size:16px;padding:12px 48px 12px 14px;border:1px solid #d2d2d7;border-radius:14px}input:focus{outline:2px solid #0071e3;border-color:#0071e3}.eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:40px;height:40px;border:0;background:transparent;color:#6e6e73;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}.eye[aria-pressed=true]{color:#0071e3}.btn{display:inline-block;margin-top:18px;background:#0071e3;color:#fff;border:0;border-radius:999px;padding:12px 22px;font-size:16px;font-weight:700;text-decoration:none;cursor:pointer}.error{color:#b42318}.muted{color:#6e6e73;font-size:14px}@media (prefers-color-scheme:dark){body{background:#000;color:#f5f5f7}main{background:#1c1c1e}input{background:#2c2c2e;color:#f5f5f7;border-color:#3a3a3c}}</style></head>" +
    '<body><main><div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0071e3;">Kamere smučišč</div><h1>Novo geslo</h1>' + content + "</main>" +
    "<script>document.querySelectorAll('[data-eye]').forEach(function(btn){btn.addEventListener('click',function(){var input=btn.parentElement.querySelector('input');var show=input.type==='password';input.type=show?'text':'password';btn.setAttribute('aria-pressed',show?'true':'false');btn.setAttribute('aria-label',show?'Skrij geslo':'Pokaži geslo');var slash=btn.querySelector('.slash');if(slash)slash.style.display=show?'':'none';});});</script></body></html>";
}

async function showReset(req: IncomingMessage, res: ServerResponse, url: URL) {
  const token = url.searchParams.get("zeton") || "";
  const valid = await findValid(token);
  if (!valid) return html(res, 400, page({ invalid: true }));
  return html(res, 200, page({ token }));
}

async function submitReset(req: IncomingMessage, res: ServerResponse) {
  if (!sameOrigin(req)) return html(res, 403, page({ invalid: true }));
  const ip = clientKey(headersOf(req));
  if (!allowRequest("reset-submit:" + ip, 12, 15 * 60_000)) return html(res, 429, page({ error: "Preveč poskusov. Počakajte nekaj minut.", token: "" }));
  const raw = await readBody(req).catch(() => "");
  const form = new URLSearchParams(raw);
  const token = form.get("zeton") || "";
  const password = form.get("password") || "";
  const confirm = form.get("confirm") || "";
  const valid = await findValid(token);
  if (!valid) return html(res, 400, page({ invalid: true }));
  if ([...password].length < 8) return html(res, 400, page({ token, error: "Geslo mora imeti vsaj 8 znakov." }));
  if (password.length > 200) return html(res, 400, page({ token, error: "Geslo je predolgo." }));
  if (!password.trim()) return html(res, 400, page({ token, error: "Geslo ne sme biti sestavljeno samo iz presledkov." }));
  if (password !== confirm) return html(res, 400, page({ token, error: "Gesli se ne ujemata." }));

  const passwordHash = await hashPassword(password);
  let sessionToken: string | null = null;
  const consumed = await locked(async () => {
    const store = await load();
    const item = store.tokens.find((t) => t.hash === hashToken(token));
    if (!item || item.usedAt || item.expiresAt <= Date.now()) return false;
    item.usedAt = Date.now();
    await writeJson(FILE, store);
    return true;
  });
  if (!consumed) return html(res, 400, page({ invalid: true }));

  try {
    sessionToken = await mutateAccounts((store) => {
      const user = store.users[valid.userId];
      if (!user) throw new Error("missing");
      user.passwordHash = passwordHash;
      user.updatedAt = new Date().toISOString();
      dropSessions(store, user.id);
      return addSession(store, user.id);
    });
  } catch {
    return html(res, 400, page({ invalid: true }));
  }
  res.writeHead(303, {
    Location: "/",
    "Set-Cookie": accountCookie(req, sessionToken),
    "Cache-Control": "no-store",
  });
  res.end();
}

export function isResetPath(pathname: string): boolean {
  return pathname === "/ponastavitev" || pathname === "/api/account/forgot";
}

export async function handleReset(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const method = req.method || "GET";
  if (url.pathname === "/api/account/forgot") {
    if (method !== "POST") return json(res, 405, { error: "Metoda ni dovoljena." });
    return requestReset(req, res);
  }
  if (url.pathname === "/ponastavitev") {
    if (method === "GET" || method === "HEAD") return showReset(req, res, url);
    if (method === "POST") return submitReset(req, res);
    return json(res, 405, { error: "Metoda ni dovoljena." });
  }
}
