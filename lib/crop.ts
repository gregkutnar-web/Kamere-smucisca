import type { CSSProperties } from "react";
import { jpegSources } from "./sources";
import { alpsCameras } from "./alps";

/** Robovi, vrisani v samo sliko kamere, kot delež širine oziroma višine. */
export type Crop = { aspect: number; left: number; top: number; right: number; bottom: number };

/** ARSO slike 1023 × 520 imajo vrisan siv okvir in spodnja siva napisa. */
const ARSO_CROP: Crop = {
  aspect: 1023 / 520,
  left: 12 / 1023,
  top: 11 / 520,
  right: 13 / 1023,
  bottom: 58 / 520,
};

const CROPS: Record<string, Crop> = {
  // Stari vrh · Sidro: črn rob ohišja kamere v zgornjem levem kotu.
  "stari-vrh-wuc-4": { aspect: 1296 / 730, left: 0.225, top: 0.14, right: 0.01, bottom: 0.01 },
};

const ALPS_CROPS: Record<string, Crop> = Object.fromEntries(alpsCameras.filter((c) => c.crop).map((c) => [c.id, c.crop!]));

export function cropFor(cameraId: string, width?: number, height?: number): Crop | undefined {
  if (jpegSources[cameraId]?.kind === "arso") {
    return width === 1023 && height === 520 ? ARSO_CROP : undefined;
  }
  return CROPS[cameraId] ?? ALPS_CROPS[cameraId];
}

/** Poveča in zamakne sliko tako, da notranji del brez robov prekrije cel okvir. */
export function cropStyle(crop: Crop | undefined): CSSProperties | undefined {
  if (!crop) return undefined;
  const { aspect, left, top, right, bottom } = crop;
  const w = 1 - left - right;
  const h = 1 - top - bottom;
  const n = (v: number) => Number(v.toFixed(5));
  const width = `max(calc(100cqw / ${n(w)}), calc(100cqh * ${n(aspect / h)}))`;
  const height = `calc(${width} / ${n(aspect)})`;
  return {
    "--crop-w": width,
    "--crop-h": height,
    "--crop-x": `calc(50cqw - ${width} * ${n(left + w / 2)})`,
    "--crop-y": `calc(50cqh - ${height} * ${n(top + h / 2)})`,
  } as CSSProperties;
}
