import { cameraById } from "../lib/catalog.ts";

/** Poišče trenutni panoramski posnetek kamere. feratel naslove posnetkov menja ob vsaki osvežitvi. */
const TTL_MS = 10 * 60_000;
const cache = new Map<string, { url: string | null; at: number }>();

export async function resolveClip(id: string): Promise<string | null> {
  const camera = cameraById[id];
  if (!camera) return null;
  if (camera.clipUrl) return camera.clipUrl;
  const cam = camera.feratelId;
  if (!cam) return null;
  const known = cache.get(id);
  if (known && Date.now() - known.at < (known.url ? TTL_MS : 60_000)) return known.url;
  let url: string | null = null;
  try {
    const response = await fetch(`https://webtv.feratel.com/webtv/?cam=${cam}&design=v5&c0=0&c1=0&lg=en`, {
      headers: { "User-Agent": "Smucisca/1.0 (javni pregled smucarskih kamer)" },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const html = await response.text();
      const match = html.match(/property="og:video" content="([^"]+)"/) ?? html.match(/<source src="([^"]+\.mp4[^"]*)"/);
      if (match) {
        const parsed = new URL(match[1]!.replaceAll("&amp;", "&"));
        // Samo posnetek prav te kamere z gostitelja feratel.
        if (parsed.protocol === "https:" && /\.feratel\.(co\.at|com)$/.test(parsed.hostname) && new RegExp("/0*" + cam + "_").test(parsed.pathname)) {
          url = parsed.toString();
        }
      }
    }
  } catch {
    // Pregledovalnik ob napaki pokaže zadnjo sliko.
  }
  cache.set(id, { url, at: Date.now() });
  return url;
}
