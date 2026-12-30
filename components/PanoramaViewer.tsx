"use client";

import { useEffect, useRef, useState } from "react";
import type { Camera } from "@/lib/types";
import { LiveImage } from "./LiveImage";

/** Panorama v pregledovalniku: posnetek v zanki, interaktivni pregledovalnik ali drseča slika. */
export function PanoramaViewer({ camera, refreshToken }: { camera: Camera; refreshToken: number }) {
  const hasClip = Boolean(camera.clipUrl || camera.feratelId);
  const [mode, setMode] = useState<"clip" | "embed" | "still">(hasClip ? "clip" : "still");
  const [playing, setPlaying] = useState(false);
  const [clipFailed, setClipFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const title = `${camera.title}, ${camera.view}`;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.src = camera.clipUrl ?? `/api/clip/${camera.id}?t=${refreshToken}`;
    video.muted = true;
    video.play().catch(() => undefined);
    const onVisibility = () => {
      if (document.hidden) video.pause();
      else video.play().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [mode, refreshToken, camera]);

  if (mode === "embed" && camera.embedUrl) {
    return <iframe className="pano-embed" title={title} src={camera.embedUrl} allow="fullscreen" allowFullScreen />;
  }

  return (
    <>
      {mode === "still" || !playing ? <LiveImage cameraId={camera.id} alt={title} refreshToken={refreshToken} /> : null}
      {mode === "clip" ? (
        <>
          <video
            key={refreshToken}
            ref={videoRef}
            className={`hls-video pano-video${playing ? " ready" : ""}`}
            title={title}
            muted
            loop
            playsInline
            autoPlay
            controls={playing}
            preload="auto"
            onPlaying={() => setPlaying(true)}
            onError={() => {
              setClipFailed(true);
              setMode("still");
            }}
          />
          {!playing ? <span className="pano-note">Nalagam panoramski posnetek …</span> : null}
        </>
      ) : null}
      {mode === "still" && clipFailed ? <span className="pano-note">Posnetek trenutno ni na voljo, prikazana je zadnja slika.</span> : null}
      {mode === "still" && camera.embedUrl ? (
        <button className="live-play pano-open" onClick={() => setMode("embed")}>Razglej se naokoli</button>
      ) : null}
    </>
  );
}
