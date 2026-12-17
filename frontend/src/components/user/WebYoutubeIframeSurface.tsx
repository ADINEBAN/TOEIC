import { ComponentRef, MutableRefObject, useEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";

export type StudioPlayerControlHandle = {
  seekTo: (seconds: number) => void;
  setPlaying: (playing: boolean) => void;
  setRate: (rate: number) => void;
  enterFullscreen: () => void;
};

type YtPlayerInstance = {
  destroy?: () => void;
  getAvailablePlaybackRates?: () => number[];
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getIframe?: () => HTMLIFrameElement | null;
  getPlayerState?: () => number;
  mute?: () => void;
  pauseVideo?: () => void;
  playVideo?: () => void;
  seekTo?: (seconds: number, allowSeekAhead?: boolean) => void;
  setPlaybackRate?: (rate: number) => void;
  setVolume?: (volume: number) => void;
  unMute?: () => void;
};

type YtNamespace = {
  Player: new (
    element: HTMLElement | string,
    options: {
      events?: {
        onError?: (event: { data?: number }) => void;
        onReady?: (event: { target: YtPlayerInstance }) => void;
        onStateChange?: (event: { data?: number; target: YtPlayerInstance }) => void;
      };
      height?: string | number;
      host?: string;
      playerVars?: Record<string, number | string>;
      videoId: string;
      width?: string | number;
    },
  ) => YtPlayerInstance;
};

declare global {
  interface Window {
    YT?: YtNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YtNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YtNamespace> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("YouTube IFrame API is only available on web."));
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YtNamespace>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      ytApiPromise = null;
      reject(new Error("YOUTUBE_IFRAME_API_TIMEOUT"));
    }, 10000);

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeoutId);
      try {
        prevReady?.();
      } catch {
        // Ignore unrelated listener error
      }
      if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        ytApiPromise = null;
        reject(new Error("YOUTUBE_IFRAME_API_MISSING"));
      }
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]',
    );
    if (!existing) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timeoutId);
        ytApiPromise = null;
        reject(new Error("YOUTUBE_IFRAME_API_LOAD_FAILED"));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_URL_RE =
  /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i;

