import { resorts, resortById } from "./catalog.ts";
import type { HeaderBannerConfig } from "./banner.ts";
import type { Resort } from "./types.ts";

export type PartnerCategory = "skischool" | "rental" | "accommodation" | "dining";

export type PartnerSlot = {
  id: string;
  category: PartnerCategory;
  categoryLabel: string;
  title: string;
  description: string;
  badge: string;
  ctaLabel: string;
  /** True za vzorčno / prosto partnersko mesto brez dejanskega podjetja */
  isExample: boolean;
  /** Izpolnite ob priključitvi pravega partnerja */
  partnerName?: string;
  href?: string;
  highlight?: string;
};

export type SocialPartnerConfig = {
  connected: boolean;
  instagramHandle?: string;
  instagramUrl?: string;
  facebookUrl?: string;
  note: string;
};

export type ResortProfile = {
  slug: string;
  resort: Resort;
  banner: HeaderBannerConfig;
  partners: PartnerSlot[];
  social: SocialPartnerConfig;
};

export type WeatherCurrent = {
  temperature: number;
  apparentTemperature: number;
  weatherCode: number;
  windSpeed: number;
  snowfall: number;
};

export type WeatherDay = {
  date: string;
  weatherCode: number;
  tempMax: number;
  tempMin: number;
  snowfallSum: number;
};

export type ResortWeather = {
  slug: string;
  resortName: string;
  elevation: number | null;
  fetchedAt: string;
  current: WeatherCurrent;
  daily: WeatherDay[];
};

export type ResortOverride = {
  banner?: Partial<HeaderBannerConfig>;
  partners?: Partial<Record<PartnerCategory, Partial<PartnerSlot>>>;
  social?: Partial<SocialPartnerConfig>;
};

/**
 * Tu lahko za posamezno smučišče v nekaj sekundah vpišete pravega sponzorja,
 * lokalno smučarsko šolo, izposojo opreme, nastanitev ali povezavo na uradni Meta profil.
 * Primer ključa: "krvavec", "vogel", "rogla", "kranjska-gora", "kanin" ...
 */
export const RESORT_OVERRIDES: Record<string, ResortOverride> = {};

function defaultBanner(resort: Resort): HeaderBannerConfig {
  return {
    enabled: true,
    mode: "rich",
    badge: "Oglas · Primer",
    headline: `Oglašuj na strani ${resort.name}`,
    subcopy: `Ciljna pasica za smučarje, ki prav zdaj preverjajo kamere in vreme na smučišču ${resort.name}.`,
    ctaLabel: "Rezerviraj pasico",
    href: "#oglas",
    desktopImageUrl: "",
    mobileImageUrl: "",
    alt: `Oglasna pasica na strani smučišča ${resort.name}`,
    specs: {
      desktopSize: "1120 × 120 px (2240 × 240 px @2x)",
      mobileSize: "640 × 160 px (1280 × 320 px @2x)",
      formats: "PNG, JPG, WebP ali bogata HTML pasica",
      placement: `Vrh podstrani /smucisce/${resort.id} · lokalni zakup`,
      contactNote: `Pasico za ${resort.name} vklopite ali zamenjate v datoteki lib/resorts.ts pod RESORT_OVERRIDES["${resort.id}"].`,
    },
  };
}

