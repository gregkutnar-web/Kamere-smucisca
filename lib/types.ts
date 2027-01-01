export type RegionId = "gorenjska" | "pohorje" | "primorska" | "avstrija" | "italija" | "dolomiti";

export type CameraKind = "jpeg" | "youtube" | "hls" | "panorama" | "external";

export type Resort = {
  id: string;
  name: string;
  /** Država; brez vrednosti pomeni Slovenijo. */
  country?: "SI" | "AT" | "IT";
  region: RegionId;
  regionLabel: string;
  altitude: string;
  lat: number;
  lng: number;
  /** false: lokacija ni smučišče z žičnicami in je ni na lestvici Top 10. Kamere ostanejo na strani. Privzeto true. */
  rankable?: boolean;
  livePage?: string;
  partnerPending?: boolean;
  /** Dodatna imena za iskanje. */
  keywords?: string;
};

export type Camera = {
  id: string;
  resortId: string;
  title: string;
  view: string;
  kind: CameraKind;
  source: string;
  youtubeId?: string;
  externalUrl?: string;
  /** Javni HLS tok (WhatsUpCams), ki ga brskalnik naloži neposredno. */
  hlsUrl?: string;
  /** Mirujoča sličica za predogled. */
  posterUrl?: string;
  /** Stran vira za napis »vir: WhatsUpCams«. */
  sourceUrl?: string;
  /** Zunanja slika kamere, ki jo posreduje strežnik. */
  imageUrl?: string;
  /** Slika za jutranje obvestilo, kadar je glavna slika preširoka. */
  digestUrl?: string;
  /** Panoramski posnetek MP4, ki se osvežuje. */
  clipUrl?: string;
  /** feratel kamera; trenutni posnetek poišče strežnik. */
  feratelId?: string;
  /** Interaktivni panoramski pregledovalnik. */
  embedUrl?: string;
  /** Del široke panorame (od–do, delež širine), čez katerega drsi pogled. */
  pan?: [number, number];
  crop?: { aspect: number; left: number; top: number; right: number; bottom: number };
};

/** Kamere z videom v živo (YouTube ali HLS). */
export function isLiveVideo(camera: Pick<Camera, "kind">): boolean {
  return camera.kind === "youtube" || camera.kind === "hls";
}

export type CameraStatus = {
  id: string;
  available: boolean;
  capturedAt: string | null;
};

export type FilterId = "all" | "video" | "panorama" | "photo" | RegionId;
