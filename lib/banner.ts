export type BannerMode = "rich" | "image";

export type HeaderBannerConfig = {
  /** Hitri vklop ali izklop pasice */
  enabled: boolean;
  /** "rich" za oblikovano HTML pasico, "image" za slikovno pasico oglaševalca */
  mode: BannerMode;
  /** Oznaka v zgornjem robu (npr. "Oglas" ali "Oglas · Primer") */
  badge: string;
  /** Naslov za bogato pasico */
  headline: string;
  /** Kratek podnaslov za bogato pasico */
  subcopy: string;
  /** Besedilo gumba */
  ctaLabel: string;
  /** Ciljna povezava — "#oglas" odpre okno s specifikacijami pasice, sicer URL ali mailto: */
  href: string;
  /** Slikovna pasica za namizje (priporočeno 1120 × 120 px ali 2240 × 240 px @2x) */
  desktopImageUrl?: string;
  /** Slikovna pasica za telefon (priporočeno 640 × 160 px ali 1280 × 320 px @2x) */
  mobileImageUrl?: string;
  /** Opis slike za bralnike zaslona */
  alt?: string;
  /** Podatki za oglaševalce v oknu "#oglas" */
  specs: {
    desktopSize: string;
    mobileSize: string;
    formats: string;
    placement: string;
    contactNote: string;
  };
};

/** Prikaže ali skrije zgornjo oglasno pasico na vseh straneh. Za ponovni prikaz nastavite na true. */
export const SHOW_AD_BANNER = false;

/**
 * Konfiguracija zgornje oglasne pasice.
 * Za zamenjavo oglaševalca uredite polja spodaj ali preklopite mode na "image"
 * in dodajte desktopImageUrl ter mobileImageUrl.
 */
export const HEADER_BANNER: HeaderBannerConfig = {
  enabled: true,
  mode: "rich",
  badge: "Oglas · Primer",
  headline: "Tvoj oglas na vrhu slovenskih smučišč",
  subcopy: "Dosezi smučarje, ko preverjajo razmere v živo — pasica za smučišča, opremo ali nastanitve.",
  ctaLabel: "Rezerviraj pasico",
  href: "#oglas",
  desktopImageUrl: "",
  mobileImageUrl: "",
  alt: "Oglasna pasica na vrhu portala Kamere smučišč",
  specs: {
    desktopSize: "1120 × 120 px (2240 × 240 px @2x)",
    mobileSize: "640 × 160 px (1280 × 320 px @2x)",
    formats: "PNG, JPG, WebP ali bogata HTML pasica",
    placement: "Nad vsemi kamerami · 100 % vidnost ob prihodu",
    contactNote: "Oglaševalca ali sliko pasice zamenjate v nekaj sekundah v datoteki lib/banner.ts.",
  },
};
