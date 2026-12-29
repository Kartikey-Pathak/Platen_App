import React, {
  ComponentRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  GestureResponderEvent,
  Keyboard,
  LayoutChangeEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputContentSizeChangeEvent,
  TextInputKeyPressEvent,
  TextInputSelectionChangeEvent,
  View,
} from "react-native";
import {
  GestureDetector,
  useNativeGesture,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  KeyboardState,
  SharedValue,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { Image } from "expo-image";
import Svg, {
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { LampSettings } from "@/types/note";
import { useTypewriterSound } from "@/hooks/useTypewriterSound";
import {
  computeCursorLayout,
  FALLBACK_MONO_FONT,
  getTextIndexAtLineCol,
  inferNextCursorIndex,
  splitVisualLines,
  triggerDragHaptic,
  triggerKeystrokeHaptic,
  TYPEWRITER_FONT_BOLD,
} from "@/utils/typewriter";

export type PlatenStageMode = "onboarding" | "home" | "editor";

interface PlatenPaperStageProps {
  value: string;
  onChangeText: (text: string) => void;
  lamp: LampSettings;
  fontLoaded: boolean;
  topInsetPadding?: number;
  bottomReservedHeight?: number;
  onFocusChange?: (focused: boolean) => void;
  keyboardHeightSV?: SharedValue<number>;
  keyboardStateSV?: SharedValue<KeyboardState>;
  stageMode?: PlatenStageMode;
  noteKey?: string;
  homeContent?: React.ReactNode;
  onSwipeBack?: () => void;
  previewMode?: boolean;
  previewFocused?: boolean;
}

interface BentLineProps {
  line: string;
  lineIndex: number;
  isPlaceholder: boolean;
  fontFamily: string | undefined;
  scrollYSV: SharedValue<number>;
  scrollTopPadSV: SharedValue<number>;
  paperBottomSV: SharedValue<number>;
  maxTopYSV: SharedValue<number>;
  stageWidthSV: SharedValue<number>;
  foldProgress: SharedValue<number>;
}

const AnimatedPath = Animated.createAnimatedComponent(Path);

const FONT_SIZE = 16;
const LINE_HEIGHT = 24;
const TEXT_HORIZONTAL_PADDING = 44;
const PLATEN_HEIGHT = 54;
const PAPER_OVERLAP_INTO_PLATEN = 18;
/** Keeps typing baseline 4px above the T-hammer (top at paperBottom - 28). */
const ACTIVE_LINE_BOTTOM_OFFSET = 35;
const BG_VOID = "#171715";
const PAPER_TONE = "#443E35";
const PAPER_TEXTURE_SOURCE = require("../../assets/paper-texture.jpg");
const PENDING_KEY_TTL_MS = 260;
const MIN_TYPE_SOUND_GAP_MS = 18;
const MIN_NEXT_SOUND_GAP_MS = 45;

function getIntensityFactor(intensity: LampSettings["intensity"]): number {
  switch (intensity) {
    case "low":
      return 0.64;
    case "med":
      return 0.86;
    case "high":
      return 1.06;
  }
}

/**
 * Morphs seamlessly from full-bleed rectangle (fold=0) to a top-bent sheet
 * with a clean horizontal rounded top edge and subtle perspective shoulders (fold=1).
 */
function buildBentPaperPathWorklet(
  w: number,
  h: number,
  fold: number,
  maxTopY: number
): string {
  "worklet";
  const f = Math.max(0, Math.min(1, fold));
  const topY = f * maxTopY;
  const topInset = f * Math.min(36, w * 0.09);
  const cornerR = f * 18;
  const shoulderY = h * 0.68;
  const ctrlOffset = (shoulderY - topY) * 0.48;

  return (
    `M 0 ${h} ` +
    `L 0 ${shoulderY} ` +
    `C 0 ${shoulderY - ctrlOffset}, ${topInset * 0.35} ${topY + cornerR * 1.45}, ${topInset} ${topY + cornerR} ` +
    `Q ${topInset} ${topY} ${topInset + cornerR} ${topY} ` +
    `L ${w - topInset - cornerR} ${topY} ` +
    `Q ${w - topInset} ${topY} ${w - topInset} ${topY + cornerR} ` +
    `C ${w - topInset * 0.35} ${topY + cornerR * 1.45}, ${w} ${shoulderY - ctrlOffset}, ${w} ${shoulderY} ` +
    `L ${w} ${h} Z`
  );
}

const BentLine = React.memo(function BentLine({
  line,
  lineIndex,
  isPlaceholder,
  fontFamily,
  scrollYSV,
  scrollTopPadSV,
  paperBottomSV,
  maxTopYSV,
  stageWidthSV,
  foldProgress,
}: BentLineProps) {
  const animatedLineStyle = useAnimatedStyle(() => {
    const f = foldProgress.get();
    if (f <= 0.005) {
      return {
        opacity: 1,
        transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }],
      };
    }

    const pBottom = paperBottomSV.get();
    const sWidth = stageWidthSV.get();
    if (pBottom <= 0 || sWidth <= 0) {
      return {
        opacity: 1,
        transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }],
      };
    }

    const screenY =
      scrollTopPadSV.get() +
      lineIndex * LINE_HEIGHT +
      LINE_HEIGHT * 0.5 -
      scrollYSV.get();
    if (screenY > pBottom + LINE_HEIGHT * 2 || screenY < -LINE_HEIGHT * 2) {
      return {
        opacity: 0,
        transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }],
      };
    }

    const shoulderY = pBottom * 0.68;
    const topY = f * maxTopYSV.get();
    const bendSpan = Math.max(24, shoulderY - topY);

    const rawT = (shoulderY - screenY) / bendSpan;
    if (rawT <= 0) {
      return {
        opacity: 1,
        transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }],
      };
    }

    const t = Math.min(1.25, rawT);
    const eased = t <= 1 ? t * t * (1.35 - 0.35 * t) : t;
    const topInset = f * Math.min(36, sWidth * 0.09);
    const minScaleX = Math.max(0.74, (sWidth - 2 * topInset) / sWidth);

    const scaleX = 1 - Math.min(1, eased) * (1 - minScaleX);
    const scaleY = 1 - Math.min(1, eased) * 0.44;
    const translateY = eased * eased * 14;
    const opacity =
      t >= 1.08 ? 0 : Math.max(0.24, 1 - Math.min(1, t) * 0.64);

    return {
      opacity,
      transform: [{ translateY }, { scaleX }, { scaleY }],
    };
  });

  return (
    <Animated.View pointerEvents="none" style={[styles.bentLineRow, animatedLineStyle]}>
      <Text
        numberOfLines={1}
        ellipsizeMode="clip"
        style={[
          styles.bentLineText,
          { fontFamily },
          isPlaceholder && styles.placeholderLineText,
        ]}
      >
        {line.length > 0 ? line : " "}
      </Text>
    </Animated.View>
  );
});

const MemoBackdropPaper = React.memo(function MemoBackdropPaper({
  width,
  height,
}: {
  width: number;
  height: number;
}) {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Image
        source={PAPER_TEXTURE_SOURCE}
        contentFit="cover"
        transition={0}
        style={[styles.paperTextureImage, { opacity: 0.92 }]}
      />
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient
            id="fullDeskVignette"
            x1="0"
            y1="0"
            x2="0"
            y2={height}
            gradientUnits="userSpaceOnUse"
          >
            <Stop offset="0%" stopColor="#2A251F" stopOpacity={0.34} />
            <Stop offset="24%" stopColor="#352F27" stopOpacity={0.2} />
            <Stop offset="48%" stopColor={PAPER_TONE} stopOpacity={0.08} />
            <Stop offset="76%" stopColor="#332D25" stopOpacity={0.24} />
            <Stop offset="100%" stopColor="#24201A" stopOpacity={0.42} />
          </LinearGradient>
        </Defs>
        <Rect
          x={0}
          y={0}
          width={width}
          height={height}
          fill="url(#fullDeskVignette)"
        />
      </Svg>
    </View>
  );
});

