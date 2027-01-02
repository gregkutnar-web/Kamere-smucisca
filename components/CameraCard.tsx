"use client";

import { resortById } from "@/lib/catalog";
import { cropFor, cropStyle } from "@/lib/crop";
import { refreshedLabel } from "@/lib/format";
import { resortUrl } from "@/lib/resorts";
import { isLiveVideo, type Camera, type CameraStatus } from "@/lib/types";
import { IconArrowRight, IconHeart } from "./icons";
import { LiveImage } from "./LiveImage";
import { CardBell } from "./Extras";
import { usePisteSnow } from "./PisteSnow";
import { pisteDepthText } from "@/lib/piste-snow";

type Props = {
  camera: Camera;
  favorite: boolean;
  refreshToken: number;
  status?: CameraStatus;
  now: number;
  onOpen: () => void;
  onToggleFavorite: () => void;
  onOpenResort?: (slug: string) => void;
  compact?: boolean;
};

function CompactInfo({ resortId, onOpenResort }: { resortId: string; onOpenResort?: (slug: string) => void }) {
  const resort = resortById[resortId];
  const { report, loaded } = usePisteSnow(resortId);
  if (!resort) return null;
  const country = resort.country ?? "SI";
  const flag = country === "AT" ? "🇦🇹" : country === "IT" ? "🇮🇹" : "🇸🇮";
  const countryName = country === "AT" ? "Avstrija" : country === "IT" ? "Italija" : "Slovenija";
  return (
    <div className="compact-card-info">
      <h2 className="compact-card-title">
        <a href={resortUrl(resort.id)} title={resort.name} onClick={(event) => {
          if (!onOpenResort || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpenResort(resort.id);
        }}>
          <span className="compact-card-flag" role="img" aria-label={countryName}>{flag}</span>
          <span>{resort.name}</span>
        </a>
      </h2>
      <p className="compact-card-snow" title={"Sneg na progah: " + (loaded ? pisteDepthText(report) : "…")}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M9 4l3 3 3-3M9 20l3-3 3 3" /></svg>
        <span className="compact-sr">Sneg na progah: </span>
        <span>{loaded ? pisteDepthText(report) : "…"}</span>
      </p>
    </div>
  );
}

export function CameraCard({
  camera,
  favorite,
  refreshToken,
  status,
  now,
  onOpen,
  onToggleFavorite,
  onOpenResort,
  compact = false,
}: Props) {
  const resort = resortById[camera.resortId];
  const crop = cropStyle(cropFor(camera.id));
  const still = camera.kind === "jpeg" || camera.kind === "panorama";
  const unavailable = still && status?.available === false;

  return (
    <article className={"card" + (compact ? " card-compact" : "")}>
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

      {compact ? <CompactInfo resortId={camera.resortId} onOpenResort={onOpenResort} /> : <>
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
      </>}
    </article>
  );
}
