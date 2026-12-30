import { alpsCameras } from "./alps.ts";

export type JpegSource =
  | { kind: "direct"; url: string; source: string }
  | {
      kind: "arso";
      stationId: string;
      direction: string;
      stableUrl: string;
    }
  | {
      kind: "vogel";
      url: string;
    };

const ARSO_HOST = "https://meteo.arso.gov.si";

function arso(stationId: string, direction: string, code: string): JpegSource {
  return {
    kind: "arso",
    stationId,
    direction,
    stableUrl: `${ARSO_HOST}/uploads/probase/www/observ/webcam/${code}_dir/siwc_${code}_${direction}.jpg`,
  };
}

export const jpegSources: Record<string, JpegSource> = {
  ...Object.fromEntries(
    alpsCameras.filter((camera) => camera.imageUrl).map((camera) => [camera.id, { kind: "direct", url: camera.imageUrl!, source: camera.source.replace(/^vir:\s*/i, "") } as JpegSource]),
  ),
  "krvavec-s": arso("METEO-1432", "s", "KRVAVEC"),
  "krvavec-w": arso("METEO-1432", "w", "KRVAVEC"),
  "vogel-arso-n": arso("METEO-1481", "n", "VOGEL"),
  "vogel-1": { kind: "vogel", url: "https://www.vogel.si/jvogelcam/slika1.jpg" },
  "vogel-2": { kind: "vogel", url: "https://www.vogel.si/jvogelcam/slika2.jpg" },
  "vogel-3": { kind: "vogel", url: "https://www.vogel.si/jvogelcam/slika3.jpg" },
  "vogel-5": { kind: "vogel", url: "https://www.vogel.si/jvogelcam/slika5.jpg" },
  "vogel-7": { kind: "vogel", url: "https://www.vogel.si/jvogelcam/slika7.jpg" },
  "vogel-8": { kind: "vogel", url: "https://www.vogel.si/jvogelcam/slika8.jpg" },
  "kanin-e": arso("METEO-1424", "e", "KANIN"),
  "kanin-sw": arso("METEO-1424", "sw", "KANIN"),
  "kanin-nw": arso("METEO-1424", "nw", "KANIN"),
  "rogla-sw": arso("METEO-1462", "sw", "ROGLA"),
  "rogla-nw": arso("METEO-1462", "nw", "ROGLA"),
  "trije-kralji-ne": arso("METEO-1468", "ne", "TRIJE-KRA_NA-POH"),
  "trije-kralji-nw": arso("METEO-1468", "nw", "TRIJE-KRA_NA-POH"),
  "sorica-sw": arso("METEO-1488", "sw", "ZGORN-SOR"),
  "sorica-se": arso("METEO-1488", "se", "ZGORN-SOR"),
  "hocko-n": arso("METEO-1415", "n", "HOCKO-POH"),
  "hocko-e": arso("METEO-1415", "e", "HOCKO-POH"),
  "kredarica-e": arso("METEO-1430", "e", "KREDA-ICA"),
};

export const ARSO_JSON_BASE =
  "https://vreme.arso.gov.si/uploads/probase/www/observ/webcam/json/sl";

export const ALLOWED_IMAGE_HOSTS = new Set(["meteo.arso.gov.si", "vreme.arso.gov.si", "www.vogel.si", "vogel.si"]);
for (const camera of alpsCameras) if (camera.imageUrl) ALLOWED_IMAGE_HOSTS.add(new URL(camera.imageUrl).hostname);