const MemoLampSvg = React.memo(function MemoLampSvg({
  lampW,
  lampCanvasH,
  lampCx,
  lampOriginY,
  stageWidth,
  intensity,
  spread,
  reach,
}: {
  lampW: number;
  lampCanvasH: number;
  lampCx: number;
  lampOriginY: number;
  stageWidth: number;
  intensity: LampSettings["intensity"];
  spread: number;
  reach: number;
}) {
  const intensityFactor = getIntensityFactor(intensity);
  const reachScale = reach / 210;
  const halfAngleRad = Math.min(
    Math.PI * 0.44,
    Math.max(0.28, ((spread / 2) * Math.PI) / 180)
  );
  const sinA = Math.sin(halfAngleRad);
  const cosA = Math.cos(halfAngleRad);
  const feather = 86;
  const apexOffset = 16;
  const oy = lampCanvasH - 14;

  const rOriginX = lampCx + apexOffset;
  const rS = { x: rOriginX - cosA * 10, y: oy - sinA * 10 };
  const rE = { x: rOriginX + cosA * feather, y: oy + sinA * feather };

  const lOriginX = lampCx - apexOffset;
  const lS = { x: lOriginX + cosA * 10, y: oy - sinA * 10 };
  const lE = { x: lOriginX - cosA * feather, y: oy + sinA * feather };

  return (
    <Svg width={lampW} height={lampCanvasH}>
      <Defs>
        {/* Multi-stop smooth falloff eliminates 8-bit Skia banding on Android */}
        <RadialGradient
          id="lampRadialBloom"
          cx={lampCx}
          cy={lampOriginY - 12}
          rx={Math.max(240, stageWidth * 0.7 * reachScale)}
          ry={Math.max(230, lampCanvasH * 0.96 * reachScale)}
          gradientUnits="userSpaceOnUse"
        >
          <Stop
            offset="0%"
            stopColor="#FFF7DF"
            stopOpacity={Math.min(0.88, 0.84 * intensityFactor)}
          />
          <Stop
            offset="9%"
            stopColor="#FDF1CB"
            stopOpacity={Math.min(0.83, 0.78 * intensityFactor)}
          />
          <Stop
            offset="18%"
            stopColor="#F5E1AE"
            stopOpacity={Math.min(0.76, 0.69 * intensityFactor)}
          />
          <Stop
            offset="28%"
            stopColor="#E5CA90"
            stopOpacity={Math.min(0.66, 0.58 * intensityFactor)}
          />
          <Stop
            offset="40%"
            stopColor="#CCB079"
            stopOpacity={Math.min(0.54, 0.45 * intensityFactor)}
          />
          <Stop
            offset="52%"
            stopColor="#AD9466"
            stopOpacity={Math.min(0.42, 0.33 * intensityFactor)}
          />
          <Stop
            offset="65%"
            stopColor="#8B7652"
            stopOpacity={Math.min(0.3, 0.22 * intensityFactor)}
          />
          <Stop
            offset="78%"
            stopColor="#6B5B42"
            stopOpacity={Math.min(0.18, 0.12 * intensityFactor)}
          />
          <Stop
            offset="90%"
            stopColor="#514637"
            stopOpacity={Math.min(0.08, 0.04 * intensityFactor)}
          />
          <Stop offset="100%" stopColor={PAPER_TONE} stopOpacity="0" />
        </RadialGradient>

        <LinearGradient
          id="leftVShadow"
          x1={lS.x}
          y1={lS.y}
          x2={lE.x}
          y2={lE.y}
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#26241F" stopOpacity="0" />
          <Stop offset="18%" stopColor="#26241F" stopOpacity="0.1" />
          <Stop offset="38%" stopColor="#26241F" stopOpacity="0.28" />
          <Stop offset="58%" stopColor="#26241F" stopOpacity="0.5" />
          <Stop offset="78%" stopColor="#26241F" stopOpacity="0.69" />
          <Stop offset="100%" stopColor="#26241F" stopOpacity="0.82" />
        </LinearGradient>

        <LinearGradient
          id="rightVShadow"
          x1={rS.x}
          y1={rS.y}
          x2={rE.x}
          y2={rE.y}
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#26241F" stopOpacity="0" />
          <Stop offset="18%" stopColor="#26241F" stopOpacity="0.1" />
          <Stop offset="38%" stopColor="#26241F" stopOpacity="0.28" />
          <Stop offset="58%" stopColor="#26241F" stopOpacity="0.5" />
          <Stop offset="78%" stopColor="#26241F" stopOpacity="0.69" />
          <Stop offset="100%" stopColor="#26241F" stopOpacity="0.82" />
        </LinearGradient>

        <RadialGradient
          id="typingCoreGlow"
          cx={lampCx}
          cy={lampOriginY - 10}
          r={76}
          gradientUnits="userSpaceOnUse"
        >
          <Stop
            offset="0%"
            stopColor="#FFF9E8"
            stopOpacity={Math.min(0.9, 0.74 * intensityFactor)}
          />
          <Stop
            offset="20%"
            stopColor="#FDF3D4"
            stopOpacity={Math.min(0.76, 0.6 * intensityFactor)}
          />
          <Stop
            offset="42%"
            stopColor="#FAEBBE"
            stopOpacity={Math.min(0.56, 0.42 * intensityFactor)}
          />
          <Stop
            offset="64%"
            stopColor="#F5E1B0"
            stopOpacity={Math.min(0.32, 0.22 * intensityFactor)}
          />
          <Stop
            offset="84%"
            stopColor="#F5E1B0"
            stopOpacity={Math.min(0.12, 0.08 * intensityFactor)}
          />
          <Stop offset="100%" stopColor="#F5E1B0" stopOpacity="0" />
        </RadialGradient>
      </Defs>

      <Rect
        x={0}
        y={0}
        width={lampW}
        height={lampCanvasH}
        fill="url(#lampRadialBloom)"
      />
      <Rect
        x={0}
        y={0}
        width={lampCx}
        height={lampCanvasH}
        fill="url(#leftVShadow)"
      />
      <Rect
        x={lampCx}
        y={0}
        width={lampW - lampCx}
        height={lampCanvasH}
        fill="url(#rightVShadow)"
      />
      <Rect
        x={0}
        y={0}
        width={lampW}
        height={lampCanvasH}
        fill="url(#typingCoreGlow)"
      />
    </Svg>
  );
});

const MemoFlareSvg = React.memo(function MemoFlareSvg() {
  return (
    <Svg width={108} height={84}>
      <Defs>
        <RadialGradient
          id="flareGrad"
          cx="54"
          cy="42"
          rx="54"
          ry="42"
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#FFF8E2" stopOpacity="0.8" />
          <Stop offset="60%" stopColor="#F4DEA8" stopOpacity="0.25" />
          <Stop offset="100%" stopColor="#F4DEA8" stopOpacity="0" />
        </RadialGradient>
      </Defs>
      <Rect x={0} y={0} width={108} height={84} fill="url(#flareGrad)" />
    </Svg>
  );
});

const MemoPlatenRollerSvg = React.memo(function MemoPlatenRollerSvg({
  stageWidth,
}: {
  stageWidth: number;
}) {
  return (
    <Svg pointerEvents="none" width={stageWidth} height={PLATEN_HEIGHT}>
      <Defs>
        <LinearGradient
          id="rollerMetal"
          x1="0"
          y1="14"
          x2="0"
          y2="34"
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset="0%" stopColor="#1D1C19" />
          <Stop offset="26%" stopColor="#43413B" />
          <Stop offset="58%" stopColor="#1D1C19" />
          <Stop offset="100%" stopColor="#0D0D0C" />
        </LinearGradient>
      </Defs>

      <Rect x={0} y={15} width={stageWidth} height={18} fill="url(#rollerMetal)" />
      <Rect
        x={0}
        y={15}
        width={stageWidth}
        height={1}
        fill="rgba(255, 240, 200, 0.14)"
      />
      <Rect x={8} y={12} width={16} height={24} rx={3} fill="#141413" />
      <Rect
        x={stageWidth - 24}
        y={12}
        width={16}
        height={24}
        rx={3}
        fill="#141413"
      />
    </Svg>
  );
});

