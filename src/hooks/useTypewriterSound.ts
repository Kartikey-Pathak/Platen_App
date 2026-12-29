import { Asset } from "expo-asset";
import {
  AudioPlayer,
  setAudioModeAsync,
  setIsAudioActiveAsync,
  useAudioPlayer,
} from "expo-audio";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppState, Platform } from "react-native";

const TYPE_SOUND_SOURCE = require("../../assets/type.mp3");
const NEXT_SOUND_SOURCE = require("../../assets/next.mp3");

// didJustFinish is event-driven natively; a high updateInterval avoids idle Android polling wakeups.
const PLAYER_OPTIONS = {
  updateInterval: 10000,
  downloadFirst: true,
  keepAudioSessionActive: false,
} as const;

/** Calibrated output levels for crisp, balanced typewriter acoustics. */
const TYPE_VOLUME = 0.56;
const NEXT_VOLUME = 0.46;

const SILENCE_THRESHOLD = 0.004;
const MAX_LEADING_TRIM_SEC = 0.06;

interface DecodedWebSound {
  buffer: AudioBuffer;
  offset: number;
}

function findFirstAudibleOffsetSeconds(buffer: AudioBuffer): number {
  const sampleRate = buffer.sampleRate;
  const maxSamples = Math.min(
    buffer.length,
    Math.floor(sampleRate * MAX_LEADING_TRIM_SEC)
  );
  const channelCount = buffer.numberOfChannels;

  for (let i = 0; i < maxSamples; i += 1) {
    for (let ch = 0; ch < channelCount; ch += 1) {
      if (Math.abs(buffer.getChannelData(ch)[i]) >= SILENCE_THRESHOLD) {
        return i / sampleRate;
      }
    }
  }
  return 0;
}

async function decodeAssetForWeb(
  ctx: AudioContext,
  sourceModule: number
): Promise<DecodedWebSound | null> {
  const asset = Asset.fromModule(sourceModule);
  if (!asset.uri) {
    await asset.downloadAsync();
  }
  const uri = asset.localUri ?? asset.uri;
  if (!uri) return null;

  const response = await fetch(uri);
  const arrayBuffer = await response.arrayBuffer();
  const buffer = await ctx.decodeAudioData(arrayBuffer);
  return {
    buffer,
    offset: findFirstAudibleOffsetSeconds(buffer),
  };
}

function playFromWebBuffer(
  ctx: AudioContext | null,
  decoded: DecodedWebSound | null,
  volume: number,
  organicVariation: boolean
): boolean {
  if (!ctx || !decoded) return false;
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
  const source = ctx.createBufferSource();
  source.buffer = decoded.buffer;
  if (organicVariation) {
    source.playbackRate.value = 0.988 + Math.random() * 0.024;
  }

  const gainNode = ctx.createGain();
  gainNode.gain.value = organicVariation
    ? volume * (0.94 + Math.random() * 0.08)
    : volume;

  source.connect(gainNode);
  gainNode.connect(ctx.destination);
  source.start(0, decoded.offset);
  return true;
}

function configureNativePlayerVolume(player: AudioPlayer, volume: number): void {
  try {
    player.volume = volume;
  } catch {
    // Ignore transient setup errors before player mounts
  }
}

function playFromNativePool(
  pool: AudioPlayer[],
  indexRef: { current: number },
  rewindingSet: WeakSet<AudioPlayer>,
  volume: number
): void {
  const startIdx = indexRef.current;

  // 1. Prefer an idle player already rewound to 0 for true instant start.
  for (let offset = 0; offset < pool.length; offset += 1) {
    const candidate = pool[(startIdx + offset) % pool.length];
    if (
      !candidate.playing &&
      !rewindingSet.has(candidate) &&
      candidate.currentTime === 0
    ) {
      indexRef.current = (startIdx + offset + 1) % pool.length;
      try {
        candidate.volume = volume;
        candidate.play();
      } catch {
        // Ignore transient playback errors
      }
      return;
    }
  }

  // 2. Otherwise pick an idle player, finish rewinding to 0, then play cleanly.
  for (let offset = 0; offset < pool.length; offset += 1) {
    const candidate = pool[(startIdx + offset) % pool.length];
    if (!candidate.playing) {
      indexRef.current = (startIdx + offset + 1) % pool.length;
      rewindingSet.add(candidate);
      candidate
        .seekTo(0, 0, 0)
        .then(() => {
          candidate.volume = volume;
          candidate.play();
        })
        .catch(() => {})
        .finally(() => {
          rewindingSet.delete(candidate);
        });
      return;
    }
  }

  // 3. All pool slots busy: cleanly recycle the oldest slot after seeking to 0.
  const fallback = pool[startIdx % pool.length];
  indexRef.current = (startIdx + 1) % pool.length;
  rewindingSet.add(fallback);
  try {
    fallback.pause();
  } catch {
    // Ignore
  }
  fallback
    .seekTo(0, 0, 0)
    .then(() => {
      fallback.volume = volume;
      fallback.play();
    })
    .catch(() => {})
    .finally(() => {
      rewindingSet.delete(fallback);
    });
}

/**
 * Zero-latency typewriter sound engine for both `assets/type.mp3` (keystrokes)
 * and `assets/next.mp3` (Enter / next line).
 */
