import { REGION_FILTERS, resortById, resorts } from "./catalog";
import { isLiveVideo, type Camera, type FilterId, type Resort } from "./types";

export type HomeCountry = "SI" | "AT" | "IT";
export type HomeKind = "all" | "video" | "panorama" | "photo";
export type HomeFilters = {
  country: HomeCountry | null;
  region: string | null;
  resort: string | null;
  kind: HomeKind;
};

export const HOME_FILTERS_KEY = "smucisca:kamere:filtri";
export const EMPTY_HOME_FILTERS: HomeFilters = { country: null, region: null, resort: null, kind: "all" };
export const HOME_COUNTRIES: { id: HomeCountry; label: string }[] = [
  { id: "SI", label: "Slovenija" },
  { id: "AT", label: "Avstrija" },
  { id: "IT", label: "Italija" },
];
export const HOME_KINDS: { id: HomeKind; label: string }[] = [
  { id: "all", label: "Vse kamere" },
  { id: "video", label: "Live Video" },
  { id: "panorama", label: "Panorama" },
  { id: "photo", label: "Live Slika" },
];

export function homeCountry(resort: Resort): HomeCountry {
  return resort.country ?? "SI";
}

export function homeRegion(resort: Resort): string {
  if (homeCountry(resort) === "SI" || resort.region === "dolomiti") return resort.region;
  return "obmocje:" + resort.regionLabel;
}

export function homeRegions(country: HomeCountry | null): { id: string; label: string }[] {
  if (!country) return [];
  if (country === "SI") return REGION_FILTERS.filter((r) => r.id === "gorenjska" || r.id === "pohorje" || r.id === "primorska");
  const found = new Map<string, string>();
  for (const resort of resorts) {
    if (homeCountry(resort) !== country) continue;
    const id = homeRegion(resort);
    found.set(id, id === "dolomiti" ? "Dolomiti" : resort.regionLabel);
  }
  return [...found].map(([id, label]) => ({ id, label })).sort((a, b) =>
    a.id === "dolomiti" ? -1 : b.id === "dolomiti" ? 1 : a.label.localeCompare(b.label, "sl"));
}

export function matchesHomeResort(resort: Resort | undefined, f: HomeFilters): boolean {
  if (!resort) return false;
  if (f.country && homeCountry(resort) !== f.country) return false;
  if (f.region && homeRegion(resort) !== f.region) return false;
  if (f.resort && resort.id !== f.resort) return false;
  return true;
}

export function matchesHomeCamera(camera: Camera, f: HomeFilters): boolean {
  if (!matchesHomeResort(resortById[camera.resortId], f)) return false;
  if (f.kind === "video") return isLiveVideo(camera);
  if (f.kind === "photo") return camera.kind === "jpeg";
  if (f.kind === "panorama") return camera.kind === "panorama";
  return true;
}

export function homeResorts(f: HomeFilters): Resort[] {
  return resorts
    .filter((r) => matchesHomeResort(r, { ...f, resort: null }))
    .sort((a, b) => a.name.localeCompare(b.name, "sl"));
}

export function selectCountry(f: HomeFilters, country: HomeCountry | null): HomeFilters {
  if (f.country === country) return f;
  const next: HomeFilters = { ...f, country, region: null, resort: null };
  return next;
}

export function selectRegion(f: HomeFilters, region: string | null): HomeFilters {
  const next = { ...f, region };
  if (next.resort && !matchesHomeResort(resortById[next.resort], { ...next, resort: null })) next.resort = null;
  return next;
}

export function applyHeaderFilter(f: HomeFilters, id: FilterId): HomeFilters {
  if (id === "all") return { ...EMPTY_HOME_FILTERS };
  if (id === "video" || id === "panorama" || id === "photo") return { ...f, kind: id };
  if (id === "avstrija") return { ...f, country: "AT", region: null, resort: null };
  if (id === "italija") return { ...f, country: "IT", region: null, resort: null };
  if (id === "dolomiti") return { ...f, country: "IT", region: "dolomiti", resort: null };
  return { ...f, country: "SI", region: id, resort: null };
}

export function headerFilters(f: HomeFilters): FilterId[] {
  const ids: FilterId[] = [];
  if (!f.country && !f.region && !f.resort && f.kind === "all") ids.push("all");
  if (f.kind !== "all") ids.push(f.kind);
  if (f.country === "AT") ids.push("avstrija");
  if (f.country === "IT" && f.region !== "dolomiti") ids.push("italija");
  if (f.region === "dolomiti" || f.region === "gorenjska" || f.region === "pohorje" || f.region === "primorska") ids.push(f.region);
  return ids;
}

export function sanitizeHomeFilters(value: unknown): HomeFilters {
  if (!value || typeof value !== "object") return { ...EMPTY_HOME_FILTERS };
  const v = value as Record<string, unknown>;
  const country = HOME_COUNTRIES.some((c) => c.id === v.country) ? v.country as HomeCountry : null;
  const region = typeof v.region === "string" && homeRegions(country).some((r) => r.id === v.region) ? v.region : null;
  const f: HomeFilters = {
    country,
    region,
    resort: null,
    kind: HOME_KINDS.some((k) => k.id === v.kind) ? v.kind as HomeKind : "all",
  };
  if (typeof v.resort === "string" && Object.prototype.hasOwnProperty.call(resortById, v.resort) && matchesHomeResort(resortById[v.resort], f)) f.resort = v.resort;
  return f;
}

export function readHomeFilters(): HomeFilters {
  try {
    const raw = window.localStorage.getItem(HOME_FILTERS_KEY);
    return raw ? sanitizeHomeFilters(JSON.parse(raw)) : { ...EMPTY_HOME_FILTERS };
  } catch {
    return { ...EMPTY_HOME_FILTERS };
  }
}
