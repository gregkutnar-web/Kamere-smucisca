"use client";

import { resortById } from "@/lib/catalog";
import { cropFor, cropStyle } from "@/lib/crop";
import { refreshedLabel } from "@/lib/format";
import { resortUrl } from "@/lib/resorts";
import { isLiveVideo, type Camera, type CameraStatus } from "@/lib/types";
import { IconArrowRight, IconHeart } from "./icons";
import { LiveImage } from "./LiveImage";
import { CardBell } from "./Extras";

type Props = {
  camera: Camera;
  favorite: boolean;
  refreshToken: number;
  status?: CameraStatus;
  now: number;
  onOpen: () => void;
  onToggleFavorite: () => void;
  onOpenResort?: (slug: string) => void;
};

export function CameraCard({
  camera,
  favorite,
  refreshToken,
  status,
  now,
  onOpen,
  onToggleFavorite,
  onOpenResort,
}: Props) {
  const resort = resortById[camera.resortId];
  const crop = cropStyle(cropFor(camera.id));
  const still = camera.kind === "jpeg" || camera.kind === "panorama";
  const unavailable = still && status?.available === false;

  return (
    <article className="card">
      <button className="media" onClick={onOpen} aria-label={`Odpri ${camera.title}, ${camera.view}`} style={{ width: "100%", padding: 0, border: 0 }}>
        {still ? (
          unavailable ? (
            <div className="unavailable">
              <strong>Slika ni na voljo</strong>
              <span>Kamera trenutno ne pošilja slike.</span>
            </div>
          ) : (
            <LiveImage cameraId={camera.id} alt={`${camera.title}, ${camera.view}`} refreshToken={refreshToken} />
          )
        ) : null}
        {camera.kind === "youtube" && camera.youtubeId ? (
          <img
            className="ready"
            src={`https://i.ytimg.com/vi/${camera.youtubeId}/maxresdefault.jpg`}
            alt={`${camera.title}, ${camera.view}`}
            loading="lazy"
            decoding="async"
            onError={(event) => {
              const img = event.currentTarget;
              if (!img.src.includes("mqdefault")) img.src = `https://i.ytimg.com/vi/${camera.youtubeId}/mqdefault.jpg`;
            }}
          />
        ) : null}
        {camera.kind === "hls" && camera.posterUrl ? (
          <img
            className={crop ? "ready cropped" : "ready"}
            style={crop}
            src={camera.posterUrl}
            alt={`${camera.title}, ${camera.view}`}
            loading="lazy"
            decoding="async"
          />
        ) : null}
        {camera.kind === "hls" ? <span className="live-play card-live-play">Predvajaj v živo</span> : null}
        {camera.kind === "panorama" && !unavailable && (camera.clipUrl || camera.feratelId || camera.embedUrl) ? (
          <span className="live-play card-live-play pano-chip">{camera.clipUrl || camera.feratelId ? "Predvajaj panoramo" : "Odpri panoramo"}</span>
        ) : null}
        {camera.kind === "external" ? (
          <div className="partner-visual">
            <strong>{resort?.altitude}</strong>
            <span>{resort?.regionLabel}</span>
          </div>
        ) : null}
      </button>

      <div className="card-body">
        <div>
          <h2 className="card-title">{camera.title}</h2>
          <p className="card-view">{camera.view}</p>
          <div className="badges">
            {isLiveVideo(camera) ? <span className="badge live">V živo</span> : null}
            {camera.kind === "panorama" ? <span className="badge pano">Panorama</span> : null}
            {camera.kind === "jpeg" && status?.available !== false ? (
              <span className="badge">{refreshedLabel(status?.capturedAt ?? null, now)}</span>
            ) : null}
            {still && status?.available === false ? <span className="badge">Ni slike</span> : null}
            <span className="badge">{camera.source}</span>
            {resort ? <span className="badge">{resort.regionLabel}</span> : null}
          </div>
        </div>
        <div className="al-bells">
        {onOpenResort ? <CardBell resortId={camera.resortId} /> : null}
        <button
          className={`heart ${favorite ? "on" : ""}`}
          aria-pressed={favorite}
          aria-label={favorite ? "Odstrani iz priljubljenih" : "Dodaj med priljubljene"}
          onClick={onToggleFavorite}
        >
          <IconHeart filled={favorite} />
        </button>
        </div>
      </div>

      {camera.kind === "external" && camera.externalUrl ? (
        <>
          <p className="partner-note">Vgradnja prenosa v živo čaka na odobritev partnerja.</p>
          <div style={{ padding: "8px 6px 4px" }}>
            <a className="primary-btn" href={camera.externalUrl} target="_blank" rel="noopener noreferrer">
              {camera.id === "soriska-live" ? "Odpri na WhatsUpCams ↗" : "Odpri prenos v živo ↗"}
            </a>
          </div>
        </>
      ) : null}

      {camera.kind === "hls" && camera.sourceUrl ? (
        <p className="partner-note source-credit">
          <a href={camera.sourceUrl} target="_blank" rel="noopener noreferrer">
            {camera.source} ↗
          </a>
        </p>
      ) : null}

      {resort && onOpenResort ? (
        <div className="card-resort-foot">
          <a
            href={resortUrl(resort.id)}
            className="card-resort-link"
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpenResort(resort.id);
            }}
          >
            <span>Stran smučišča · vreme in novice</span>
            <IconArrowRight />
          </a>
        </div>
      ) : null}
    </article>
  );
}
