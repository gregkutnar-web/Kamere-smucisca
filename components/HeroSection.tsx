"use client";

import { useMemo, useState } from "react";
import { cameraById, cameras, resortById, resorts } from "@/lib/catalog";
import { resortUrl } from "@/lib/resorts";
import type { Camera, CameraStatus } from "@/lib/types";
import { IconArrowRight, IconExpand, IconHeart, IconMap, IconMountain } from "./icons";
import { LiveImage } from "./LiveImage";

const FEATURED_IDS = ["krvavec-s", "vogel-1", "rogla-sw", "kanin-e"] as const;

type Props = {
  statuses: Record<string, CameraStatus>;
  refreshToken: number;
  favoritesCount: number;
  onOpenCamera: (camera: Camera) => void;
  onOpenResort: (slug: string) => void;
  onOpenMap: () => void;
  onOpenFavorites: () => void;
};

export function HeroSection({
  statuses,
  refreshToken,
  favoritesCount,
  onOpenCamera,
  onOpenResort,
  onOpenMap,
  onOpenFavorites,
}: Props) {
  const featuredCameras = useMemo(
    () => FEATURED_IDS.map((id) => cameraById[id]).filter((cam): cam is Camera => Boolean(cam)),
    [],
  );

  const [selectedId, setSelectedId] = useState<string>(featuredCameras[0]?.id ?? "krvavec-s");

  const activeCamera = useMemo(
    () => featuredCameras.find((cam) => cam.id === selectedId) ?? featuredCameras[0],
    [featuredCameras, selectedId],
  );

  const activeResort = activeCamera ? resortById[activeCamera.resortId] : undefined;

  const liveCount = useMemo(() => {
    return cameras.filter((camera) => {
      if (camera.kind === "external") return false;
      const st = statuses[camera.id];
      return st ? st.available : true;
    }).length;
  }, [statuses]);

  const resortCount = resorts.length;

  return (
    <section className="hero" aria-label="Vstopni pregled slovenskih smučišč">
      <div className="hero-content">
        <div className="hero-eyebrow">
          <span className="hero-live-dot" aria-hidden="true" />
          <span>V živo · Slovenska smučišča</span>
        </div>

        <h1 className="hero-title">Razmere na smučiščih v živo</h1>

        <p className="hero-subtitle">
          Trenutne slike s Krvavca, Vogla, Rogle, Kanina in Kranjske Gore — z vremensko napovedjo in stranjo za vsako smučišče.
        </p>

        <div className="hero-stats" aria-label="Trenutno stanje">
          <span className="hero-stat">
            <span className="hero-stat-dot" aria-hidden="true" />
            <strong>{liveCount}</strong> kamer v živo
          </span>
          <span className="hero-stat">
            <IconMountain />
            <strong>{resortCount}</strong> smučišč
          </span>
        </div>

        <div className="hero-actions">
          <button type="button" className="primary-btn hero-cta" onClick={onOpenMap}>
            <IconMap />
            <span>Odpri zemljevid</span>
          </button>
          <button type="button" className="hero-secondary-btn" onClick={onOpenFavorites}>
            <IconHeart filled={favoritesCount > 0} />
            <span>
              Priljubljene{favoritesCount > 0 ? ` (${favoritesCount})` : ""}
            </span>
          </button>
        </div>
      </div>

      {activeCamera ? (
        <div className="hero-showcase">
          <button
            type="button"
            className="hero-spotlight"
            onClick={() => onOpenCamera(activeCamera)}
            aria-label={`Odpri kamero ${activeCamera.title}, ${activeCamera.view}`}
          >
            <LiveImage
              key={activeCamera.id}
              cameraId={activeCamera.id}
              alt={`${activeCamera.title}, ${activeCamera.view}`}
              refreshToken={refreshToken}
            />
            <div className="hero-spotlight-top">
              <span className="hero-glass-pill">
                <span className="hero-live-dot" aria-hidden="true" />
                <span>V živo</span>
                {activeResort ? <span className="hero-pill-sep">·</span> : null}
                {activeResort ? <span>{activeResort.altitude}</span> : null}
              </span>
            </div>
            <div className="hero-spotlight-overlay">
              <div className="hero-spotlight-meta">
                <strong className="hero-spotlight-title">{activeCamera.title}</strong>
                <span className="hero-spotlight-view">{activeCamera.view}</span>
              </div>
              <span className="hero-spotlight-expand" aria-hidden="true">
                <IconExpand />
              </span>
            </div>
          </button>

          <div className="hero-switcher" role="tablist" aria-label="Izberi izpostavljeno smučišče">
            {featuredCameras.map((cam) => {
              const active = cam.id === activeCamera.id;
              return (
                <button
                  key={cam.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`hero-switch-pill ${active ? "active" : ""}`}
                  onClick={() => setSelectedId(cam.id)}
                >
                  {cam.title}
                </button>
              );
            })}
          </div>

          {activeResort ? (
            <a
              href={resortUrl(activeResort.id)}
              className="hero-resort-link"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpenResort(activeResort.id);
              }}
            >
              <span>Odpri stran smučišča {activeResort.name} · vreme in ponudba</span>
              <IconArrowRight />
            </a>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
