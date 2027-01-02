import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { isIP } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { allowRequest } from "../lib/rate-limit.ts";

/**
 * Približna lokacija iz naslova IP. Brezplačna lokalna zbirka GeoLite2 (MaxMind),
 * izrezana iz paketa geoip-lite za Alpe in bližnjo okolico. Naslova IP ne shranjujemo.
 */
type Town = { name: string; lat: number; lng: number };
type Db = { towns: Town[]; v4: Buffer; v6: Buffer };

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "server", "geo", "priblizna-lokacija.bin.gz");
let db: Db | null | undefined;

function load(): Db | null {
  if (db !== undefined) return db;
  try {
    const raw = gunzipSync(readFileSync(FILE));
    const size = raw.readUInt32BE(0);
    const head = JSON.parse(raw.subarray(4, 4 + size).toString("utf8")) as { towns: Town[]; v4: number };
    const start = 4 + size;
    db = { towns: head.towns, v4: raw.subarray(start, start + head.v4), v6: raw.subarray(start + head.v4) };
  } catch (error) {
    console.error("[lokacija] zbirke ni mogoče prebrati:", error instanceof Error ? error.message : error);
    db = null;
  }
  return db;
}

function ipv6(ip: string): Buffer | null {
  let value = ip.split("%")[0]!;
  const tail = value.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const p = tail[1]!.split(".").map(Number);
    value = value.slice(0, -tail[1]!.length) + ((p[0]! << 8) | p[1]!).toString(16) + ":" + ((p[2]! << 8) | p[3]!).toString(16);
  }
  const halves = value.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length > 1 && halves[1] ? halves[1].split(":") : [];
  const parts = halves.length > 1 ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  if (parts.length !== 8) return null;
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    const n = parseInt(parts[i] || "0", 16);
    if (!Number.isFinite(n)) return null;
    out.writeUInt16BE(n, i * 2);
  }
  return out;
}

export function lookupApproximate(ip: string): { town: Town; coarse: boolean } | null {
  let value = ip.trim();
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(value)) value = value.slice(7);
  const version = isIP(value);
  if (!version) return null;
  const data = load();
  if (!data) return null;
  const addr = version === 4 ? Buffer.from(value.split(".").map(Number)) : ipv6(value);
  if (!addr) return null;
  const table = version === 4 ? data.v4 : data.v6;
  const n = addr.length;
  const size = n * 2 + 1;
  let lo = 0;
  let hi = Math.floor(table.length / size) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const off = mid * size;
    if (addr.compare(table.subarray(off, off + n)) < 0) hi = mid - 1;
    else if (addr.compare(table.subarray(off + n, off + 2 * n)) > 0) lo = mid + 1;
    else {
      const code = table[off + 2 * n]!;
      const town = data.towns[code & 127];
      return town ? { town, coarse: (code & 128) !== 0 } : null;
    }
  }
  return null;
}

function first(req: IncomingMessage, name: string): string[] {
  const v = req.headers[name];
  return (Array.isArray(v) ? v.join(",") : v || "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function handleLocation(req: IncomingMessage, res: ServerResponse): void {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" });
    res.end(JSON.stringify(body));
  };
  if (req.method !== "GET" && req.method !== "HEAD") return reply(405, { error: "Metoda ni dovoljena." });
  const candidates = [...first(req, "x-real-ip"), ...first(req, "x-forwarded-for"), req.socket.remoteAddress || ""];
  if (!allowRequest("location:" + (candidates[0] || "local"), 60, 60_000)) return reply(429, { error: "Preveč zahtev." });
  try {
    let place: Town | null = null;
    let coarse = false;
    for (const ip of candidates) {
      const found = lookupApproximate(ip);
      if (found) { place = found.town; coarse = found.coarse; break; }
    }
    if (!place) {
      place = { name: "Ljubljana", lat: 46.0569, lng: 14.5058 };
      return reply(200, { place, estimated: false });
    }
    reply(200, { place, estimated: !coarse });
  } catch {
    reply(200, { place: { name: "Ljubljana", lat: 46.0569, lng: 14.5058 }, estimated: false });
  }
}