export function extractYoutubeVideoId(
  platform?: string | null,
  videoUid?: string | null,
  ...urls: (string | null | undefined)[]
): string | null {
  if (platform?.toUpperCase() === "YOUTUBE" && videoUid && YT_ID_RE.test(videoUid.trim())) {
    return videoUid.trim();
  }
  for (const raw of urls) {
    if (!raw) continue;
    const match = YT_URL_RE.exec(raw.trim());
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

export function isPermanentDirectStreamUrl(url?: string | null): boolean {
  const clean = url?.trim();
  if (!clean) return false;
  if (/(?:googlevideo\.com|youtube\.com|youtu\.be)/i.test(clean)) return false;
  return /^https?:\/\//i.test(clean) || clean.startsWith("/");
}

type WebYoutubeIframeSurfaceProps = {
  controlRef: MutableRefObject<StudioPlayerControlHandle | null>;
  initialSeekSec?: number;
  isPlaying: boolean;
  muted: boolean;
  onEmbedError?: (message: string) => void;
  onNativePlayingChange?: (playing: boolean) => void;
  onNativeReady?: () => void;
  onNativeTimeUpdate: (timeSec: number, durationSec: number) => void;
  playbackSpeed?: number;
  videoId: string;
};

export default function WebYoutubeIframeSurface({
  controlRef,
  initialSeekSec = 0,
  isPlaying,
  muted,
  onEmbedError,
  onNativePlayingChange,
  onNativeReady,
  onNativeTimeUpdate,
  playbackSpeed = 1,
  videoId,
}: WebYoutubeIframeSurfaceProps) {
  "use no memo";
  const hostRef = useRef<ComponentRef<typeof View> | null>(null);
  const playerRef = useRef<YtPlayerInstance | null>(null);
  const readyRef = useRef(false);
  const isPlayingRef = useRef(isPlaying);
  const mutedRef = useRef(muted);
  const speedRef = useRef(playbackSpeed);
  const desiredSeekRef = useRef(initialSeekSec);
  const timeCbRef = useRef(onNativeTimeUpdate);
  const readyCbRef = useRef(onNativeReady);
  const errorCbRef = useRef(onEmbedError);
  const playingCbRef = useRef(onNativePlayingChange);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    mutedRef.current = muted;
    speedRef.current = playbackSpeed;
    timeCbRef.current = onNativeTimeUpdate;
    readyCbRef.current = onNativeReady;
    errorCbRef.current = onEmbedError;
    playingCbRef.current = onNativePlayingChange;
  }, [
    isPlaying,
    muted,
    onEmbedError,
    onNativePlayingChange,
    onNativeReady,
    onNativeTimeUpdate,
    playbackSpeed,
  ]);

  useEffect(() => {
    desiredSeekRef.current = initialSeekSec;
  }, [initialSeekSec, videoId]);

  useEffect(() => {
    if (!readyRef.current || !playerRef.current) return;
    const p = playerRef.current;
    try {
      if (muted) {
        p.mute?.();
      } else {
        p.unMute?.();
        p.setVolume?.(100);
      }
      p.setPlaybackRate?.(playbackSpeed);
      const state = p.getPlayerState?.();
      if (isPlaying && state !== 1 && state !== 3) {
        p.playVideo?.();
      } else if (!isPlaying && (state === 1 || state === 3)) {
        p.pauseVideo?.();
      }
    } catch {
      // Ignore transient iframe state error
    }
  }, [isPlaying, muted, playbackSpeed]);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    let cancelled = false;
    let pollId: number | null = null;
    readyRef.current = false;

    const hostEl = hostRef.current as unknown as HTMLElement | null;
    if (!hostEl) return;

    controlRef.current = {
      seekTo: (seconds: number) => {
        const target = Math.max(0, seconds);
        desiredSeekRef.current = target;
        if (!readyRef.current || !playerRef.current) return;
        try {
          playerRef.current.seekTo?.(target, true);
        } catch {
          // Ignore seek error
        }
      },
      setPlaying: (playing: boolean) => {
        isPlayingRef.current = playing;
        if (!readyRef.current || !playerRef.current) return;
        try {
          if (mutedRef.current) {
            playerRef.current.mute?.();
          } else {
            playerRef.current.unMute?.();
            playerRef.current.setVolume?.(100);
          }
          if (playing) {
            playerRef.current.playVideo?.();
          } else {
            playerRef.current.pauseVideo?.();
          }
        } catch {
          // Ignore playback state error
        }
      },
      setRate: (rate: number) => {
        speedRef.current = rate;
        if (!readyRef.current || !playerRef.current) return;
        try {
          playerRef.current.setPlaybackRate?.(rate);
        } catch {
          // Ignore rate error
        }
      },
      enterFullscreen: () => {
        try {
          const iframe = playerRef.current?.getIframe?.();
          void iframe?.requestFullscreen?.();
        } catch {
          // Ignore fullscreen error
        }
      },
    };

    const mountNode = document.createElement("div");
    mountNode.style.width = "100%";
    mountNode.style.height = "100%";
    hostEl.innerHTML = "";
    hostEl.appendChild(mountNode);

    void loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled) return;
        const player = new YT.Player(mountNode, {
          videoId,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: isPlayingRef.current ? 1 : 0,
            controls: 1,
            disablekb: 0,
            enablejsapi: 1,
            fs: 1,
            iv_load_policy: 3,
            modestbranding: 1,
            origin: window.location.origin,
            playsinline: 1,
            rel: 0,
            start: Math.floor(Math.max(0, desiredSeekRef.current)),
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              const target = event.target;
              playerRef.current = target;
              readyRef.current = true;
              try {
                const iframe = target.getIframe?.();
                if (iframe) {
                  iframe.style.width = "100%";
                  iframe.style.height = "100%";
                  iframe.style.border = "0";
                  iframe.setAttribute("allowFullScreen", "true");
                  iframe.setAttribute("referrerPolicy", "strict-origin-when-cross-origin");
                }
                if (mutedRef.current) {
                  target.mute?.();
                } else {
                  target.unMute?.();
                  target.setVolume?.(100);
                }
                target.setPlaybackRate?.(speedRef.current);
                if (desiredSeekRef.current > 0.5) {
                  const cur = target.getCurrentTime?.() ?? 0;
                  if (Math.abs(cur - desiredSeekRef.current) > 1.2) {
                    target.seekTo?.(desiredSeekRef.current, true);
                  }
                }
                if (isPlayingRef.current) {
                  target.playVideo?.();
                }
              } catch {
                // Ignore transient init error
              }
              readyCbRef.current?.();

              pollId = window.setInterval(() => {
                if (cancelled || !readyRef.current) return;
                try {
                  const t = target.getCurrentTime?.();
                  const d = target.getDuration?.() ?? 0;
                  if (typeof t === "number" && Number.isFinite(t)) {
                    timeCbRef.current(t, Number.isFinite(d) && d > 0 ? d : 0);
                  }
                } catch {
                  // Ignore polling error
                }
              }, 200);
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const code = event.data;
              if (code === 1) {
                playingCbRef.current?.(true);
              } else if (code === 2 || code === 0) {
                playingCbRef.current?.(false);
              }
              try {
                const t = event.target?.getCurrentTime?.();
                const d = event.target?.getDuration?.() ?? 0;
                if (typeof t === "number" && Number.isFinite(t)) {
                  timeCbRef.current(t, Number.isFinite(d) && d > 0 ? d : 0);
                }
              } catch {
                // Ignore state sync error
              }
            },
            onError: (event) => {
              if (cancelled) return;
              errorCbRef.current?.(`YOUTUBE_EMBED_ERROR_${event.data ?? "UNKNOWN"}`);
            },
          },
        });
        playerRef.current = player;
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "YOUTUBE_EMBED_INIT_FAILED";
        errorCbRef.current?.(msg);
      });

    return () => {
      cancelled = true;
      readyRef.current = false;
      if (pollId !== null) {
        window.clearInterval(pollId);
      }
      try {
        playerRef.current?.destroy?.();
      } catch {
        // Ignore destroy error
      }
      playerRef.current = null;
      if (hostEl) {
        hostEl.innerHTML = "";
      }
      controlRef.current = null;
    };
  }, [controlRef, videoId]);

  if (Platform.OS !== "web") {
    return null;
  }

  return <View ref={hostRef} style={[StyleSheet.absoluteFill, styles.host]} />;
}

const styles = StyleSheet.create({
  host: {
    backgroundColor: "#000000",
    overflow: "hidden",
  },
});