export function useTypewriterSound(enabled = true) {
  const p0 = useAudioPlayer(TYPE_SOUND_SOURCE, PLAYER_OPTIONS);
  const p1 = useAudioPlayer(TYPE_SOUND_SOURCE, PLAYER_OPTIONS);
  const p2 = useAudioPlayer(TYPE_SOUND_SOURCE, PLAYER_OPTIONS);

  const n0 = useAudioPlayer(NEXT_SOUND_SOURCE, PLAYER_OPTIONS);
  const n1 = useAudioPlayer(NEXT_SOUND_SOURCE, PLAYER_OPTIONS);

  const typePool = useMemo(() => [p0, p1, p2], [p0, p1, p2]);
  const nextPool = useMemo(() => [n0, n1], [n0, n1]);

  const typeIndexRef = useRef(0);
  const nextIndexRef = useRef(0);
  const rewindingPlayersRef = useRef<WeakSet<AudioPlayer>>(new WeakSet());

  const webAudioCtxRef = useRef<AudioContext | null>(null);
  const webTypeDecodedRef = useRef<DecodedWebSound | null>(null);
  const webNextDecodedRef = useRef<DecodedWebSound | null>(null);

  // Release native audio focus/session when muted or backgrounded for zero background drain
  useEffect(() => {
    if (Platform.OS === "web") return;

    const pauseAllAndRelease = () => {
      [...typePool, ...nextPool].forEach((player) => {
        try {
          if (player.playing) {
            player.pause();
          }
        } catch {
          // Ignore transient pause errors
        }
      });
      setIsAudioActiveAsync(false).catch(() => {});
    };

    const activateAudio = () => {
      setIsAudioActiveAsync(true)
        .then(() =>
          setAudioModeAsync({
            playsInSilentMode: true,
            shouldPlayInBackground: false,
            interruptionMode: "mixWithOthers",
          })
        )
        .catch(() => {});
    };

    if (enabled && AppState.currentState === "active") {
      activateAudio();
    } else {
      pauseAllAndRelease();
    }

    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        pauseAllAndRelease();
      } else if (enabled) {
        activateAudio();
      }
    });

    return () => {
      sub.remove();
    };
  }, [enabled, typePool, nextPool]);

  // Release audio session cleanly on unmount
  useEffect(() => {
    if (Platform.OS === "web") return;
    return () => {
      setIsAudioActiveAsync(false).catch(() => {});
    };
  }, []);

  // Apply calibrated volumes and pre-rewind native players immediately upon finishing
  useEffect(() => {
    if (Platform.OS === "web") return;
    typePool.forEach((player) => configureNativePlayerVolume(player, TYPE_VOLUME));
    nextPool.forEach((player) => configureNativePlayerVolume(player, NEXT_VOLUME));

    const rewindingSet = rewindingPlayersRef.current;
    const allPlayers = [...typePool, ...nextPool];
    const subscriptions = allPlayers.map((player) =>
      player.addListener("playbackStatusUpdate", (status) => {
        if (status.didJustFinish) {
          player.pause();
          rewindingSet.add(player);
          player
            .seekTo(0, 0, 0)
            .catch(() => {})
            .finally(() => {
              rewindingSet.delete(player);
            });
        }
      })
    );

    return () => {
      subscriptions.forEach((sub) => sub.remove());
    };
  }, [typePool, nextPool]);

  // Preload and decode both Web Audio buffers once on Web
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    let active = true;

    async function prepareWebAudio() {
      try {
        const WebCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (!WebCtx) return;

        const ctx = new WebCtx();
        webAudioCtxRef.current = ctx;

        const [typeDecoded, nextDecoded] = await Promise.all([
          decodeAssetForWeb(ctx, TYPE_SOUND_SOURCE),
          decodeAssetForWeb(ctx, NEXT_SOUND_SOURCE),
        ]);
        if (!active) return;

        webTypeDecodedRef.current = typeDecoded;
        webNextDecodedRef.current = nextDecoded;
      } catch {
        // Fallback to expo-audio pools if Web Audio decode fails
      }
    }

    prepareWebAudio();

    return () => {
      active = false;
      const ctx = webAudioCtxRef.current;
      webAudioCtxRef.current = null;
      ctx?.close().catch(() => {});
    };
  }, []);

  const playTypeSound = useCallback(() => {
    if (!enabled) return;
    if (
      Platform.OS === "web" &&
      playFromWebBuffer(
        webAudioCtxRef.current,
        webTypeDecodedRef.current,
        TYPE_VOLUME,
        true
      )
    ) {
      return;
    }
    playFromNativePool(
      typePool,
      typeIndexRef,
      rewindingPlayersRef.current,
      TYPE_VOLUME
    );
  }, [enabled, typePool]);

  const playNextLineSound = useCallback(() => {
    if (!enabled) return;
    if (
      Platform.OS === "web" &&
      playFromWebBuffer(
        webAudioCtxRef.current,
        webNextDecodedRef.current,
        NEXT_VOLUME,
        false
      )
    ) {
      return;
    }
    playFromNativePool(
      nextPool,
      nextIndexRef,
      rewindingPlayersRef.current,
      NEXT_VOLUME
    );
  }, [enabled, nextPool]);

  return { playTypeSound, playNextLineSound };
}
