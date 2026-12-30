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
  const form =
    options.status === "unconfigured"
      ? `<p class="error" role="alert">Geslo še ni nastavljeno. Stran je zaklenjena.</p>`
      : `<form method="post" action="/prijava" autocomplete="on">
        <input type="hidden" name="next" value="${escapeAttr(options.next)}" />
        <label for="geslo">Geslo</label>
        <div class="password-field">
          <input id="geslo" name="geslo" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder="Vpiši geslo" required />
          <button id="geslo-oko" class="password-eye" type="button" aria-label="Pokaži geslo" title="Pokaži geslo" aria-pressed="false" aria-controls="geslo">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <path d="M2.75 12S6 5.75 12 5.75 21.25 12 21.25 12 18 18.25 12 18.25 2.75 12 2.75 12Z" />
              <circle cx="12" cy="12" r="2.75" />
              <path id="geslo-oko-crta" d="m4.5 4.5 15 15" style="display:none" />
            </svg>
          </button>
        </div>
        <p id="geslo-napaka" class="error" role="alert" aria-live="assertive">${options.error || ''}</p>
        <button id="vstopi" type="submit">Vstopi</button>
        <a id="geslo-naprej" class="continue" hidden>Odpri spletno stran</a>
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
      .password-field { position: relative; }
      input#geslo { display: block; padding-right: 58px; }
      .password-eye {
        position: absolute;
        top: 50%;
        right: 3px;
        transform: translateY(-50%);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        min-height: 44px;
        height: 44px;
        margin: 0;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        color: var(--muted);
        box-shadow: none;
        touch-action: manipulation;
        -webkit-tap-highlight-color: transparent;
        -webkit-user-select: none;
        user-select: none;
      }
      .password-eye svg { pointer-events: none; }
      .password-eye:hover, .password-eye[aria-pressed="true"] { color: var(--accent); }
      .password-eye:active { transform: translateY(-50%) scale(0.94); background: color-mix(in srgb, var(--accent) 12%, transparent); }
      .password-eye:focus-visible { outline-offset: -3px; }
      input#geslo::-ms-reveal, input#geslo::-ms-clear { display: none; }
      input#geslo:-webkit-autofill { -webkit-text-fill-color: var(--ink); caret-color: var(--ink); }
      #vstopi:disabled { opacity: 0.65; cursor: progress; }
      .continue { color: var(--accent); text-align: center; padding: 8px; font-weight: 600; }
      .error { margin: 2px 0 0; padding-left: 4px; color: var(--danger); font-size: 0.875rem; line-height: 1.4; font-weight: 600; }
      .error:empty { display: none; }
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
    <script>
      (function () {
        var form = document.querySelector("form");
        if (!form || !window.fetch || !window.URLSearchParams) return;
        var input = document.getElementById("geslo");
        var eye = document.getElementById("geslo-oko");
        var slash = document.getElementById("geslo-oko-crta");
        var error = document.getElementById("geslo-napaka");
        var submit = document.getElementById("vstopi");
        var link = document.getElementById("geslo-naprej");
        var busy = false;
        var done = false;
        var watchdog = null;

        function target(value) {
          var next = typeof value === "string" ? value : "/";
          if (next.charAt(0) !== "/" || next.charAt(1) === "/" || next.indexOf(String.fromCharCode(92)) !== -1) next = "/";
          try {
            var url = new URL(next, window.location.origin);
            if (url.origin !== window.location.origin) return "/";
            if (!url.hash && window.location.hash) url.hash = window.location.hash;
            return url.pathname + url.search + url.hash;
          } catch (e) {
            return "/";
          }
        }

        function showError(message, invalid) {
          error.textContent = message;
          if (invalid) {
            input.setAttribute("aria-invalid", "true");
            input.setAttribute("aria-describedby", "geslo-napaka");
          } else {
            input.removeAttribute("aria-invalid");
            input.removeAttribute("aria-describedby");
          }
        }

        function reset() {
          busy = false;
          submit.disabled = false;
          submit.textContent = "Vstopi";
          form.removeAttribute("aria-busy");
        }

        function go(next) {
          var destination = target(next);
          done = true;
          input.blur();
          link.href = destination;
          clearTimeout(watchdog);
          watchdog = setTimeout(function () {
            link.hidden = false;
            reset();
          }, 5000);
          // A destination with a fragment on the same document would only scroll.
          // Always load a fresh document after unlocking.
          var current = window.location;
          var nextUrl = new URL(destination, current.origin);
          if (nextUrl.hash && nextUrl.pathname === current.pathname && nextUrl.search === current.search) {
            window.history.replaceState(null, "", destination);
            window.location.reload();
          } else {
            window.location.replace(destination);
          }
        }

        if (error.textContent) {
          input.setAttribute("aria-invalid", "true");
          input.setAttribute("aria-describedby", "geslo-napaka");
        }

        eye.addEventListener("click", function () {
          var shown = input.type === "password";
          input.type = shown ? "text" : "password";
          var label = shown ? "Skrij geslo" : "Pokaži geslo";
          eye.setAttribute("aria-label", label);
          eye.setAttribute("title", label);
          eye.setAttribute("aria-pressed", shown ? "true" : "false");
          slash.style.display = shown ? "" : "none";
        });

        input.addEventListener("input", function () {
          if (!busy && input.getAttribute("aria-invalid") === "true") showError("", false);
        });

        form.addEventListener("submit", function (event) {
          event.preventDefault();
          if (busy) return;
          if (done) {
            busy = true;
            submit.disabled = true;
            go(link.getAttribute("href") || "/");
            return;
          }
          busy = true;
          submit.disabled = true;
          submit.textContent = "Vstopam …";
          form.setAttribute("aria-busy", "true");
          showError("", false);

          var body = new URLSearchParams();
          body.set("geslo", input.value);
          body.set("next", form.elements.namedItem("next").value || "/");
          var controller = window.AbortController ? new AbortController() : null;
          var timeout = setTimeout(function () { if (controller) controller.abort(); }, 15000);

          fetch("/prijava", {
            method: "POST",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "error",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
              "Accept": "application/json"
            },
            body: body.toString(),
            signal: controller ? controller.signal : undefined
          }).then(function (response) {
            return response.json().then(function (data) {
              clearTimeout(timeout);
              if (response.ok && data.ok) {
                input.type = "password";
                go(data.next || "/");
                return;
              }
              reset();
              showError(data.error || "Prijava ni uspela. Poskusi znova.", response.status === 401);
              if (response.status === 401) {
                input.focus();
                input.select();
              }
            });
          }).catch(function () {
            clearTimeout(timeout);
            reset();
            showError("Povezava s strežnikom ni uspela. Preveri internetno povezavo in poskusi znova.", false);
          });
        });

        window.addEventListener("pageshow", function (event) {
          if (!event.persisted) return;
          clearTimeout(watchdog);
          reset();
          fetch("/prijava", {
            method: "HEAD",
            credentials: "same-origin",
            cache: "no-store",
            redirect: "manual"
          }).then(function (response) {
            if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
              go(form.elements.namedItem("next").value || "/");
            } else {
              done = false;
              reset();
            }
          }).catch(function () {});
        });
      })();
    <\/script>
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
