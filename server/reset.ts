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

const stopped = new WeakSet<ServerResponse>();

function closed(res: ServerResponse): boolean {
 return stopped.has(res) || res.destroyed || res.writableEnded;
}

function ensureActive(res: ServerResponse) {
 if (closed(res)) throw new Error("reset request ended");
}

function json(res: ServerResponse, status: number, payload: unknown, extra: Record<string, string> = {}) {
 if (closed(res)) return;
 res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
 res.end(JSON.stringify(payload));
}

function html(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}) {
 if (closed(res)) return;
 // Same-origin preserves the Origin header of browser form submissions.
 // Other websites still receive no referrer containing the reset token.
 res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin", ...extra });
 res.end(body);
}

function readBody(req: IncomingMessage, limit = 4096): Promise<string> {
 return new Promise((resolve, reject) => {
  let size = 0;
  const chunks: Buffer[] = [];
  let done = false;
  const cleanup = () => {
   clearTimeout(timer);
   req.off("data", onData);
   req.off("end", onEnd);
   req.off("aborted", onAbort);
   req.off("close", onClose);
  };
  const fail = (error: Error) => {
   if (done) return;
   done = true;
   cleanup();
   req.resume();
   reject(error);
  };
  const onData = (chunk: Buffer) => {
   size += chunk.length;
   if (size > limit) {
    fail(new Error("too big"));
    return;
   }
   chunks.push(chunk);
  };
  const onEnd = () => {
   if (done) return;
   done = true;
   cleanup();
   resolve(Buffer.concat(chunks).toString("utf8"));
  };
  const onAbort = () => fail(new Error("request closed"));
  const onClose = () => { if (!req.complete) onAbort(); };
  const timer = setTimeout(() => fail(new Error("request body timeout")), 8_000);
  req.on("data", onData);
  req.on("end", onEnd);
  req.on("error", fail);
  req.once("close", () => req.off("error", fail));
  req.on("aborted", onAbort);
  req.on("close", onClose);
  if (req.destroyed) onAbort();
 });
}

function sameOrigin(req: IncomingMessage): boolean {
 const origin = req.headers.origin;
 if (!origin) return true;
 // Compatibility with reset pages opened before the referrer-policy fix.
 if (origin === "null") return req.headers["sec-fetch-site"] === "same-origin";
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
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid body");
  } catch {
    return json(res, 400, { error: "Neveljavni podatki." });
  }
  const result = await createReset(req, res, body.email);
  return json(res, result.status, result.payload);
}

type ResetResult = { status: number; payload: { ok?: boolean; message?: string; error?: string; field?: string } };

