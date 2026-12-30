import { ALLOWED_IMAGE_HOSTS, ARSO_JSON_BASE, jpegSources, type JpegSource } from "./sources";

const MAX_BYTES = 2_500_000;
const MAX_DIRECT_BYTES = 8_000_000;
const DIRECT_TTL_MS = 4 * 60_000;
const DIRECT_STATUS_TTL_MS = 10 * 60_000;
const DIRECT_MAX_AGE_MS = 4 * 24 * 3600_000;
const directStatus = new Map<string, { available: boolean; capturedAt: string | null; storedAt: number }>();
const inflight = new Map<string, Promise<CachedImage | null>>();
const FETCH_TIMEOUT_MS = 12_000;
const META_TTL_MS = 60_000;
const IMAGE_TTL_MS = 40_000;

type ArsoFrame = {
  path?: string;
  valid?: string;
};

type ResolvedImage = {
  url: string;
  capturedAt: string | null;
};

type CachedImage = {
  bytes: Buffer;
  capturedAt: string | null;
  storedAt: number;
  type?: string;
};

type CachedMeta = {
  resolved: ResolvedImage | null;
  storedAt: number;
};

const metaCache = new Map<string, CachedMeta>();
const imageCache = new Map<string, CachedImage>();

function isJpeg(bytes: Buffer): boolean {
  return bytes.length > 100 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isArsoPlaceholder(bytes: Buffer): boolean {
  // ARSO serves a small grayscale "SLIKA NI NA RAZPOLAGO" JPEG when a camera is offline.
  return bytes.length > 0 && bytes.length < 12_000;
}

async function fetchWithTimeout(url: string, accept: string): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        Accept: accept,
        "User-Agent": "Smucisca/1.0 (javni pregled smucarskih kamer)",
      },
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

function assertAllowedUrl(url: string): URL {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") {
    throw new Error("unsupported protocol");
  }
  if (!ALLOWED_IMAGE_HOSTS.has(parsed.hostname)) {
    throw new Error("host not allowed");
  }
  return parsed;
}

async function resolveArso(source: Extract<JpegSource, { kind: "arso" }>): Promise<ResolvedImage | null> {
  const jsonUrl = `${ARSO_JSON_BASE}/webcam_${source.stationId}_${source.direction}_data.json`;
  try {
    const response = await fetchWithTimeout(jsonUrl, "application/json");
    if (response.ok) {
      const frames = (await response.json()) as ArsoFrame[];
      const latest = Array.isArray(frames) ? frames.at(-1) : undefined;
      if (latest?.path && latest.path.startsWith("/uploads/probase/www/observ/webcam/")) {
        return {
          url: `https://meteo.arso.gov.si${latest.path}`,
          capturedAt: latest.valid ?? null,
        };
      }
      if (Array.isArray(frames) && frames.length === 0) {
        return null;
      }
    }
  } catch {
    // Fall through to the stable current-image URL.
  }

  return { url: source.stableUrl, capturedAt: null };
}

async function resolveSource(id: string): Promise<ResolvedImage | null> {
  const cached = metaCache.get(id);
  if (cached && Date.now() - cached.storedAt < META_TTL_MS) {
    return cached.resolved;
  }

  const source = jpegSources[id];
  if (!source) return null;

  const resolved =
    source.kind === "arso"
      ? await resolveArso(source)
      : { url: `${source.url}?t=${Date.now()}`, capturedAt: new Date().toISOString() };

  metaCache.set(id, { resolved, storedAt: Date.now() });
  return resolved;
}

async function downloadJpeg(url: string, direct = false): Promise<{ bytes: Buffer; lastModified: string | null; type: string }> {
  const limit = direct ? MAX_DIRECT_BYTES : MAX_BYTES;
  assertAllowedUrl(url.split("?")[0] ?? url);
  const response = await fetchWithTimeout(url, "image/jpeg");
  if (!response.ok) {
    throw new Error(`upstream ${response.status}`);
  }
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader && Number(lengthHeader) > limit) {
    throw new Error("image too large");
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const png = direct && buffer.length > 100 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e;
  if (buffer.length === 0 || buffer.length > limit || !(isJpeg(buffer) || png)) {
    throw new Error("invalid image");
  }
  return { bytes: buffer, lastModified: response.headers.get("last-modified"), type: png ? "image/png" : "image/jpeg" };
}

function directTime(header: string | null): string | null {
  const parsed = header ? Date.parse(header) : NaN;
  return Number.isNaN(parsed) ? null : new Date(Math.min(parsed, Date.now())).toISOString();
}

