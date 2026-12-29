"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

type Props = {
  src: string;
  poster?: string;
  title: string;
  crop?: CSSProperties;
};

/**
 * Predvaja javni HLS tok WhatsUpCams neposredno iz brskalnika.
 * Safari in iOS znata HLS sama, drugje uporabimo hls.js (naloži se šele ob predvajanju).
 */
export function HlsPlayer({ src, poster, title, crop }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let cancelled = false;
    let hls: { destroy: () => void } | null = null;

    video.muted = true;
    video.defaultMuted = true;

    const tryPlay = () => {
      video.play().catch(() => undefined);
    };

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      video.addEventListener("loadedmetadata", tryPlay, { once: true });
      const onError = () => setFailed(true);
      video.addEventListener("error", onError);
      tryPlay();
      return () => {
        cancelled = true;
        video.removeEventListener("error", onError);
        video.pause();
        video.removeAttribute("src");
        video.load();
      };
    }

    import("hls.js")
      .then(({ default: Hls }) => {
        if (cancelled) return;
        if (!Hls.isSupported()) {
          setFailed(true);
          return;
        }
        const instance = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30 });
        hls = instance;
        instance.on(Hls.Events.MANIFEST_PARSED, tryPlay);
        instance.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) setFailed(true);
        });
        instance.loadSource(src);
        instance.attachMedia(video);
      })
      .catch(() => setFailed(true));

    return () => {
      cancelled = true;
      hls?.destroy();
      video.pause();
    };
  }, [src]);

  if (failed) {
    return (
      <div className="unavailable">
        <strong>Prenos ni na voljo</strong>
        <span>Kamera trenutno ne pošilja videa v živo.</span>
      </div>
    );
  }

  return (
    <video
      ref={videoRef}
      className={`hls-video${playing ? " ready" : ""}${crop ? " cropped" : ""}`}
      style={crop}
      poster={poster}
      title={title}
      muted
      playsInline
      autoPlay
      // Pri obrezanem videu bi bili vgrajeni gumbi zunaj okvirja, zato klik ustavi ali nadaljuje predvajanje.
      controls={!crop}
      onClick={crop ? (event) => {
        const video = event.currentTarget;
        if (video.paused) video.play().catch(() => undefined);
        else video.pause();
      } : undefined}
      preload="auto"
      onPlaying={() => setPlaying(true)}
    />
  );
}
