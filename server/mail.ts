import { emailKind, trackEmail } from "./stats.ts";
/** Pošiljanje e-pošte prek Resend. Ključ je samo v spremenljivki okolja. */

export function emailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && fromAddress());
}

function fromAddress(): string {
  return (process.env.EMAIL_FROM || process.env.ALERTS_FROM_EMAIL || "").trim();
}

export function appUrl(): string {
  const env = (process.env.APP_URL || process.env.PUBLIC_SITE_URL || "").trim();
  if (env) return env.replace(/\/+$/, "");
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return "https://" + process.env.RAILWAY_PUBLIC_DOMAIN;
  return "https://skikamera.si";
}

export type SendResult = { ok: true } | { ok: false; status: number; reason: string };

export async function sendEmail(to: string, subject: string, html: string, text: string, unsubscribeUrl?: string): Promise<SendResult> {
  if (!emailConfigured()) return { ok: false, status: 0, reason: "ni nastavljeno" };
  const result = await deliverEmail(to, subject, html, text, unsubscribeUrl);
  try {
    trackEmail(emailKind(subject), result.ok);
  } catch {
    console.error("[statistika] pošiljanja e-pošte ni bilo mogoče zabeležiti");
  }
  return result;
}

async function deliverEmail(to: string, subject: string, html: string, text: string, unsubscribeUrl?: string): Promise<SendResult> {
  const headers: Record<string, string> = {};
  if (unsubscribeUrl) {
    headers["List-Unsubscribe"] = "<" + unsubscribeUrl + ">";
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: fromAddress(), to: [to], subject, html, text, ...(unsubscribeUrl ? { headers } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return { ok: true };
    let reason = "HTTP " + response.status;
    try {
      const body = (await response.json()) as { message?: string; name?: string };
      if (body?.message) reason += " " + String(body.message).slice(0, 180);
    } catch {
      // odgovor ni JSON
    }
    return { ok: false, status: response.status, reason };
  } catch (error) {
    return { ok: false, status: 0, reason: error instanceof Error ? error.message.slice(0, 180) : "napaka" };
  }
}

const esc = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function mailShell(title: string, body: string, footer: string): string {
  return '<!doctype html><html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + "</title></head>" +
    '<body style="margin:0;padding:0;background:#f4f2ef;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f2ef;"><tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fbfaf8;border-radius:28px;overflow:hidden;">' +
    '<tr><td style="padding:26px 24px 8px;"><div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0055b3;">Kamere smučišč</div>' +
    '<h1 style="margin:6px 0 0;font-size:26px;line-height:1.2;color:#1f1e1c;">' + esc(title) + "</h1></td></tr>" +
    '<tr><td style="padding:8px 24px 20px;font-size:16px;line-height:1.55;color:#1f1e1c;">' + body + "</td></tr>" +
    '<tr><td style="padding:16px 24px;background:#efece7;font-size:12px;line-height:1.5;color:#5e5a55;">' + footer + "</td></tr>" +
    "</table></td></tr></table></body></html>";
}

export function button(href: string, label: string): string {
  return '<p style="margin:18px 0;"><a href="' + esc(href) + '" style="display:inline-block;background:#0071e3;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:13px 26px;border-radius:999px;">' + esc(label) + "</a></p>";
}

export { esc };