export function PlatenPaperStage({
  value,
  onChangeText,
  lamp,
  fontLoaded,
  topInsetPadding = 64,
  bottomReservedHeight = 72,
  onFocusChange,
  keyboardHeightSV,
  keyboardStateSV,
  stageMode,
  noteKey = "default",
  homeContent,
  onSwipeBack,
  previewMode = false,
  previewFocused = false,
}: PlatenPaperStageProps) {
  const resolvedMode: PlatenStageMode =
    stageMode ?? (previewMode ? "onboarding" : "editor");
  const isHomeMode = resolvedMode === "home";
  const isOnboardingMode = resolvedMode === "onboarding";
  const isEditorMode = resolvedMode === "editor";

  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const prevValueRef = useRef<{ key: string; text: string }>({
    key: noteKey,
    text: value,
  });
  const prevPreviewRef = useRef<{ mode: PlatenStageMode; len: number }>({
    mode: resolvedMode,
    len: value.length,
  });
  const lastSoundAtRef = useRef<number>(0);
  const lastNextSoundAtRef = useRef<number>(0);
  const pendingKeySoundRef = useRef<{
    typeCount: number;
    enterCount: number;
    updatedAt: number;
  }>({ typeCount: 0, enterCount: 0, updatedAt: 0 });
  const lastEditTimeRef = useRef<number>(0);
  const lastInferredCursorRef = useRef<number>(value.length);
  const pendingTapFocusRef = useRef<{
    index: number;
    line: number;
    at: number;
  }>({ index: -1, line: 0, at: 0 });
  const isFocusedRef = useRef<boolean>(false);
  const allowFocusRef = useRef<boolean>(false);
  const didDragRef = useRef<boolean>(false);
  const isMomentumRef = useRef<boolean>(false);
  const touchStartedInMomentumRef = useRef<boolean>(false);
  const lastDragEventAtRef = useRef<number>(0);
  const activeScrollLineRef = useRef<number>(0);

  const [stageSize, setStageSize] = useState({
    width: 0,
    height: 0,
    maxHeight: 0,
  });
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [lastKnownKbHeight, setLastKnownKbHeight] = useState(0);
  const [estimatePendingKb, setEstimatePendingKb] = useState(false);
  const hasInitializedBottomRef = useRef(false);
  const fallbackKbHeightSV = useSharedValue(0);
  const fallbackKbStateSV = useSharedValue<KeyboardState>(KeyboardState.UNKNOWN);
  const activeKbHeightSV = keyboardHeightSV ?? fallbackKbHeightSV;
  const activeKbStateSV = keyboardStateSV ?? fallbackKbStateSV;
  const [measuredCharWidth, setMeasuredCharWidth] = useState(FONT_SIZE * 0.6);
  const [measuredHeightState, setMeasuredHeightState] = useState({
    key: noteKey,
    height: 0,
  });
  const [cursorState, setCursorState] = useState({
    key: noteKey,
    index: value.length,
  });
  const [isFocused, setIsFocused] = useState(false);

  const measuredContentHeight =
    measuredHeightState.key === noteKey ? measuredHeightState.height : 0;
  const cursorIndex =
    cursorState.key === noteKey ? cursorState.index : value.length;

  const setCursorIndex = useCallback(
    (nextIndex: number) => {
      setCursorState({ key: noteKey, index: nextIndex });
    },
    [noteKey]
  );

  const setMeasuredContentHeight = useCallback(
    (nextHeight: number) => {
      setMeasuredHeightState({ key: noteKey, height: nextHeight });
    },
    [noteKey]
  );

  const { playTypeSound, playNextLineSound } = useTypewriterSound(
    lamp.soundEnabled && !isHomeMode
  );

  const foldProgress = useSharedValue(0);
  const lampDimProgress = useSharedValue(isHomeMode ? 0.42 : 1);
  const homeSheetProgress = useSharedValue(isHomeMode ? 1 : 0);
  const pageSheetProgress = useSharedValue(isHomeMode ? 0 : 1);
  const scrollYSV = useSharedValue(0);
  const touchStartScrollYSV = useSharedValue(0);
  const didScrollMovedSV = useSharedValue(false);
  const scrollTopPadSV = useSharedValue(200);
  const paperBottomSV = useSharedValue(300);
  const maxTopYSV = useSharedValue(80);
  const stageWidthSV = useSharedValue(390);
  const carriageX = useSharedValue(TEXT_HORIZONTAL_PADDING + 4);
  const isScrubbingCarriage = useSharedValue(false);
  const dragStartCarriageX = useSharedValue(TEXT_HORIZONTAL_PADDING + 4);
  const lastDragTick = useSharedValue(0);
  const minCarriageXSV = useSharedValue(TEXT_HORIZONTAL_PADDING + 4);
  const maxCarriageXSV = useSharedValue(TEXT_HORIZONTAL_PADDING + 4);
  const stepSizeSV = useSharedValue(10);
  const hapticsEnabledSV = useSharedValue(lamp.hapticsEnabled);
  const hammerOffsetY = useSharedValue(0);
  const hammerBounceScale = useSharedValue(1);
  const keystrokeFlare = useSharedValue(0);
  const backDragX = useSharedValue(0);
  const backSwipeArmedSV = useSharedValue(false);

  const triggerHammerBounce = useCallback(() => {
    hammerOffsetY.set(
      withSequence(
        withTiming(-7.5, { duration: 38, easing: Easing.out(Easing.quad) }),
        withSpring(0, { damping: 8, stiffness: 460, mass: 0.48 })
      )
    );
    hammerBounceScale.set(
      withSequence(
        withTiming(1.14, { duration: 38, easing: Easing.out(Easing.quad) }),
        withSpring(1, { damping: 9, stiffness: 440, mass: 0.45 })
      )
    );
    keystrokeFlare.set(
      withSequence(
        withTiming(1, { duration: 45 }),
        withTiming(0, { duration: 150 })
      )
    );
  }, [hammerBounceScale, hammerOffsetY, keystrokeFlare]);

  const osShrankBy = Math.max(0, stageSize.maxHeight - stageSize.height);
  const rawKbForPaper =
    keyboardHeight > 0
      ? keyboardHeight
      : isEditorMode && isFocused && estimatePendingKb
        ? lastKnownKbHeight > 80
          ? lastKnownKbHeight
          : Math.round(stageSize.maxHeight * 0.35)
        : 0;
  const effectiveKeyboardOverlap = Math.max(0, rawKbForPaper - osShrankBy);

  const restPaperBottom = isEditorMode
    ? Math.max(230, Math.round(stageSize.height * 0.52))
    : Math.max(240, Math.round(stageSize.height * 0.6));
  const activePaperBottom = Math.max(
    180,
    Math.min(
      stageSize.height -
        effectiveKeyboardOverlap -
        bottomReservedHeight -
        (PLATEN_HEIGHT - PAPER_OVERLAP_INTO_PLATEN),
      Math.max(240, stageSize.height * 0.72)
    )
  );
  const effectiveFocused = isEditorMode
    ? isFocused
    : isOnboardingMode
      ? previewFocused
      : false;
  const paperBottom =
    isEditorMode && isFocused ? activePaperBottom : restPaperBottom;
  const maxTopY = Math.min(112, Math.max(64, paperBottom * 0.25));

  const scrollTopPad = Math.max(
    topInsetPadding,
    paperBottom - LINE_HEIGHT - ACTIVE_LINE_BOTTOM_OFFSET
  );
  const scrollBottomPad = Math.max(
    ACTIVE_LINE_BOTTOM_OFFSET + 6,
    stageSize.height - paperBottom + ACTIVE_LINE_BOTTOM_OFFSET + 6
  );

  useEffect(() => {
    scrollTopPadSV.set(scrollTopPad);
    maxTopYSV.set(maxTopY);
    stageWidthSV.set(stageSize.width);
  }, [
    scrollTopPad,
    maxTopY,
    stageSize.width,
    scrollTopPadSV,
    maxTopYSV,
    stageWidthSV,
  ]);

  useEffect(() => {
    if (stageSize.height <= 0 || paperBottom <= 0) return;
    if (!hasInitializedBottomRef.current) {
      hasInitializedBottomRef.current = true;
      paperBottomSV.set(paperBottom);
      return;
    }
    paperBottomSV.set(
      withTiming(paperBottom, {
        duration: 260,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
      })
    );
  }, [stageSize.height, paperBottom, paperBottomSV]);

  useEffect(() => {
    const targetFold = effectiveFocused ? 1 : 0;
    foldProgress.set(
      withTiming(targetFold, {
        duration: 400,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
      })
    );
  }, [effectiveFocused, foldProgress]);

  useEffect(() => {
    const ease = Easing.bezier(0.22, 1, 0.36, 1);
    lampDimProgress.set(
      withTiming(isHomeMode ? 0.44 : 1, { duration: 380, easing: ease })
    );
    if (isHomeMode) {
      const alreadyExited = pageSheetProgress.get() < 0.05;
      pageSheetProgress.set(withTiming(0, { duration: 240, easing: ease }));
      homeSheetProgress.set(
        alreadyExited
          ? withTiming(1, { duration: 220, easing: ease })
          : withDelay(140, withTiming(1, { duration: 360, easing: ease }))
      );
    } else {
      backDragX.set(0);
      homeSheetProgress.set(withTiming(0, { duration: 200, easing: ease }));
      pageSheetProgress.set(
        withDelay(90, withTiming(1, { duration: 320, easing: ease }))
      );
    }
  }, [isHomeMode, lampDimProgress, homeSheetProgress, pageSheetProgress, backDragX]);

  useEffect(() => {
    if (isEditorMode) {
      requestAnimationFrame(() => {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
      });
    }
  }, [noteKey, isEditorMode]);

  useEffect(() => {
    if (!isOnboardingMode) {
      prevPreviewRef.current = { mode: resolvedMode, len: 0 };
      return;
    }
    const prevLen =
      prevPreviewRef.current.mode === resolvedMode
        ? prevPreviewRef.current.len
        : 0;
    prevPreviewRef.current = { mode: resolvedMode, len: value.length };

    if (value.length > prevLen) {
      const added = value.slice(prevLen);
      const isNewline = added.includes("\n");
      if (isNewline) {
        playNextLineSound();
      } else {
        playTypeSound();
      }
      triggerKeystrokeHaptic(lamp.hapticsEnabled, isNewline);
      triggerHammerBounce();
    }
  }, [
    isOnboardingMode,
    resolvedMode,
    value,
    lamp.hapticsEnabled,
    playNextLineSound,
    playTypeSound,
    triggerHammerBounce,
  ]);

  const textAreaWidth = Math.max(
    120,
    stageSize.width - TEXT_HORIZONTAL_PADDING * 2
  );
  const maxCols = Math.max(
    12,
    Math.floor((textAreaWidth - 2) / measuredCharWidth)
  );

  const safeCursorIndex = isOnboardingMode
    ? value.length
    : Math.min(cursorIndex, value.length);

  const cursorLayout = useMemo(
    () => computeCursorLayout(value, safeCursorIndex, maxCols),
    [value, safeCursorIndex, maxCols]
  );

  const visualLines = useMemo(
    () => splitVisualLines(value, maxCols),
    [value, maxCols]
  );

  const minCarriageX = TEXT_HORIZONTAL_PADDING + 4;
  const maxCarriageX = Math.max(
    minCarriageX,
    stageSize.width - TEXT_HORIZONTAL_PADDING - 4
  );
  const stepSize = Math.max(10, measuredCharWidth);

  useEffect(() => {
    minCarriageXSV.set(minCarriageX);
    maxCarriageXSV.set(maxCarriageX);
    stepSizeSV.set(stepSize);
    hapticsEnabledSV.set(lamp.hapticsEnabled);
  }, [
    minCarriageX,
    maxCarriageX,
    stepSize,
    lamp.hapticsEnabled,
    minCarriageXSV,
    maxCarriageXSV,
    stepSizeSV,
    hapticsEnabledSV,
  ]);

  const targetCarriageX = useMemo(() => {
    if (stageSize.width <= 0) return TEXT_HORIZONTAL_PADDING + 4;
    if (isHomeMode) {
      return stageSize.width / 2;
    }
    const rawX = TEXT_HORIZONTAL_PADDING + cursorLayout.col * measuredCharWidth;
    return Math.min(maxCarriageX, Math.max(minCarriageX, rawX));
  }, [
    isHomeMode,
    cursorLayout.col,
    measuredCharWidth,
    stageSize.width,
    minCarriageX,
    maxCarriageX,
  ]);

  useEffect(() => {
    if (isScrubbingCarriage.get()) return;
    carriageX.set(
      withSpring(targetCarriageX, {
        damping: 22,
        stiffness: 320,
        mass: 0.45,
      })
    );
  }, [targetCarriageX, carriageX, isScrubbingCarriage]);

  const measuredLines =
    measuredContentHeight > 0
      ? Math.max(1, Math.round(measuredContentHeight / LINE_HEIGHT))
      : cursorLayout.totalVisualLines;
  const isAtEnd = safeCursorIndex >= value.length;
  const activeScrollLine = isAtEnd
    ? Math.max(cursorLayout.visualLine, measuredLines - 1)
    : cursorLayout.visualLine;

  const computedTextHeight = Math.max(
    LINE_HEIGHT,
    cursorLayout.totalVisualLines * LINE_HEIGHT,
    measuredContentHeight
  );

  const paperBottomRef = useRef(0);
  useEffect(() => {
    paperBottomRef.current = paperBottom;
    isFocusedRef.current = isFocused;
    activeScrollLineRef.current = activeScrollLine;
  }, [paperBottom, isFocused, activeScrollLine]);

  const scrollToActiveLine = useCallback((line: number) => {
    if (paperBottomRef.current <= 0) return;
    const targetY = Math.max(0, line * LINE_HEIGHT);
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ y: targetY, animated: true });
    });
  }, []);

  useEffect(() => {
    if (!isEditorMode || !isFocused || keyboardHeight > 0) return;
    const timer = setTimeout(() => {
      setEstimatePendingKb(false);
    }, 550);
    return () => clearTimeout(timer);
  }, [isEditorMode, isFocused, keyboardHeight]);

  const syncSettledKeyboardHeight = useCallback(
    (nextH: number) => {
      if (nextH > 80) {
        setLastKnownKbHeight((prev) => (Math.abs(prev - nextH) > 2 ? nextH : prev));
      }
      if (nextH > 0) {
        setEstimatePendingKb(false);
      }
      setKeyboardHeight((prev) => (Math.abs(prev - nextH) > 2 ? nextH : prev));
      if (nextH > 0 && isFocusedRef.current) {
        scrollToActiveLine(activeScrollLineRef.current);
      }
    },
    [scrollToActiveLine]
  );

  const handleAnimatedKeyboardClosed = useCallback(() => {
    setEstimatePendingKb(false);
    setKeyboardHeight(0);
    if (Platform.OS === "android" && isFocusedRef.current) {
      allowFocusRef.current = false;
      inputRef.current?.blur();
      setIsFocused(false);
      onFocusChange?.(false);
    }
  }, [onFocusChange]);

  useAnimatedReaction(
    () => ({
      state: activeKbStateSV.value,
      height: Math.round(activeKbHeightSV.value),
    }),
    (curr, prev) => {
      if (curr.state === KeyboardState.OPEN && curr.height > 0) {
        if (
          !prev ||
          prev.state !== KeyboardState.OPEN ||
          Math.abs(prev.height - curr.height) > 2
        ) {
          scheduleOnRN(syncSettledKeyboardHeight, curr.height);
        }
      } else if (
        curr.state === KeyboardState.CLOSED &&
        prev != null &&
        prev.state !== KeyboardState.CLOSED &&
        prev.state !== KeyboardState.UNKNOWN
      ) {
        scheduleOnRN(handleAnimatedKeyboardClosed);
      }
    }
  );

  useEffect(() => {
    if (keyboardHeightSV) return;
    const showEvt =
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt =
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const subShow = Keyboard.addListener(showEvt, (event) => {
      const nextH = event.endCoordinates?.height ?? 0;
      if (nextH > 80) {
        setLastKnownKbHeight((prev) => (Math.abs(prev - nextH) > 2 ? nextH : prev));
      }
      if (nextH > 0) {
        setEstimatePendingKb(false);
      }
      setKeyboardHeight(nextH);
      if (isFocusedRef.current) {
        scrollToActiveLine(activeScrollLineRef.current);
      }
    });
    const subHide = Keyboard.addListener(hideEvt, () => {
      setKeyboardHeight(0);
      if (Platform.OS === "android" && isFocusedRef.current) {
        allowFocusRef.current = false;
        inputRef.current?.blur();
        setIsFocused(false);
        onFocusChange?.(false);
      }
    });

    return () => {
      subShow.remove();
      subHide.remove();
    };
  }, [keyboardHeightSV, onFocusChange, scrollToActiveLine]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subHide = Keyboard.addListener("keyboardDidHide", () => {
      handleAnimatedKeyboardClosed();
    });
    return () => subHide.remove();
  }, [handleAnimatedKeyboardClosed]);

  useEffect(() => {
    if (!isFocused || keyboardHeight <= 0 || paperBottom <= 0) return;
    scrollToActiveLine(activeScrollLineRef.current);
  }, [isFocused, keyboardHeight, paperBottom, scrollToActiveLine]);

  const handleScrollViewContentSizeChange = useCallback(() => {
    if (!isFocusedRef.current || paperBottomRef.current <= 0) return;
    const targetY = Math.max(0, activeScrollLineRef.current * LINE_HEIGHT);
    scrollRef.current?.scrollTo({ y: targetY, animated: true });
  }, []);

  const dismissOnDrag = useCallback(() => {
    allowFocusRef.current = false;
    didDragRef.current = true;
    lastDragEventAtRef.current = Date.now();
    inputRef.current?.blur();
    setIsFocused(false);
    onFocusChange?.(false);
    Keyboard.dismiss();
  }, [onFocusChange]);

  const markDragEnded = useCallback(() => {
    lastDragEventAtRef.current = Date.now();
  }, []);

  const markMomentumStart = useCallback(() => {
    isMomentumRef.current = true;
  }, []);

  const markMomentumEnd = useCallback(() => {
    isMomentumRef.current = false;
    lastDragEventAtRef.current = Date.now();
  }, []);

  const handleScrollTouchStart = useCallback(() => {
    didDragRef.current = false;
    touchStartedInMomentumRef.current = isMomentumRef.current;
    touchStartScrollYSV.set(scrollYSV.get());
    didScrollMovedSV.set(false);
  }, [didScrollMovedSV, scrollYSV, touchStartScrollYSV]);

  const dragDismissRef = useRef(dismissOnDrag);
  const dragEndedRef = useRef(markDragEnded);
  const momentumStartRef = useRef(markMomentumStart);
  const momentumEndRef = useRef(markMomentumEnd);
  const swipeBackRef = useRef(onSwipeBack);
  useEffect(() => {
    dragDismissRef.current = dismissOnDrag;
    dragEndedRef.current = markDragEnded;
    momentumStartRef.current = markMomentumStart;
    momentumEndRef.current = markMomentumEnd;
    swipeBackRef.current = onSwipeBack;
  }, [dismissOnDrag, markDragEnded, markMomentumStart, markMomentumEnd, onSwipeBack]);

  const invokeDismissOnDrag = useCallback(() => {
    dragDismissRef.current();
  }, []);

  const invokeDragEnded = useCallback(() => {
    dragEndedRef.current();
  }, []);

  const invokeMomentumStart = useCallback(() => {
    momentumStartRef.current();
  }, []);

  const invokeMomentumEnd = useCallback(() => {
    momentumEndRef.current();
  }, []);

  const invokeSwipeBack = useCallback(() => {
    swipeBackRef.current?.();
  }, []);

  const editorScrollNativeGesture = useNativeGesture();

  const backPanGesture = usePanGesture({
    enabled: isEditorMode && Boolean(onSwipeBack),
    simultaneousWith: editorScrollNativeGesture,
    activeOffsetX: 18,
    failOffsetY: [-12, 12],
    onActivate: () => {
      "worklet";
      backSwipeArmedSV.set(false);
      scheduleOnRN(invokeDismissOnDrag);
      scheduleOnRN(triggerDragHaptic, hapticsEnabledSV.get(), "pickup");
    },
    onUpdate: (event) => {
      "worklet";
      const width = Math.max(200, stageWidthSV.get());
      const nextX = Math.max(0, Math.min(width, event.translationX - 18));
      backDragX.set(nextX);

      const armed = nextX >= width * 0.3;
      if (armed !== backSwipeArmedSV.get()) {
        backSwipeArmedSV.set(armed);
        scheduleOnRN(triggerDragHaptic, hapticsEnabledSV.get(), "step");
      }
    },
    onDeactivate: (event) => {
      "worklet";
      const width = Math.max(200, stageWidthSV.get());
      const currentX = backDragX.get();
      const shouldReturn =
        currentX >= width * 0.3 || (event.velocityX > 650 && currentX > 48);

      if (shouldReturn) {
        scheduleOnRN(triggerDragHaptic, hapticsEnabledSV.get(), "settle");
        backDragX.set(
          withTiming(
            width,
            { duration: 200, easing: Easing.out(Easing.cubic) },
            (finished) => {
              "worklet";
              if (finished) {
                pageSheetProgress.set(0);
                backDragX.set(0);
                scheduleOnRN(invokeSwipeBack);
              }
            }
          )
        );
        return;
      }

      backSwipeArmedSV.set(false);
      backDragX.set(
        withSpring(0, { damping: 20, stiffness: 300, mass: 0.65 })
      );
    },
  });

  const animatedScrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      "worklet";
      const y = event.contentOffset.y;
      scrollYSV.set(y);
      if (Math.abs(y - touchStartScrollYSV.get()) > 2) {
        didScrollMovedSV.set(true);
      }
    },
    onBeginDrag: () => {
      "worklet";
      didScrollMovedSV.set(true);
      scheduleOnRN(invokeDismissOnDrag);
    },
    onEndDrag: () => {
      "worklet";
      scheduleOnRN(invokeDragEnded);
    },
    onMomentumBegin: () => {
      "worklet";
      scheduleOnRN(invokeMomentumStart);
    },
    onMomentumEnd: () => {
      "worklet";
      scheduleOnRN(invokeMomentumEnd);
    },
  });

  const handleInputFocus = useCallback(() => {
    if (!allowFocusRef.current) {
      inputRef.current?.blur();
      Keyboard.dismiss();
      return;
    }
    setIsFocused(true);
    onFocusChange?.(true);
    const pendingTap = pendingTapFocusRef.current;
    if (Date.now() - pendingTap.at < 320 && pendingTap.index >= 0) {
      const targetIdx = pendingTap.index;
      requestAnimationFrame(() => {
        if (Platform.OS === "web") {
          const el = inputRef.current as unknown as {
            setSelectionRange?: (s: number, e: number) => void;
          } | null;
          el?.setSelectionRange?.(targetIdx, targetIdx);
        } else {
          inputRef.current?.setSelection?.(targetIdx, targetIdx);
        }
      });
    }
    const targetLine =
      Date.now() - pendingTap.at < 320
        ? pendingTap.line
        : activeScrollLineRef.current;
    scrollToActiveLine(targetLine);
  }, [onFocusChange, scrollToActiveLine]);

  const handleInputBlur = useCallback(() => {
    allowFocusRef.current = false;
    setIsFocused(false);
    onFocusChange?.(false);
  }, [onFocusChange]);

  const handleCarriageScrubEnd = useCallback(
    (finalX: number) => {
      const targetCol = Math.max(
        0,
        Math.round((finalX - TEXT_HORIZONTAL_PADDING) / measuredCharWidth)
      );
      const nextIdx = getTextIndexAtLineCol(
        value,
        activeScrollLine,
        targetCol,
        maxCols
      );
      setCursorIndex(nextIdx);

      const snappedLayout = computeCursorLayout(value, nextIdx, maxCols);
      const snappedX = Math.min(
        maxCarriageX,
        Math.max(
          minCarriageX,
          TEXT_HORIZONTAL_PADDING + snappedLayout.col * measuredCharWidth
        )
      );
      carriageX.set(
        withSpring(snappedX, {
          damping: 22,
          stiffness: 320,
          mass: 0.45,
        })
      );

      pendingTapFocusRef.current = {
        index: nextIdx,
        line: activeScrollLine,
        at: Date.now(),
      };
      activeScrollLineRef.current = activeScrollLine;
      allowFocusRef.current = true;
      if (keyboardHeight <= 0) {
        setEstimatePendingKb(true);
      }
      setIsFocused(true);
      onFocusChange?.(true);
      inputRef.current?.focus();
      if (Platform.OS === "web") {
        const el = inputRef.current as unknown as {
          setSelectionRange?: (s: number, e: number) => void;
        } | null;
        el?.setSelectionRange?.(nextIdx, nextIdx);
      } else {
        inputRef.current?.setSelection?.(nextIdx, nextIdx);
      }
    },
    [
      value,
      activeScrollLine,
      measuredCharWidth,
      maxCols,
      minCarriageX,
      maxCarriageX,
      carriageX,
      keyboardHeight,
      onFocusChange,
      setCursorIndex,
    ]
  );

  const scrubEndCallbackRef = useRef(handleCarriageScrubEnd);
  useEffect(() => {
    scrubEndCallbackRef.current = handleCarriageScrubEnd;
  }, [handleCarriageScrubEnd]);

  const invokeScrubEnd = useCallback((finalX: number) => {
    scrubEndCallbackRef.current(finalX);
  }, []);

  const carriagePanGesture = usePanGesture({
    activeOffsetX: [-4, 4],
    onActivate: () => {
      "worklet";
      isScrubbingCarriage.set(true);
      dragStartCarriageX.set(carriageX.get());
      lastDragTick.set(0);
      scheduleOnRN(triggerDragHaptic, hapticsEnabledSV.get(), "pickup");
    },
    onUpdate: (event) => {
      "worklet";
      const minX = minCarriageXSV.get();
      const maxX = maxCarriageXSV.get();
      const rawX = dragStartCarriageX.get() + event.translationX;
      const clampedX = Math.min(maxX, Math.max(minX, rawX));
      carriageX.set(clampedX);

      const tick = Math.round(event.translationX / Math.max(1, stepSizeSV.get()));
      if (tick !== lastDragTick.get()) {
        lastDragTick.set(tick);
        scheduleOnRN(triggerDragHaptic, hapticsEnabledSV.get(), "step");
      }
    },
    onDeactivate: (event) => {
      "worklet";
      isScrubbingCarriage.set(false);
      const finalX = carriageX.get();
      if (Math.abs(event.translationX) > 3) {
        scheduleOnRN(triggerDragHaptic, hapticsEnabledSV.get(), "settle");
      }
      scheduleOnRN(invokeScrubEnd, finalX);
    },
  });

  const handleStageLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setStageSize((prev) => {
        const nextMaxH = Math.max(prev.maxHeight, height);
        if (
          prev.width === width &&
          prev.height === height &&
          prev.maxHeight === nextMaxH
        ) {
          return prev;
        }
        return { width, height, maxHeight: nextMaxH };
      });
    }
  }, []);

  const handleMeasureLayout = useCallback((event: LayoutChangeEvent) => {
    const { width } = event.nativeEvent.layout;
    if (width > 0) {
      setMeasuredCharWidth(width / 10);
    }
  }, []);

  const handleKeyPress = useCallback(
    (event: TextInputKeyPressEvent) => {
      const nativeEvt = event.nativeEvent as unknown as {
        key?: string;
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
      };
      if (nativeEvt.ctrlKey || nativeEvt.metaKey || nativeEvt.altKey) return;

      const key = nativeEvt.key;
      if (!key) return;

      const isEnterKey = key === "Enter" || key === "\n" || key === "\r";
      const isPrintableKey =
        !isEnterKey && key.length === 1 && key.charCodeAt(0) >= 32;
      if (!isEnterKey && !isPrintableKey) return;

      const now = Date.now();
      const pending = pendingKeySoundRef.current;
      if (now - pending.updatedAt > PENDING_KEY_TTL_MS) {
        pending.typeCount = 0;
        pending.enterCount = 0;
      }
      pending.updatedAt = now;

      if (isEnterKey) {
        pending.enterCount += 1;
        if (now - lastNextSoundAtRef.current >= MIN_NEXT_SOUND_GAP_MS) {
          lastNextSoundAtRef.current = now;
          lastSoundAtRef.current = now;
          playNextLineSound();
        }
        carriageX.set(
          withSpring(minCarriageX, {
            damping: 22,
            stiffness: 320,
            mass: 0.45,
          })
        );
        return;
      }

      pending.typeCount += 1;
      if (now - lastSoundAtRef.current >= MIN_TYPE_SOUND_GAP_MS) {
        lastSoundAtRef.current = now;
        playTypeSound();
      }
    },
    [carriageX, minCarriageX, playNextLineSound, playTypeSound]
  );

  const handleChangeText = useCallback(
    (nextText: string) => {
      const prevText =
        prevValueRef.current.key === noteKey
          ? prevValueRef.current.text
          : value;
      const addedChars = nextText.length > prevText.length;
      const prevLineBreaks = prevText.split("\n").length;
      const nextLineBreaks = nextText.split("\n").length;
      const addedNewline =
        addedChars &&
        (nextText.endsWith("\n") || nextLineBreaks > prevLineBreaks);

      const nextCursor = inferNextCursorIndex(prevText, nextText, cursorIndex);
      const prevVisualLine = cursorLayout.visualLine;
      const nextLayout = computeCursorLayout(nextText, nextCursor, maxCols);
      const movedToNextLine =
        addedChars && (addedNewline || nextLayout.visualLine > prevVisualLine);

      prevValueRef.current = { key: noteKey, text: nextText };
      const now = Date.now();
      lastEditTimeRef.current = now;
      lastInferredCursorRef.current = nextCursor;
      activeScrollLineRef.current = nextLayout.visualLine;
      setCursorIndex(nextCursor);

      if (nextText.length < prevText.length) {
        setMeasuredContentHeight(0);
      }

      const pending = pendingKeySoundRef.current;
      if (now - pending.updatedAt > PENDING_KEY_TTL_MS) {
        pending.typeCount = 0;
        pending.enterCount = 0;
      }

      if (addedChars) {
        if (addedNewline) {
          if (pending.enterCount > 0) {
            pending.enterCount -= 1;
          } else if (now - lastNextSoundAtRef.current >= MIN_NEXT_SOUND_GAP_MS) {
            lastNextSoundAtRef.current = now;
            lastSoundAtRef.current = now;
            playNextLineSound();
          }
        } else if (pending.typeCount > 0) {
          pending.typeCount -= 1;
        } else if (now - lastSoundAtRef.current >= MIN_TYPE_SOUND_GAP_MS) {
          lastSoundAtRef.current = now;
          playTypeSound();
        }
        if (movedToNextLine) {
          const nextCarriageX = Math.min(
            maxCarriageX,
            Math.max(
              minCarriageX,
              TEXT_HORIZONTAL_PADDING + nextLayout.col * measuredCharWidth
            )
          );
          carriageX.set(
            withSpring(nextCarriageX, {
              damping: 22,
              stiffness: 320,
              mass: 0.45,
            })
          );
          scrollToActiveLine(nextLayout.visualLine);
        }
        triggerKeystrokeHaptic(lamp.hapticsEnabled, addedNewline);
        triggerHammerBounce();
      } else if (nextText !== prevText) {
        if (pending.typeCount > 0) {
          pending.typeCount -= 1;
        }
        if (pending.enterCount > 0 && nextLineBreaks <= prevLineBreaks) {
          pending.enterCount = 0;
        }
      }

      onChangeText(nextText);
    },
    [
      noteKey,
      value,
      carriageX,
      cursorIndex,
      cursorLayout.visualLine,
      maxCarriageX,
      maxCols,
      measuredCharWidth,
      minCarriageX,
      lamp.hapticsEnabled,
      onChangeText,
      playNextLineSound,
      playTypeSound,
      triggerHammerBounce,
      setCursorIndex,
      setMeasuredContentHeight,
      scrollToActiveLine,
    ]
  );

  const handleSelectionChange = useCallback(
    (event: TextInputSelectionChangeEvent) => {
      const nextEnd = event.nativeEvent.selection.end;
      const pendingTap = pendingTapFocusRef.current;
      if (
        Date.now() - pendingTap.at < 220 &&
        pendingTap.index >= 0 &&
        nextEnd !== pendingTap.index
      ) {
        const targetIdx = pendingTap.index;
        requestAnimationFrame(() => {
          if (Platform.OS === "web") {
            const el = inputRef.current as unknown as {
              setSelectionRange?: (s: number, e: number) => void;
            } | null;
            el?.setSelectionRange?.(targetIdx, targetIdx);
          } else {
            inputRef.current?.setSelection?.(targetIdx, targetIdx);
          }
        });
        return;
      }
      if (
        Date.now() - lastEditTimeRef.current < 90 &&
        nextEnd < lastInferredCursorRef.current &&
        prevValueRef.current.text.endsWith("\n")
      ) {
        return;
      }
      setCursorIndex(nextEnd);
    },
    [setCursorIndex]
  );

  const handleContentSizeChange = useCallback(
    (event: TextInputContentSizeChangeEvent) => {
      const nextH = Math.ceil(event.nativeEvent.contentSize.height);
      if (nextH > 0) {
        setMeasuredContentHeight(nextH);
      }
    },
    [setMeasuredContentHeight]
  );

  const handlePaperPress = useCallback(
    (event: GestureResponderEvent) => {
      if (!isEditorMode) return;
      if (
        didDragRef.current ||
        touchStartedInMomentumRef.current ||
        didScrollMovedSV.get() ||
        Date.now() - lastDragEventAtRef.current < 160
      ) {
        return;
      }

      const { locationX, locationY } = event.nativeEvent;
      const viewportY = locationY - scrollYSV.get();

      if (isFocused && (viewportY < maxTopY || viewportY > paperBottom + 16)) {
        allowFocusRef.current = false;
        setEstimatePendingKb(false);
        setIsFocused(false);
        onFocusChange?.(false);
        inputRef.current?.blur();
        Keyboard.dismiss();
        return;
      }

      const rawLine = Math.floor((locationY - scrollTopPad) / LINE_HEIGHT);
      const tappedLine = Math.max(
        0,
        Math.min(visualLines.length - 1, rawLine)
      );
      const tappedCol = Math.max(
        0,
        Math.round((locationX - TEXT_HORIZONTAL_PADDING) / measuredCharWidth)
      );
      const tappedIdx = getTextIndexAtLineCol(
        value,
        tappedLine,
        tappedCol,
        maxCols
      );

      pendingTapFocusRef.current = {
        index: tappedIdx,
        line: tappedLine,
        at: Date.now(),
      };
      activeScrollLineRef.current = tappedLine;
      setCursorIndex(tappedIdx);

      allowFocusRef.current = true;
      if (keyboardHeight <= 0) {
        setEstimatePendingKb(true);
      }
      setIsFocused(true);
      onFocusChange?.(true);
      inputRef.current?.focus();
      requestAnimationFrame(() => {
        if (Platform.OS === "web") {
          const el = inputRef.current as unknown as {
            setSelectionRange?: (s: number, e: number) => void;
          } | null;
          el?.setSelectionRange?.(tappedIdx, tappedIdx);
        } else {
          inputRef.current?.setSelection?.(tappedIdx, tappedIdx);
        }
      });
    },
    [
      didScrollMovedSV,
      isEditorMode,
      isFocused,
      keyboardHeight,
      maxCols,
      maxTopY,
      measuredCharWidth,
      onFocusChange,
      paperBottom,
      scrollTopPad,
      scrollYSV,
      setCursorIndex,
      value,
      visualLines.length,
    ]
  );

  const handleLowerDeskPress = useCallback(() => {
    if (!isEditorMode) return;
    allowFocusRef.current = false;
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, [isEditorMode]);

  const fontFamily = fontLoaded ? TYPEWRITER_FONT_BOLD : FALLBACK_MONO_FONT;

  const lampW = Math.max(560, stageSize.width * 2);
  const lampCx = lampW / 2;
  const lampCanvasH = Math.max(320, Math.round(stageSize.maxHeight * 0.72));
  const lampOriginY = lampCanvasH - 34;

  const upperMaskAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: paperBottomSV.value - lampCanvasH }],
  }));

  const platenBarAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: paperBottomSV.value }],
  }));

  const lampAnimatedStyle = useAnimatedStyle(() => ({
    opacity: lampDimProgress.value,
    transform: [{ translateX: carriageX.value - lampCx }],
  }));

  const homeSheetAnimatedStyle = useAnimatedStyle(() => {
    const drag = backDragX.value;
    const width = Math.max(200, stageWidthSV.value);
    const peek = Math.min(1, drag / (width * 0.38));
    const baseOpacity = homeSheetProgress.value;
    const combinedOpacity = Math.max(baseOpacity, peek * 0.85);
    return {
      opacity: combinedOpacity,
      transform: [
        { translateX: drag > 0 && baseOpacity < 0.05 ? (1 - peek) * -20 : 0 },
        { translateY: (1 - combinedOpacity) * 16 },
      ],
    };
  });

  const pageSheetAnimatedStyle = useAnimatedStyle(() => {
    const drag = backDragX.value;
    const width = Math.max(200, stageWidthSV.value);
    const dragRatio = Math.min(1, drag / (width * 0.44));
    return {
      opacity: pageSheetProgress.value * (1 - dragRatio * 0.72),
      transform: [
        { translateX: drag },
        { translateY: (1 - pageSheetProgress.value) * -14 },
      ],
    };
  });

  const carriageAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: carriageX.value - 36 },
      {
        scale: withSpring(isScrubbingCarriage.value ? 1.07 : 1, {
          damping: 18,
          stiffness: 360,
        }),
      },
    ],
  }));

  const hammerAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: hammerOffsetY.value },
      { scale: hammerBounceScale.value },
    ],
  }));

  const flareAnimatedStyle = useAnimatedStyle(() => ({
    opacity: keystrokeFlare.value * 0.28,
    transform: [
      { translateX: carriageX.value - 54 },
      { scale: 0.94 + keystrokeFlare.value * 0.12 },
    ],
  }));

  const shadeAnimatedStyle = useAnimatedStyle(() => ({
    opacity: foldProgress.value,
  }));

  const topOverlayVisibilityStyle = useAnimatedStyle(() => ({
    opacity: foldProgress.value > 0.003 ? 1 : 0,
  }));

  const stageWidth = stageSize.width;
  const animatedVoidMaskProps = useAnimatedProps(() => {
    const f = foldProgress.value;
    const pBottom = paperBottomSV.value;
    if (f <= 0.003 || stageWidth <= 0 || pBottom <= 0) {
      return { d: "" };
    }
    const innerD = buildBentPaperPathWorklet(
      stageWidth,
      pBottom,
      f,
      maxTopYSV.value
    );
    return {
      d: `M 0 0 H ${stageWidth} V ${pBottom} H 0 Z ${innerD}`,
    };
  }, [stageWidth]);

  const animatedPaperEdgeProps = useAnimatedProps(() => {
    const f = foldProgress.value;
    const pBottom = paperBottomSV.value;
    if (f <= 0.003 || stageWidth <= 0 || pBottom <= 0) {
      return { d: "" };
    }
    return {
      d: buildBentPaperPathWorklet(
        stageWidth,
        pBottom,
        f,
        maxTopYSV.value
      ),
    };
  }, [stageWidth]);

  const activeTextStyle = useMemo(
    () => [
      styles.textInput,
      {
        fontFamily,
        width: maxCols * measuredCharWidth + 2,
        minHeight: LINE_HEIGHT,
        height: computedTextHeight,
        ...(Platform.OS === "web"
          ? ({ outlineStyle: "none", caretColor: "#171512" } as object)
          : null),
      },
    ],
    [fontFamily, maxCols, measuredCharWidth, computedTextHeight]
  );

  const renderedLines =
    value.length === 0
      ? isEditorMode
        ? ["Begin here."]
        : [""]
      : visualLines;

  return (
    <View style={styles.stage} onLayout={handleStageLayout}>
      {/* Hidden 10-char probe to measure exact monospace glyph advance */}
      <Text
        pointerEvents="none"
        onLayout={handleMeasureLayout}
        style={[styles.measureProbe, { fontFamily }]}
      >
        MMMMMMMMMM
      </Text>

      {stageSize.width > 0 && stageSize.height > 0 && (
        <>
          {/* Full-screen plain warm textured paper surface behind top & bottom */}
          <Pressable
            onPress={handleLowerDeskPress}
            accessible={false}
            pointerEvents={isEditorMode ? "auto" : "none"}
            style={styles.fullBackdrop}
          >
            <MemoBackdropPaper
              width={stageSize.width}
              height={stageSize.maxHeight}
            />
          </Pressable>

          {/* Upper Lamp Light Layer (GPU translated to paperBottom) */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.upperStageMask,
              { height: lampCanvasH },
              upperMaskAnimatedStyle,
            ]}
          >
            {/* Sliding Clean V-Shaped Warm Lamp Bloom */}
            <Animated.View
              pointerEvents="none"
              renderToHardwareTextureAndroid
              style={[
                styles.lampLayer,
                { width: lampW, height: lampCanvasH },
                lampAnimatedStyle,
              ]}
            >
              <MemoLampSvg
                lampW={lampW}
                lampCanvasH={lampCanvasH}
                lampCx={lampCx}
                lampOriginY={lampOriginY}
                stageWidth={stageSize.width}
                intensity={lamp.intensity}
                spread={lamp.spread}
                reach={lamp.reach}
              />
            </Animated.View>

            {/* Subtle keystroke tungsten shimmer */}
            <Animated.View
              pointerEvents="none"
              renderToHardwareTextureAndroid
              style={[styles.flareSpot, { bottom: 6 }, flareAnimatedStyle]}
            >
              <MemoFlareSvg />
            </Animated.View>

            {/* Quiet resting prompt when sheet is empty */}
            {value.length === 0 && isEditorMode && (
              <View
                pointerEvents="none"
                style={[
                  styles.emptyPromptWrap,
                  { bottom: ACTIVE_LINE_BOTTOM_OFFSET + LINE_HEIGHT + 34 },
                ]}
              >
                <Text style={[styles.emptyPromptText, { fontFamily }]}>
                  Need a first line?
                </Text>
              </View>
            )}
          </Animated.View>

          {/* Home Desk Sheet Layer (renders on textured paper, scrolls under platen) */}
          {homeContent ? (
            <Animated.View
              pointerEvents={isHomeMode ? "auto" : "none"}
              style={[styles.homeSheetLayer, homeSheetAnimatedStyle]}
            >
              {homeContent}
            </Animated.View>
          ) : null}

          {/* Full-Height Typewriter Ink Paper Scroll & Editor (lines bend along top curve) */}
          <GestureDetector gesture={backPanGesture}>
            <Animated.View
              pointerEvents={isEditorMode ? "auto" : "none"}
              style={[
                styles.editorTouchWrap,
                { height: stageSize.height },
                pageSheetAnimatedStyle,
              ]}
            >
              <GestureDetector gesture={editorScrollNativeGesture}>
                <Animated.ScrollView
                  ref={scrollRef}
                  showsVerticalScrollIndicator={false}
                  scrollEnabled={isEditorMode}
                  keyboardDismissMode="on-drag"
                  keyboardShouldPersistTaps="handled"
                  scrollEventThrottle={16}
                  onTouchStart={handleScrollTouchStart}
                  onScroll={animatedScrollHandler}
                  onContentSizeChange={handleScrollViewContentSizeChange}
                >
              <Pressable
                onPress={handlePaperPress}
                disabled={!isEditorMode}
                style={{
                  minHeight: stageSize.height,
                  paddingTop: scrollTopPad,
                  paddingBottom: scrollBottomPad,
                  paddingHorizontal: TEXT_HORIZONTAL_PADDING,
                }}
              >
                <View style={[styles.linesBlock, { minHeight: computedTextHeight }]}>
                  {/* Per-line bent ink renderer */}
                  <View pointerEvents="none">
                    {renderedLines.map((line, index) => (
                      <BentLine
                        key={`line-${index}`}
                        line={line}
                        lineIndex={index}
                        isPlaceholder={value.length === 0 && isEditorMode}
                        fontFamily={fontFamily}
                        scrollYSV={scrollYSV}
                        scrollTopPadSV={scrollTopPadSV}
                        paperBottomSV={paperBottomSV}
                        maxTopYSV={maxTopYSV}
                        stageWidthSV={stageWidthSV}
                        foldProgress={foldProgress}
                      />
                    ))}
                  </View>

                  {/* Interactive native TextInput overlay (mounted on native only while writing) */}
                  {isEditorMode && (isFocused || Platform.OS === "web") && (
                    <TextInput
                      ref={inputRef}
                      value={value}
                      onKeyPress={handleKeyPress}
                      onChangeText={handleChangeText}
                      onSelectionChange={handleSelectionChange}
                      onContentSizeChange={handleContentSizeChange}
                      onFocus={handleInputFocus}
                      onBlur={handleInputBlur}
                      autoFocus={Platform.OS !== "web"}
                      caretHidden={!isFocused}
                      pointerEvents={isFocused ? "auto" : "none"}
                      multiline
                      scrollEnabled={false}
                      selectionColor="rgba(128, 86, 26, 0.35)"
                      cursorColor="#171512"
                      textAlignVertical="top"
                      autoCapitalize="sentences"
                      autoCorrect
                      style={activeTextStyle}
                    />
                  )}
                </View>
              </Pressable>
                </Animated.ScrollView>
              </GestureDetector>
            </Animated.View>
          </GestureDetector>

          {/* Top-Bent Paper Shading & Void Mask (clips upper edge above platen) */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.topOverlayLayer,
              { height: lampCanvasH },
              topOverlayVisibilityStyle,
            ]}
          >
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, shadeAnimatedStyle]}
            >
              <Svg width={stageSize.width} height={lampCanvasH}>
                <Defs>
                  <LinearGradient
                    id="topBendShading"
                    x1="0"
                    y1={maxTopY}
                    x2="0"
                    y2={maxTopY + 95}
                    gradientUnits="userSpaceOnUse"
                  >
                    <Stop offset="0%" stopColor="#26241F" stopOpacity="0.48" />
                    <Stop offset="25%" stopColor="#292620" stopOpacity="0.33" />
                    <Stop offset="55%" stopColor="#2E2B25" stopOpacity="0.18" />
                    <Stop offset="80%" stopColor="#322E28" stopOpacity="0.06" />
                    <Stop offset="100%" stopColor="#34312B" stopOpacity="0" />
                  </LinearGradient>
                </Defs>

                <AnimatedPath
                  animatedProps={animatedPaperEdgeProps}
                  fill="url(#topBendShading)"
                />
              </Svg>
            </Animated.View>

            <Svg
              pointerEvents="none"
              width={stageSize.width}
              height={lampCanvasH}
              style={StyleSheet.absoluteFill}
            >
              <AnimatedPath
                animatedProps={animatedVoidMaskProps}
                fill={BG_VOID}
                fillRule="evenodd"
              />
              <AnimatedPath
                animatedProps={animatedPaperEdgeProps}
                fill="none"
                stroke="rgba(240, 226, 192, 0.08)"
                strokeWidth={1}
              />
            </Svg>
          </Animated.View>

          {/* Persistent Full-Width Platen Roller Bar + Draggable Capsule Carriage */}
          <Animated.View
            pointerEvents={isEditorMode ? "box-none" : "none"}
            style={[styles.platenBarWrap, platenBarAnimatedStyle]}
          >
            <View pointerEvents="none" renderToHardwareTextureAndroid>
              <MemoPlatenRollerSvg stageWidth={stageSize.width} />
            </View>

            <GestureDetector gesture={carriagePanGesture}>
              <Animated.View style={[styles.carriageHitArea, carriageAnimatedStyle]}>
                <Animated.View style={[styles.hammerWrap, hammerAnimatedStyle]}>
                  <View style={styles.hammerTopBar} />
                  <View style={styles.hammerStem} />
                </Animated.View>

                <View style={styles.carriageBody}>
                  <View style={styles.carriageTopGlow} />
                  <View style={styles.carriageLeds}>
                    <View style={[styles.ledDot, styles.ledGreen]} />
                    <View style={[styles.ledDot, styles.ledAmber]} />
                    <View style={[styles.ledDot, styles.ledMuted]} />
                  </View>
                </View>
              </Animated.View>
            </GestureDetector>
          </Animated.View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    width: "100%",
    position: "relative",
    overflow: "hidden",
    backgroundColor: PAPER_TONE,
  },
  fullBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  paperTextureImage: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  measureProbe: {
    position: "absolute",
    opacity: 0,
    fontSize: FONT_SIZE,
    lineHeight: LINE_HEIGHT,
  },
  upperStageMask: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    overflow: "hidden",
    zIndex: 1,
  },
  topOverlayLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    overflow: "hidden",
    zIndex: 3,
  },
  lampLayer: {
    position: "absolute",
    bottom: 0,
    left: 0,
  },
  flareSpot: {
    position: "absolute",
    width: 108,
    height: 84,
  },
  emptyPromptWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 1,
  },
  emptyPromptText: {
    fontSize: 12.5,
    color: "rgba(26, 22, 17, 0.38)",
    letterSpacing: 0.3,
  },
  editorTouchWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
  },
  homeSheetLayer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 2,
  },
  linesBlock: {
    position: "relative",
  },
  bentLineRow: {
    height: LINE_HEIGHT,
    justifyContent: "center",
  },
  bentLineText: {
    fontSize: FONT_SIZE,
    lineHeight: LINE_HEIGHT,
    color: "rgba(26, 22, 17, 0.6)",
    ...(Platform.OS === "ios"
      ? {
          textShadowColor: "rgba(24, 20, 15, 0.12)",
          textShadowOffset: { width: 0, height: 0 },
          textShadowRadius: 0.65,
        }
      : null),
    includeFontPadding: false,
  },
  placeholderLineText: {
    color: "rgba(26, 22, 17, 0.34)",
    textShadowRadius: 0,
  },
  textInput: {
    position: "absolute",
    top: 0,
    left: 0,
    fontSize: FONT_SIZE,
    lineHeight: LINE_HEIGHT,
    color: "transparent",
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    paddingRight: 0,
    margin: 0,
    includeFontPadding: false,
  },
  platenBarWrap: {
    position: "absolute",
    top: -PAPER_OVERLAP_INTO_PLATEN,
    left: 0,
    right: 0,
    height: PLATEN_HEIGHT,
    zIndex: 6,
  },
  carriageHitArea: {
    position: "absolute",
    top: -15,
    left: 0,
    width: 74,
    paddingTop: 2,
    paddingBottom: 10,
    alignItems: "center",
  },
  hammerWrap: {
    alignItems: "center",
    marginBottom: 1,
  },
  hammerTopBar: {
    width: 22,
    height: 5,
    borderRadius: 2,
    backgroundColor: "#161513",
    borderTopWidth: 0.7,
    borderTopColor: "rgba(255, 240, 200, 0.38)",
  },
  hammerStem: {
    width: 5.5,
    height: 12,
    backgroundColor: "#1E1D19",
    borderLeftWidth: 0.6,
    borderLeftColor: "rgba(255, 240, 200, 0.25)",
  },
  carriageBody: {
    width: 66,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#3D3C37",
    borderWidth: 1,
    borderColor: "rgba(235, 222, 186, 0.16)",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 11,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.55,
    shadowRadius: 8,
    elevation: 7,
    position: "relative",
  },
  carriageTopGlow: {
    position: "absolute",
    top: -1,
    left: 24,
    right: 24,
    height: 2,
    borderRadius: 1,
    backgroundColor: "#F2C974",
  },
  carriageLeds: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  ledDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
  },
  ledGreen: {
    backgroundColor: "#6AD16D",
  },
  ledAmber: {
    backgroundColor: "#ED9A3B",
  },
  ledMuted: {
    backgroundColor: "#4B3B2E",
  },
});