const tooOld = (iso: string | null) => Boolean(iso && Date.now() - Date.parse(iso) > DIRECT_MAX_AGE_MS);

async function getDirectImage(id: string, url: string): Promise<CachedImage | null> {
  const cached = imageCache.get(id);
  if (cached && Date.now() - cached.storedAt < DIRECT_TTL_MS) return cached;
  const running = inflight.get(id);
  if (running) return running;
  const job = (async () => {
    try {
      const downloaded = await downloadJpeg(url, true).catch(async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return downloadJpeg(url, true);
      });
      const capturedAt = directTime(downloaded.lastModified);
      const available = !tooOld(capturedAt);
      directStatus.set(id, { available, capturedAt, storedAt: Date.now() });
      if (!available) return null;
      const entry = { bytes: downloaded.bytes, capturedAt, storedAt: Date.now(), type: downloaded.type };
      imageCache.set(id, entry);
      return entry;
    } catch {
      if (cached && Date.now() - cached.storedAt < 3600_000) return cached;
      directStatus.set(id, { available: false, capturedAt: null, storedAt: Date.now() - DIRECT_STATUS_TTL_MS + 60_000 });
      return null;
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, job);
  return job;
}

/** Stanje zunanjih kamer preverjamo v ozadju z lahkimi zahtevami, da seznam kamer ne čaka. */
let refreshing = false;
async function refreshDirectStatus() {
  if (refreshing) return;
  refreshing = true;
  const queue = Object.entries(jpegSources).filter(([id, source]) => {
    const known = directStatus.get(id);
    return source.kind === "direct" && (!known || Date.now() - known.storedAt > DIRECT_STATUS_TTL_MS);
  });
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const [id, source] = item;
      if (source.kind !== "direct") continue;
      try {
        const response = await fetch(source.url, {
          headers: { Range: "bytes=0-0", "User-Agent": "Smucisca/1.0 (javni pregled smucarskih kamer)" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        await response.body?.cancel();
        const capturedAt = directTime(response.headers.get("last-modified"));
        const available = response.ok && !tooOld(capturedAt);
        directStatus.set(id, { available, capturedAt, storedAt: available ? Date.now() : Date.now() - DIRECT_STATUS_TTL_MS + 120_000 });
      } catch {
        // Ob omrežni napaki obdržimo prejšnje stanje.
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  refreshing = false;
}

export async function getCameraImage(id: string): Promise<CachedImage | null> {
  const direct = jpegSources[id];
  if (direct?.kind === "direct") return getDirectImage(id, direct.url);
  const cached = imageCache.get(id);
  if (cached && Date.now() - cached.storedAt < IMAGE_TTL_MS) {
    return cached;
  }

  const source = jpegSources[id];
  if (!source) return null;

  const resolved = await resolveSource(id);
  if (!resolved) return null;

  try {
    const downloaded = await downloadJpeg(resolved.url);
    if (source.kind === "arso" && isArsoPlaceholder(downloaded.bytes)) {
      return null;
    }
    if (source.kind === "vogel" && downloaded.bytes.length < 1000) {
      return null;
    }

    let capturedAt = resolved.capturedAt;
    if (!capturedAt && downloaded.lastModified) {
      const parsed = Date.parse(downloaded.lastModified);
      if (!Number.isNaN(parsed)) capturedAt = new Date(parsed).toISOString();
    }

    const entry = { bytes: downloaded.bytes, capturedAt, storedAt: Date.now() };
    imageCache.set(id, entry);
    return entry;
  } catch {
    return null;
  }
}

export async function getCameraStatus(id: string): Promise<{ available: boolean; capturedAt: string | null }> {
  const source = jpegSources[id];
  if (!source) return { available: false, capturedAt: null };
  if (source.kind === "direct") {
    void refreshDirectStatus();
    const known = directStatus.get(id);
    return { available: known?.available ?? true, capturedAt: known?.capturedAt ?? null };
  }

  if (source.kind === "arso") {
    const resolved = await resolveSource(id);
    if (!resolved) return { available: false, capturedAt: null };
    const cached = imageCache.get(id);
    if (cached && Date.now() - cached.storedAt < IMAGE_TTL_MS) {
      return { available: true, capturedAt: cached.capturedAt };
    }
    return { available: true, capturedAt: resolved.capturedAt };
  }

  const image = await getCameraImage(id);
  if (!image) return { available: false, capturedAt: null };
  return { available: true, capturedAt: image.capturedAt };
}

export function isJpegCamera(id: string): boolean {
  return Boolean(jpegSources[id]);
}