function defaultPartners(resort: Resort): PartnerSlot[] {
  return [
    {
      id: `${resort.id}-skischool`,
      category: "skischool",
      categoryLabel: "Smučarske šole",
      title: "Smučarske šole in inštruktorji",
      description: `Izpostavljeno mesto za smučarsko šolo ali individualne tečaje na smučišču ${resort.name} z neposredno povezavo do rezervacije.`,
      badge: "Prosto partnersko mesto",
      ctaLabel: "Zakupi mesto",
      isExample: true,
    },
    {
      id: `${resort.id}-rental`,
      category: "rental",
      categoryLabel: "Oprema in servis",
      title: "Izposoja in servis smuči",
      description: `Predstavitev izposojevalnice smuči, desk, sank ali hitrega servisa opreme ob spodnji ali zgornji postaji za ${resort.name}.`,
      badge: "Prosto partnersko mesto",
      ctaLabel: "Zakupi mesto",
      isExample: true,
    },
    {
      id: `${resort.id}-accommodation`,
      category: "accommodation",
      categoryLabel: "Nastanitve",
      title: "Nastanitve in apartmaji v bližini",
      description: `Lokalni hoteli, apartmaji in gorske koče v regiji ${resort.regionLabel} za vikend ali tedenski smučarski oddih.`,
      badge: "Oglas · Primer",
      ctaLabel: "Zakupi mesto",
      isExample: true,
    },
    {
      id: `${resort.id}-dining`,
      category: "dining",
      categoryLabel: "Koče in après-ski",
      title: "Koče, kosilo in après-ski",
      description: `Priporočilo za toplo malico, teraso na soncu ali après-ski druženje po zadnji vožnji na smučišču ${resort.name}.`,
      badge: "Oglas · Primer",
      ctaLabel: "Zakupi mesto",
      isExample: true,
    },
  ];
}

function defaultSocial(resort: Resort): SocialPartnerConfig {
  return {
    connected: false,
    note: `Uradni partnerji smučišča ${resort.name} lahko neposredno povežejo svoj Instagram in Facebook profil, da se sveže objave, novice o progah in dogodkih prikazujejo samodejno na tej strani.`,
  };
}

export const RESORT_PROFILES: ResortProfile[] = resorts.map((resort) => {
  const override = RESORT_OVERRIDES[resort.id];
  const baseBanner = defaultBanner(resort);
  const banner: HeaderBannerConfig = {
    ...baseBanner,
    ...override?.banner,
    specs: {
      ...baseBanner.specs,
      ...override?.banner?.specs,
    },
  };

  const partners = defaultPartners(resort).map((slot) => {
    const patch = override?.partners?.[slot.category];
    return patch ? { ...slot, ...patch } : slot;
  });

  const social: SocialPartnerConfig = {
    ...defaultSocial(resort),
    ...override?.social,
  };

  return {
    slug: resort.id,
    resort,
    banner,
    partners,
    social,
  };
});

export const resortProfileBySlug: Record<string, ResortProfile> = Object.fromEntries(
  RESORT_PROFILES.map((profile) => [profile.slug, profile]),
);

export function getResortProfile(slug: string): ResortProfile | undefined {
  return resortProfileBySlug[slug];
}

export function resortUrl(slug: string): string {
  return `/smucisce/${slug}`;
}

export function parseResortSlug(pathname: string): string | null {
  const match = pathname.match(/^\/smucisce\/([a-z0-9-]+)\/?$/i);
  if (!match) return null;
  return match[1]?.toLowerCase() ?? null;
}

export function isValidResortSlug(slug: string): boolean {
  return Boolean(resortById[slug]);
}

/** Slovenski opis vremena po WMO kodi (Open-Meteo) */
export function weatherCodeLabel(code: number): string {
  if (code === 0) return "Jasno";
  if (code === 1) return "Pretežno jasno";
  if (code === 2) return "Delno oblačno";
  if (code === 3) return "Oblačno";
  if (code === 45 || code === 48) return "Megla";
  if (code === 51 || code === 53 || code === 55) return "Rosenje";
  if (code === 56 || code === 57) return "Žled";
  if (code === 61) return "Rahel dež";
  if (code === 63) return "Dež";
  if (code === 65) return "Močan dež";
  if (code === 66 || code === 67) return "Ledeni dež";
  if (code === 71) return "Rahlo sneženje";
  if (code === 73) return "Sneženje";
  if (code === 75) return "Močno sneženje";
  if (code === 77) return "Snežna zrna";
  if (code === 80 || code === 81 || code === 82) return "Plohe";
  if (code === 85 || code === 86) return "Snežne plohe";
  if (code === 95 || code === 96 || code === 99) return "Nevihta";
  return "Spremenljivo";
}

export function weatherCodeSymbol(code: number): "sun" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm" {
  if (code === 0 || code === 1) return "sun";
  if (code === 2) return "partly";
  if (code === 3) return "cloud";
  if (code === 45 || code === 48) return "fog";
  if (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86) return "snow";
  if (code === 95 || code === 96 || code === 99) return "storm";
  return "rain";
}
