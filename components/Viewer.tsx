"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { resortById } from "@/lib/catalog";
import { cropFor, cropStyle } from "@/lib/crop";
import { refreshedLabel } from "@/lib/format";
import { isLiveVideo, type Camera, type CameraStatus } from "@/lib/types";
import { IconClose, IconHeart, IconRefresh } from "./icons";
import { HlsPlayer } from "./HlsPlayer";
import { LiveImage } from "./LiveImage";
import { PanoramaViewer } from "./PanoramaViewer";

type Props = {
  camera: Camera;
  favorite: boolean;
  refreshToken: number;
  status?: CameraStatus;
  now: number;
  onClose: () => void;
  onRefresh: () => void;
  onToggleFavorite: () => void;
};

export function Viewer({ camera, favorite, refreshToken, status, now, onClose, onRefresh, onToggleFavorite }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const startY = useRef(0);
  const startT = useRef(0);
  const [drag, setDrag] = useState(0);
  const [playLive, setPlayLive] = useState(false);
  const resort = resortById[camera.resortId];
  const crop = cropStyle(cropFor(camera.id));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  function onPointerDown(event: PointerEvent) {
    if ((event.target as HTMLElement).closest("button, a, iframe, video")) return;
    startY.current = event.clientY;
    startT.current = performance.now();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent) {
    if (!startT.current) return;
    const delta = event.clientY - startY.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      setDrag(Math.max(0, delta));
      return;
    }
    if (delta >= 0) setDrag(delta);
    else setDrag(delta * 0.28);
  }

  function onPointerUp() {
    if (!startT.current) return;
    const elapsed = Math.max(16, performance.now() - startT.current);
    const velocity = drag / elapsed;
    startT.current = 0;
    if (drag > 120 || velocity > 0.7) onClose();
    else setDrag(0);
  }

  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={`${camera.title}, ${camera.view}`}>
      <div
        ref={panelRef}
        className="viewer-panel"
        style={{ transform: `translateY(${Math.max(0, drag)}px)`, transition: startT.current ? "none" : "transform 280ms cubic-bezier(0.2, 0.9, 0.2, 1)" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div className="viewer-handle" />
        <div className="viewer-top">
          <div>
            <h2 className="card-title">{camera.title}</h2>
            <p className="card-view">{camera.view}</p>
          </div>
          <div className="viewer-actions">
            {camera.kind === "jpeg" || camera.kind === "panorama" ? (
              <button className="round-btn" onClick={onRefresh} aria-label="Osveži sliko">
                <IconRefresh />
              </button>
            ) : null}
            <button className={`heart ${favorite ? "on" : ""}`} data-viewer-favorite="true" aria-pressed={favorite} onClick={onToggleFavorite} aria-label="Priljubljeno smučišče">
              <IconHeart filled={favorite} />
            </button>
            <button className="round-btn" onClick={onClose} aria-label="Zapri">
              <IconClose />
            </button>
          </div>
        </div>
        <div className="viewer-stage">
          {camera.kind === "jpeg" ? (
            status?.available === false ? (
              <div className="unavailable">
                <strong>Slika ni na voljo</strong>
                <span>Kamera trenutno ne pošilja slike.</span>
              </div>
            ) : (
              <LiveImage cameraId={camera.id} alt={`${camera.title}, ${camera.view}`} refreshToken={refreshToken} />
            )
          ) : null}
          {camera.kind === "panorama" ? <PanoramaViewer key={camera.id} camera={camera} refreshToken={refreshToken} /> : null}
          {camera.kind === "hls" && camera.hlsUrl ? (
            playLive ? (
              <HlsPlayer src={camera.hlsUrl} poster={camera.posterUrl} crop={crop} title={`${camera.title} ${camera.view}`} />
            ) : (
              <button className="live-poster" onClick={() => setPlayLive(true)} aria-label="Predvajaj prenos v živo">
                {camera.posterUrl ? <img className={crop ? "cropped" : undefined} style={crop} src={camera.posterUrl} alt="" /> : null}
                <span className="live-play">Predvajaj v živo</span>
              </button>
            )
          ) : null}
          {camera.kind === "youtube" && camera.youtubeId ? (
            playLive ? (
              <iframe
                title={`${camera.title} ${camera.view}`}
                src={`https://www.youtube.com/embed/${camera.youtubeId}?rel=0&modestbranding=1&playsinline=1&autoplay=1&mute=1`}
                referrerPolicy="strict-origin-when-cross-origin"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
              />
            ) : (
              <button className="live-poster" onClick={() => setPlayLive(true)} aria-label="Predvajaj prenos v živo">
                <img
                  src={`https://i.ytimg.com/vi/${camera.youtubeId}/maxresdefault.jpg`}
                  alt=""
                  onError={(event) => {
                    const img = event.currentTarget;
                    if (!img.src.includes("mqdefault")) img.src = `https://i.ytimg.com/vi/${camera.youtubeId}/mqdefault.jpg`;
                  }}
                />
                <span className="live-play">Predvajaj v živo</span>
              </button>
            )
          ) : null}
        </div>
        <div className="viewer-meta">
          <div className="badges">
            {isLiveVideo(camera) ? <span className="badge live">V živo</span> : null}
            {camera.kind === "panorama" ? <span className="badge pano">Panorama</span> : null}
            {camera.kind === "panorama" && status?.capturedAt ? <span className="badge">{refreshedLabel(status.capturedAt, now)}</span> : null}
            {camera.kind === "jpeg" && status?.available !== false ? (
              <span className="badge">{refreshedLabel(status?.capturedAt ?? null, now)}</span>
            ) : null}
            <span className="badge">{camera.source}</span>
            {resort ? <span className="badge">{resort.altitude}</span> : null}
          </div>
          {camera.kind === "youtube" && camera.youtubeId ? (
            <p className="partner-note">
              <a href={`https://www.youtube.com/watch?v=${camera.youtubeId}`} target="_blank" rel="noopener noreferrer">
                Odpri prenos na YouTubu ↗
              </a>
            </p>
          ) : null}
          {camera.kind !== "hls" && camera.sourceUrl ? (
            <p className="partner-note source-credit">
              <a href={camera.sourceUrl} target="_blank" rel="noopener noreferrer">vir: {camera.source.replace(/^vir:\s*/i, "")} ↗</a>
            </p>
          ) : null}
          {camera.kind === "hls" && camera.sourceUrl ? (
            <p className="partner-note source-credit">
              <a href={camera.sourceUrl} target="_blank" rel="noopener noreferrer">
                {camera.source} ↗
              </a>
            </p>
          ) : null}
          <p className="partner-note">Povlecite navzdol, da zaprete pogled.</p>
        </div>
      </div>
    </div>
  );
}
