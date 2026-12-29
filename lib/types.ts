export type RegionId = "gorenjska" | "pohorje" | "primorska";

export type CameraKind = "jpeg" | "youtube" | "hls" | "external";

export type Resort = {
  id: string;
  name: string;
  region: RegionId;
  regionLabel: string;
  altitude: string;
  lat: number;
  lng: number;
  livePage?: string;
  partnerPending?: boolean;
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

export type FilterId = "all" | "video" | "photo" | RegionId;
