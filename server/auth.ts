import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const AUTH_COOKIE = "smucisca_dostop";
export const SESSION_SECONDS = 365 * 24 * 60 * 60;

function sitePassword(): string {
  return (process.env.SITE_PASSWORD || "").trim();
}

export function passwordConfigured(): boolean {
  return sitePassword().length > 0;
}

function sign(payload: string): string {
  return createHmac("sha256", `kamere-smucisca:v1:${sitePassword()}`).update(payload).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHmac("sha256", "cmp").update(a).digest();
  const hb = createHmac("sha256", "cmp").update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export function checkPassword(candidate: string): boolean {
  if (!passwordConfigured()) return false;
  return safeEqual(candidate, sitePassword());
}

export function createSessionToken(now = Date.now()): string {
  const expires = Math.floor(now / 1000) + SESSION_SECONDS;
  const payload = `v1.${expires}`;
  return `${payload}.${sign(payload)}`;
}

export function verifySessionToken(token: string | undefined, now = Date.now()): boolean {
  if (!token || !passwordConfigured()) return false;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const expires = Number(parts[1]);
  if (!Number.isFinite(expires) || expires * 1000 < now) return false;
  return safeEqual(parts[2] || "", sign(`v1.${parts[1]}`));
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return undefined;
}

export function isAuthenticated(req: IncomingMessage): boolean {
  return verifySessionToken(readCookie(req, AUTH_COOKIE));
}

export function isSecureRequest(req: IncomingMessage): boolean {
  const proto = req.headers["x-forwarded-proto"];
  const value = Array.isArray(proto) ? proto[0] : proto;
  return (value || "").split(",")[0]?.trim() === "https";
}

export function sessionCookie(req: IncomingMessage, token: string): string {
  const secure = isSecureRequest(req) ? "; Secure" : "";
  return `${AUTH_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Lax${secure}`;
}

export function safeNextPath(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  if (value.startsWith("/prijava") || value.startsWith("/api/")) return "/";
  return value;
}

export function loginPage(options: { next: string; error?: string; status?: "unconfigured" }): string {
  const error = options.error
    ? `<p class="error" role="alert">${options.error}</p>`
    : "";
  const form =
    options.status === "unconfigured"
      ? `<p class="error" role="alert">Geslo še ni nastavljeno. Stran je zaklenjena.</p>`
      : `<form method="post" action="/prijava" autocomplete="on">
        <input type="hidden" name="next" value="${escapeAttr(options.next)}" />
        <label for="geslo">Geslo</label>
        <input id="geslo" name="geslo" type="password" autocomplete="current-password" placeholder="Vpiši geslo" required autofocus />
        ${error}
        <button type="submit">Vstopi</button>
      </form>`;

  return `<!DOCTYPE html>
<html lang="sl" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex, nofollow, noarchive" />
    <meta name="theme-color" content="#F4F2EF" />
    <meta name="apple-mobile-web-app-title" content="Smučišča" />
    <link rel="icon" href="/icon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <title>Vpiši geslo · Smučišča</title>
    <script>
      (function () {
        try {
          var stored = localStorage.getItem("smucisca:theme");
          var dark = stored === "dark" || (!stored && window.matchMedia("(prefers-color-scheme: dark)").matches);
          if (dark) {
            document.documentElement.dataset.theme = "dark";
            document.querySelector('meta[name="theme-color"]').setAttribute("content", "#1C1C1E");
          }
        } catch (e) {}
      })();
    </script>
    <style>
      :root {
        --canvas: #f4f2ef;
        --card: #fbfaf8;
        --ink: #1f1e1c;
        --muted: #5e5a55;
        --accent: #0071e3;
        --on-accent: #ffffff;
        --accent-glow: rgba(0, 113, 227, 0.28);
        --recess: #efece7;
        --danger: #9a3412;
        --shadow-light: -7px -7px 16px rgba(255, 255, 255, 0.92);
        --shadow-dark: 9px 11px 24px rgba(92, 82, 70, 0.13);
        --shadow-press: inset 4px 4px 10px rgba(92, 82, 70, 0.1), inset -4px -4px 10px rgba(255, 255, 255, 0.8);
        color-scheme: light;
      }
      html[data-theme="dark"] {
        --canvas: #1c1c1e;
        --card: #242426;
        --ink: #f5f2ee;
        --muted: #c4beb6;
        --accent: #4da3ff;
        --on-accent: #0b1b2b;
        --accent-glow: rgba(77, 163, 255, 0.28);
        --recess: #19191b;
        --danger: #ff8a80;
        --shadow-light: -6px -6px 14px rgba(255, 255, 255, 0.035);
        --shadow-dark: 10px 12px 26px rgba(0, 0, 0, 0.42);
        --shadow-press: inset 4px 4px 10px rgba(0, 0, 0, 0.35), inset -3px -3px 8px rgba(255, 255, 255, 0.04);
        color-scheme: dark;
      }
      * { box-sizing: border-box; }
      html, body { margin: 0; min-height: 100%; }
      body {
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: calc(24px + env(safe-area-inset-top, 0px)) 20px calc(24px + env(safe-area-inset-bottom, 0px));
        background: var(--canvas);
        color: var(--ink);
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      main {
        width: min(380px, 100%);
        padding: 32px 26px 28px;
        border-radius: 32px;
        background: var(--card);
        box-shadow: var(--shadow-light), var(--shadow-dark);
        text-align: center;
      }
      .mark { width: 64px; height: 64px; margin: 0 auto 18px; border-radius: 18px; display: block; }
      .kicker { margin: 0 0 6px; color: var(--accent); font-size: 0.8125rem; font-weight: 650; letter-spacing: 0.02em; }
      h1 { margin: 0 0 8px; font-size: 1.75rem; line-height: 1.15; letter-spacing: -0.02em; }
      .lead { margin: 0 0 24px; color: var(--muted); font-size: 0.9375rem; line-height: 1.45; }
      form { display: grid; gap: 10px; text-align: left; }
      label { font-size: 0.8125rem; font-weight: 600; color: var(--muted); padding-left: 4px; }
      input[type="password"] {
        width: 100%;
        min-height: 50px;
        padding: 0 16px;
        border: 0;
        border-radius: 16px;
        background: var(--recess);
        color: var(--ink);
        font: inherit;
        font-size: 1.0625rem;
        min-width: 0;
        box-shadow: var(--shadow-press);
      }
      input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
      button {
        margin-top: 6px;
        min-height: 50px;
        border: 0;
        border-radius: 999px;
        background: var(--accent);
        color: var(--on-accent);
        font: inherit;
        font-weight: 680;
        cursor: pointer;
        box-shadow: 0 10px 20px var(--accent-glow);
      }
      button:active { transform: scale(0.985); }
      .error { margin: 2px 0 0; padding-left: 4px; color: var(--danger); font-size: 0.875rem; line-height: 1.4; }
      .foot { margin: 22px 0 0; color: var(--muted); font-size: 0.75rem; line-height: 1.4; }
    </style>
  </head>
  <body>
    <main>
      <img class="mark" src="/icon.svg" alt="" width="64" height="64" />
      <p class="kicker">Smučišča · kamere v živo</p>
      <h1>Vpiši geslo</h1>
      <p class="lead">Ta stran je zasebna. Vpiši geslo za dostop do kamer.</p>
      ${form}
      <p class="foot">Po vpisu si te naprava zapomni za eno leto.</p>
    </main>
  </body>
</html>`;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
