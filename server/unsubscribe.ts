import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appUrl, esc } from "./mail.ts";
import { createLock, dataFile, readJson, writeJson } from "./storage.ts";

type Store = { version: 1; byEmail: Record<string, string> };
const FILE = dataFile("odjave.json");
const locked = createLock();

async function load(): Promise<Store> {
  const parsed = await readJson<Store>(FILE);
  if (parsed && parsed.byEmail && typeof parsed.byEmail === "object") return parsed;
  return { version: 1, byEmail: {} };
}

export async function unsubscribeUrl(email: string): Promise<string> {
  const key = email.trim().toLowerCase();
  const token = await locked(async () => {
    const store = await load();
    if (!store.byEmail[key]) {
      store.byEmail[key] = randomBytes(24).toString("base64url");
      await writeJson(FILE, store);
    }
    return store.byEmail[key]!;
  });
  return appUrl() + "/odjava?zeton=" + encodeURIComponent(token);
}

export async function emailForToken(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,60}$/.test(token)) return null;
  const store = await load();
  for (const [email, value] of Object.entries(store.byEmail)) if (value === token) return email;
  return null;
}

function page(title: string, body: string): string {
  return '<!doctype html><html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + " · Kamere smučišč</title>" +
    "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f5f5f7;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}main{width:min(440px,calc(100% - 32px));background:#fff;border-radius:24px;padding:28px 24px;box-shadow:0 12px 40px rgba(0,0,0,.08)}h1{font-size:28px;margin:0 0 12px}p{line-height:1.5}.btn{display:inline-block;margin-top:12px;background:#0071e3;color:#fff;border:0;border-radius:999px;padding:12px 22px;font-size:16px;font-weight:700;text-decoration:none;cursor:pointer}@media (prefers-color-scheme:dark){body{background:#000;color:#f5f5f7}main{background:#1c1c1e}}</style></head>" +
    '<body><main><div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0071e3;">Kamere smučišč</div><h1>' + esc(title) + "</h1>" + body + "</main></body></html>";
}

function sendHtml(res: ServerResponse, status: number, body: string) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4096) {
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

export async function handleUnsubscribe(req: IncomingMessage, res: ServerResponse, url: URL, apply: (email: string) => Promise<number>): Promise<void> {
  const method = req.method || "GET";
  let token = url.searchParams.get("zeton") || "";
  if (method === "POST") {
    const raw = await readBody(req).catch(() => "");
    const form = new URLSearchParams(raw);
    token = form.get("zeton") || token;
  }
  const email = await emailForToken(token);
  if (!email) {
    sendHtml(res, 400, page("Odjava ni uspela", '<p>Ta povezava za odjavo ni veljavna.</p><p><a class="btn" href="/">Na začetek</a></p>'));
    return;
  }
  if (method === "GET" || method === "HEAD") {
    sendHtml(res, 200, page("Odjava od obvestil", '<p>Ali želite prenehati prejemati obvestila po e-pošti na naslov <strong>' + esc(email) + "</strong>?</p>" +
      '<form method="post" action="/odjava"><input type="hidden" name="zeton" value="' + esc(token) + '"><button class="btn" type="submit">Odjavi me</button></form>'));
    return;
  }
  if (method !== "POST") {
    sendHtml(res, 405, page("Odjava", "<p>Metoda ni dovoljena.</p>"));
    return;
  }
  const count = await apply(email);
  sendHtml(res, 200, page("Odjavljeni ste", "<p>Na naslov <strong>" + esc(email) + "</strong> ne bomo več pošiljali obvestil po e-pošti." + (count ? "" : " Naročnin za ta naslov ni bilo več.") + '</p><p><a class="btn" href="/">Na začetek</a></p>'));
}
