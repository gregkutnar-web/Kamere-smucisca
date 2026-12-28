export type RegionId = "gorenjska" | "pohorje" | "primorska";

export type CameraKind = "jpeg" | "youtube" | "external";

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
};

export type CameraStatus = {
  id: string;
  available: boolean;
  capturedAt: string | null;
};

export type FilterId = "all" | "video" | "photo" | RegionId;