async function createReset(req: IncomingMessage, res: ServerResponse, value: unknown): Promise<ResetResult> {
  const body = { email: value };
  const jsonFailure = (_res: ServerResponse, status: number, payload: ResetResult["payload"]): ResetResult => ({ status, payload });
  const email = typeof body.email === "string" ? body.email.normalize("NFKC").trim().toLowerCase() : "";
  if (!email || email.length > 200 || !EMAIL_RE.test(email)) return jsonFailure(res, 400, { error: "Vpišite veljaven e-poštni naslov, na primer ime@primer.si.", field: "email" });

  const ip = clientKey(headersOf(req));
  const emailKey = createHash("sha256").update(email).digest("hex").slice(0, 24);
  if (!allowRequest("reset-ip:" + ip, 8, 15 * 60_000) || !allowRequest("reset-email:" + emailKey, 4, 15 * 60_000)) {
    return jsonFailure(res, 429, { error: "Preveč zahtev. Počakajte nekaj minut in poskusite znova." });
  }

  const { loadAccounts } = await import("./accounts-store.ts");
  const user = findByEmail(await loadAccounts(), email);
  if (user && emailConfigured()) {
    const token = randomBytes(32).toString("base64url");
    await locked(async () => {
      const store = await load();
      ensureActive(res);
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
    ensureActive(res);
    const sent = await sendEmail(user.email, "Ponastavitev gesla · Kamere smučišč", mailShell("Ponastavitev gesla", htmlBody, "Kamere smučišč · skikamera.si"), text);
    if (!sent.ok) console.error("[profili] e-pošta za ponastavitev ni bila poslana:", sent.reason);
  } else if (user && !emailConfigured()) {
    console.error("[profili] ponastavitev gesla: pošiljanje e-pošte ni nastavljeno");
  }
  return jsonFailure(res, 200, { ok: true, message: NEUTRAL });
}

type InvalidReason = "expired" | "used" | "invalid";

async function tokenState(token: string): Promise<{ valid: ResetRecord; reason?: never } | { valid: null; reason: InvalidReason }> {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return { valid: null, reason: "invalid" };
  const store = await load();
  const hash = hashToken(token);
  const found = store.tokens.find((t) => t.hash === hash);
  if (!found) return { valid: null, reason: "invalid" };
  if (found.usedAt) return { valid: null, reason: "used" };
  if (found.expiresAt <= Date.now()) return { valid: null, reason: "expired" };
  return { valid: found };
}

export async function deleteAccountResetTokens(userId: string): Promise<void> {
  await locked(async () => {
    const store = await load();
    const before = store.tokens.length;
    store.tokens = store.tokens.filter((t) => t.userId !== userId);
    if (store.tokens.length !== before) await writeJson(FILE, store);
  });
}

type PageOptions = {
  token?: string;
  error?: string;
  invalid?: InvalidReason;
  done?: boolean;
  request?: boolean;
  notice?: string;
  unavailable?: boolean;
  retry?: string;
};

function page(options: PageOptions): string {
  const eye = '<button type="button" class="eye" data-eye aria-label="Pokaži geslo" aria-pressed="false"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.75 12S6 5.75 12 5.75 21.25 12 21.25 12 18 18.25 12 18.25 2.75 12 2.75 12Z"/><circle cx="12" cy="12" r="2.75"/><path class="slash" d="m4.5 4.5 15 15" style="display:none"/></svg></button>';
  let content = "";
  if (options.done) {
    content = '<p>Geslo je spremenjeno in ste prijavljeni.</p><p><a class="btn" href="/">Odpri domačo stran</a></p>';
  } else if (options.invalid) {
    const message = options.invalid === "expired"
      ? "Ta povezava je potekla. Povezava za ponastavitev gesla velja 1 uro."
      : options.invalid === "used"
        ? "Ta povezava je bila že uporabljena ali zamenjana z novejšo. Vsaka povezava deluje samo enkrat. Če ste že prejeli novejše e-poštno sporočilo, uporabite povezavo iz njega."
        : "Ta povezava ni veljavna. Odprite celotno povezavo iz e-poštnega sporočila ali zahtevajte novo.";
    content = '<p role="alert">' + message + '</p><p><a class="btn" href="/ponastavitev?nova=1">Zahtevaj novo povezavo</a></p><p><a href="/">Nazaj na začetek</a></p>';
  } else if (options.request) {
    content = '<p>Vpišite e-poštni naslov svojega profila. Poslali vam bomo novo povezavo za ponastavitev gesla.</p>' +
      '<form method="post" action="/ponastavitev"><input type="hidden" name="action" value="nova">' +
      '<label for="email">E-poštni naslov</label><input id="email" name="email" type="email" autocomplete="email" maxlength="200" required>' +
      (options.error ? '<p class="error" role="alert">' + esc(options.error) + "</p>" : "") +
      '<button class="btn" type="submit">Pošlji novo povezavo</button></form><p><a href="/">Nazaj na začetek</a></p>';
  } else if (options.notice) {
    content = '<p role="status">' + esc(options.notice) + '</p><p><a class="btn" href="/">Nazaj na začetek</a></p>';
  } else if (options.unavailable) {
    content = '<p role="alert">' + esc(options.error || "Ponastavitev gesla trenutno ni uspela. Poskusite znova čez nekaj trenutkov.") + "</p>" +
      (options.retry ? '<p><a class="btn" href="' + esc(options.retry) + '">Poskusi znova</a></p>' : "") +
      '<p><a class="btn" href="/ponastavitev?nova=1">Zahtevaj novo povezavo</a></p><p><a href="/">Nazaj na začetek</a></p>';
  } else {
    content = '<form method="post" action="/ponastavitev" autocomplete="on">' +
      '<input type="hidden" name="zeton" value="' + esc(options.token || "") + '">' +
      '<label for="geslo">Novo geslo</label><div class="pw"><input id="geslo" name="password" type="password" autocomplete="new-password" minlength="8" required placeholder="Vsaj 8 znakov">' + eye + "</div>" +
      '<label for="potrdi">Ponovi geslo</label><div class="pw"><input id="potrdi" name="confirm" type="password" autocomplete="new-password" minlength="8" required>' + eye + "</div>" +
      (options.error ? '<p class="error" role="alert">' + esc(options.error) + "</p>" : "") +
      '<button class="btn" type="submit">Shrani novo geslo</button></form>';
  }
  return '<!doctype html><html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="same-origin"><title>Novo geslo · Kamere smučišč</title>' +
    "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f5f7;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}main{width:min(420px,calc(100% - 32px));background:#fff;border-radius:24px;padding:28px 24px;box-shadow:0 12px 40px rgba(0,0,0,.08)}h1{font-size:28px;margin:0 0 12px}p{line-height:1.5}label{display:block;font-weight:600;margin:14px 0 6px}.pw{position:relative}input{width:100%;box-sizing:border-box;font-size:16px;padding:12px 48px 12px 14px;border:1px solid #d2d2d7;border-radius:14px}input:focus{outline:2px solid #0071e3;border-color:#0071e3}.eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:40px;height:40px;border:0;background:transparent;color:#6e6e73;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}.eye[aria-pressed=true]{color:#0071e3}.btn{display:inline-block;margin-top:18px;background:#0071e3;color:#fff;border:0;border-radius:999px;padding:12px 22px;font-size:16px;font-weight:700;text-decoration:none;cursor:pointer}.error{color:#b42318}.muted{color:#6e6e73;font-size:14px}@media (prefers-color-scheme:dark){body{background:#000;color:#f5f5f7}main{background:#1c1c1e}input{background:#2c2c2e;color:#f5f5f7;border-color:#3a3a3c}}</style></head>" +
    '<body><main><div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0071e3;">Kamere smučišč</div><h1>Novo geslo</h1>' + content + "</main>" +
    "<script>document.querySelectorAll('[data-eye]').forEach(function(btn){btn.addEventListener('click',function(){var input=btn.parentElement.querySelector('input');var show=input.type==='password';input.type=show?'text':'password';btn.setAttribute('aria-pressed',show?'true':'false');btn.setAttribute('aria-label',show?'Skrij geslo':'Pokaži geslo');var slash=btn.querySelector('.slash');if(slash)slash.style.display=show?'':'none';});});document.querySelectorAll('form').forEach(function(form){var btn=form.querySelector('button[type=submit]');if(!btn)return;var label=btn.textContent;form.addEventListener('submit',function(){setTimeout(function(){btn.disabled=true;btn.textContent='Počakajte …';},0);});window.addEventListener('pageshow',function(){btn.disabled=false;btn.textContent=label;});});</script></body></html>";
}

async function showReset(req: IncomingMessage, res: ServerResponse, url: URL) {
  // Odpiranje povezave (tudi predogled v e-pošti) povezave ne porabi.
  if (!url.searchParams.has("zeton") && (url.searchParams.has("nova") || !url.search)) {
    return html(res, 200, page({ request: true }));
  }
  const token = (url.searchParams.get("zeton") || "").trim();
  const state = await tokenState(token);
  if (!state.valid) return html(res, 400, page({ invalid: state.reason }));
  return html(res, 200, page({ token }));
}

async function submitReset(req: IncomingMessage, res: ServerResponse) {
  if (!sameOrigin(req)) return html(res, 403, page({ unavailable: true, error: "Zahteva ni dovoljena. Ponovno odprite povezavo iz e-poštnega sporočila ali zahtevajte novo povezavo." }));
  const ip = clientKey(headersOf(req));
  let raw: string;
  try {
    raw = await readBody(req);
  } catch {
    return html(res, 400, page({ unavailable: true, error: "Obrazca ni bilo mogoče prebrati. Ponovno odprite povezavo iz e-poštnega sporočila ali zahtevajte novo povezavo." }));
  }
  const form = new URLSearchParams(raw);
  if (form.get("action") === "nova") {
    const result = await createReset(req, res, form.get("email"));
    if (result.status === 200) return html(res, 200, page({ notice: result.payload.message || NEUTRAL }));
    return html(res, result.status, page({ request: true, error: result.payload.error || "Povezave ni bilo mogoče poslati. Poskusite znova." }));
  }
  const token = form.get("zeton") || "";
  const retry = /^[A-Za-z0-9_-]{40,60}$/.test(token) ? "/ponastavitev?zeton=" + encodeURIComponent(token) : "/ponastavitev?nova=1";
  retryPaths.set(res, retry);
  if (!allowRequest("reset-submit:" + ip, 12, 15 * 60_000)) return html(res, 429, page({ unavailable: true, error: "Preveč poskusov. Počakajte nekaj minut in poskusite znova.", retry }));
  const password = form.get("password") || "";
  const confirm = form.get("confirm") || "";
  const state = await tokenState(token);
  if (!state.valid) return html(res, 400, page({ invalid: state.reason }));
  const valid = state.valid;
  if ([...password].length < 8) return html(res, 400, page({ token, error: "Geslo mora imeti vsaj 8 znakov." }));
  if (password.length > 200) return html(res, 400, page({ token, error: "Geslo je predolgo." }));
  if (!password.trim()) return html(res, 400, page({ token, error: "Geslo ne sme biti sestavljeno samo iz presledkov." }));
  if (password !== confirm) return html(res, 400, page({ token, error: "Gesli se ne ujemata." }));

  const passwordHash = await hashPassword(password);
  let sessionToken: string | null = null;
  const consumed = await locked(async () => {
    const store = await load();
    ensureActive(res);
    const item = store.tokens.find((t) => t.hash === hashToken(token));
    if (!item || item.usedAt || item.expiresAt <= Date.now()) return false;
    item.usedAt = Date.now();
    await writeJson(FILE, store);
    return true;
  });
  if (!consumed) {
    const latest = await tokenState(token);
    return html(res, 400, page({ invalid: latest.reason || "invalid" }));
  }

  try {
    sessionToken = await mutateAccounts((store) => {
      const user = store.users[valid.userId];
      if (!user) throw new Error("missing");
      user.passwordHash = passwordHash;
      user.updatedAt = new Date().toISOString();
      dropSessions(store, user.id);
      return addSession(store, user.id);
    });
  } catch (error) {
    await locked(async () => {
      const store = await load();
      const item = store.tokens.find((t) => t.hash === hashToken(token));
      const newer = store.tokens.some((t) => t.userId === valid.userId && t.hash !== hashToken(token) && !t.usedAt && t.expiresAt > Date.now());
      if (item && !newer) {
        item.usedAt = null;
        await writeJson(FILE, store);
      }
    }).catch(() => console.error("[profili] povezave za ponastavitev ni bilo mogoče obnoviti"));
    throw error;
  }
  if (closed(res)) return;
  res.writeHead(303, {
    Location: "/",
    "Set-Cookie": accountCookie(req, sessionToken),
    "Cache-Control": "no-store",
    "Referrer-Policy": "same-origin",
  });
  res.end();
}

const retryPaths = new WeakMap<ServerResponse, string>();

export async function resetLoginPath(req: IncomingMessage): Promise<string> {
  // Če seja strani poteče med izpolnjevanjem obrazca, ohrani povezavo.
  try {
    const form = new URLSearchParams(await readBody(req));
    const token = form.get("zeton") || "";
    if (/^[A-Za-z0-9_-]{40,60}$/.test(token)) return "/ponastavitev?zeton=" + encodeURIComponent(token);
  } catch {
    // Prikaži novo zahtevo za povezavo.
  }
  return "/ponastavitev?nova=1";
}

export function isResetPath(pathname: string): boolean {
  return pathname === "/ponastavitev" || pathname === "/api/account/forgot";
}

export async function handleReset(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const method = req.method || "GET";
  const api = url.pathname === "/api/account/forgot";
  const token = url.searchParams.get("zeton") || "";
  if (/^[A-Za-z0-9_-]{40,60}$/.test(token)) retryPaths.set(res, "/ponastavitev?zeton=" + encodeURIComponent(token));

  let finished = false;
  const fail = (timedOut: boolean) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    console.error(timedOut ? "[profili] ponastavitev gesla: časovna omejitev" : "[profili] ponastavitev gesla: napaka pri obdelavi zahteve");
    try {
      if (!res.destroyed && !res.writableEnded) {
        const status = timedOut ? 504 : 503;
        const error = "Ponastavitev gesla trenutno ni uspela. Poskusite znova čez nekaj trenutkov.";
        if (res.headersSent) res.end();
        else if (api) json(res, status, { error }, { "Retry-After": "5" });
        else html(res, status, page({ unavailable: true, error, retry: retryPaths.get(res) }), { "Retry-After": "5" });
      }
    } catch {
      res.destroy();
    }
    stopped.add(res);
  };
  const timer = setTimeout(() => fail(true), 20_000);
  const onClose = () => {
    clearTimeout(timer);
    if (!finished) {
      finished = true;
      stopped.add(res);
    }
  };
  res.once("close", onClose);
  try {
    if (api) {
      if (method !== "POST") json(res, 405, { error: "Metoda ni dovoljena." });
      else await requestReset(req, res);
    } else if (url.pathname === "/ponastavitev") {
      if (method === "GET" || method === "HEAD") await showReset(req, res, url);
      else if (method === "POST") await submitReset(req, res);
      else json(res, 405, { error: "Metoda ni dovoljena." });
    }
    if (!finished && !res.writableEnded && !res.destroyed) throw new Error("reset response missing");
  } catch (error) {
    if (!finished) {
      const code = (error as NodeJS.ErrnoException)?.code;
      console.error("[profili] ponastavitev gesla:", error instanceof Error ? error.name : "Error", code || "");
      fail(false);
    }
  } finally {
    clearTimeout(timer);
    res.off("close", onClose);
    if (!finished) finished = true;
  }
}
