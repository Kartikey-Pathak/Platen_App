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
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  SharedValue,
  useAnimatedProps,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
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

interface PlatenPaperStageProps {
  value: string;
  onChangeText: (text: string) => void;
  lamp: LampSettings;
  fontLoaded: boolean;
  topInsetPadding?: number;
  bottomReservedHeight?: number;
  onFocusChange?: (focused: boolean) => void;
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
const ACTIVE_LINE_BOTTOM_OFFSET = 32;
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

export function PlatenPaperStage({
  value,
  onChangeText,
  lamp,
  fontLoaded,
  topInsetPadding = 64,
  bottomReservedHeight = 72,
  onFocusChange,
}: PlatenPaperStageProps) {
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const prevValueRef = useRef<string>(value);
  const lastSoundAtRef = useRef<number>(0);
  const lastNextSoundAtRef = useRef<number>(0);
  const pendingKeySoundRef = useRef<{
    typeCount: number;
    enterCount: number;
    updatedAt: number;
  }>({ typeCount: 0, enterCount: 0, updatedAt: 0 });
  const lastEditTimeRef = useRef<number>(0);
  const lastInferredCursorRef = useRef<number>(value.length);
  const isFocusedRef = useRef<boolean>(false);
  const activeScrollLineRef = useRef<number>(0);

  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [measuredCharWidth, setMeasuredCharWidth] = useState(FONT_SIZE * 0.6);
  const [measuredContentHeight, setMeasuredContentHeight] = useState(0);
  const [cursorIndex, setCursorIndex] = useState(value.length);
  const [isFocused, setIsFocused] = useState(false);

  const { playTypeSound, playNextLineSound } = useTypewriterSound(lamp.soundEnabled);

  const foldProgress = useSharedValue(0);
  const scrollYSV = useSharedValue(0);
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
  const keystrokeFlare = useSharedValue(0);

  const restPaperBottom = Math.max(210, Math.round(stageSize.height * 0.48));
  const activePaperBottom = Math.max(
    220,
    Math.min(
      stageSize.height -
        bottomReservedHeight -
        (PLATEN_HEIGHT - PAPER_OVERLAP_INTO_PLATEN),
      Math.max(310, stageSize.height * 0.72)
    )
  );
  const paperBottom = isFocused ? activePaperBottom : restPaperBottom;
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
    paperBottomSV.set(paperBottom);
    maxTopYSV.set(maxTopY);
    stageWidthSV.set(stageSize.width);
  }, [
    scrollTopPad,
    paperBottom,
    maxTopY,
    stageSize.width,
    scrollTopPadSV,
    paperBottomSV,
    maxTopYSV,
    stageWidthSV,
  ]);

  useEffect(() => {
    const targetFold = isFocused ? 1 : 0;
    foldProgress.set(
      withTiming(targetFold, {
        duration: 460,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
      })
    );
  }, [isFocused, foldProgress]);

  const textAreaWidth = Math.max(
    120,
    stageSize.width - TEXT_HORIZONTAL_PADDING * 2
  );
  const maxCols = Math.max(
    12,
    Math.floor((textAreaWidth - 2) / measuredCharWidth)
  );

  const safeCursorIndex = Math.min(cursorIndex, value.length);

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
    const rawX = TEXT_HORIZONTAL_PADDING + cursorLayout.col * measuredCharWidth;
    return Math.min(maxCarriageX, Math.max(minCarriageX, rawX));
  }, [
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

  const handleScrollViewContentSizeChange = useCallback(() => {
    if (!isFocusedRef.current || paperBottomRef.current <= 0) return;
    const targetY = Math.max(0, activeScrollLineRef.current * LINE_HEIGHT);
    scrollRef.current?.scrollTo({ y: targetY, animated: true });
  }, []);

  const prevFocusedRef = useRef(false);
  useEffect(() => {
    const justFocused = isFocused && !prevFocusedRef.current;
    prevFocusedRef.current = isFocused;
    if (!justFocused && paperBottomRef.current <= 0) return;
    if (!isFocused && !justFocused) {
      return;
    }
    const targetY = Math.max(0, activeScrollLine * LINE_HEIGHT);
    const raf = requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ y: targetY, animated: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [activeScrollLine, computedTextHeight, isFocused]);

  const dismissOnDrag = useCallback(() => {
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  const dragDismissRef = useRef(dismissOnDrag);
  useEffect(() => {
    dragDismissRef.current = dismissOnDrag;
  }, [dismissOnDrag]);

  const invokeDismissOnDrag = useCallback(() => {
    dragDismissRef.current();
  }, []);

  const animatedScrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      "worklet";
      scrollYSV.set(event.contentOffset.y);
    },
    onBeginDrag: () => {
      "worklet";
      scheduleOnRN(invokeDismissOnDrag);
    },
  });

  const handleInputFocus = useCallback(() => {
    setIsFocused(true);
    onFocusChange?.(true);
    scrollToActiveLine(activeScrollLine);
  }, [onFocusChange, scrollToActiveLine, activeScrollLine]);

  const handleInputBlur = useCallback(() => {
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
      setStageSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height }
      );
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
      const prevText = prevValueRef.current;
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

      prevValueRef.current = nextText;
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
        }
        triggerKeystrokeHaptic(lamp.hapticsEnabled, addedNewline);
        hammerOffsetY.set(
          withSequence(
            withTiming(-4, { duration: 42 }),
            withSpring(0, { damping: 16, stiffness: 420 })
          )
        );
        keystrokeFlare.set(
          withSequence(
            withTiming(1, { duration: 45 }),
            withTiming(0, { duration: 150 })
          )
        );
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
      hammerOffsetY,
      keystrokeFlare,
    ]
  );

  const handleSelectionChange = useCallback(
    (event: TextInputSelectionChangeEvent) => {
      const nextEnd = event.nativeEvent.selection.end;
      if (
        Date.now() - lastEditTimeRef.current < 90 &&
        nextEnd < lastInferredCursorRef.current &&
        prevValueRef.current.endsWith("\n")
      ) {
        return;
      }
      setCursorIndex(nextEnd);
    },
    []
  );

  const handleContentSizeChange = useCallback(
    (event: TextInputContentSizeChangeEvent) => {
      const nextH = Math.ceil(event.nativeEvent.contentSize.height);
      if (nextH > 0) {
        setMeasuredContentHeight(nextH);
      }
    },
    []
  );

  const handlePaperPress = useCallback(
    (event: GestureResponderEvent) => {
      const y = event.nativeEvent.locationY;
      if (isFocused && (y < maxTopY || y > paperBottom + 16)) {
        inputRef.current?.blur();
        Keyboard.dismiss();
        return;
      }
      inputRef.current?.focus();
    },
    [isFocused, maxTopY, paperBottom]
  );

  const handleLowerDeskPress = useCallback(() => {
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  const fontFamily = fontLoaded ? TYPEWRITER_FONT_BOLD : FALLBACK_MONO_FONT;

  const lampW = Math.max(620, stageSize.width * 2.4);
  const lampCx = lampW / 2;
  const lampOriginY = paperBottom - 34;

  const lampAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: carriageX.value - lampCx }],
  }));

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
    transform: [{ translateY: hammerOffsetY.value }],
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

  const stageWidth = stageSize.width;
  const animatedVoidMaskProps = useAnimatedProps(() => {
    if (stageWidth <= 0 || paperBottom <= 0) {
      return { d: "" };
    }
    const innerD = buildBentPaperPathWorklet(
      stageWidth,
      paperBottom,
      foldProgress.value,
      maxTopY
    );
    return {
      d: `M 0 0 H ${stageWidth} V ${paperBottom} H 0 Z ${innerD}`,
    };
  }, [stageWidth, paperBottom, maxTopY]);

  const animatedPaperEdgeProps = useAnimatedProps(() => {
    if (stageWidth <= 0 || paperBottom <= 0) {
      return { d: "" };
    }
    return {
      d: buildBentPaperPathWorklet(
        stageWidth,
        paperBottom,
        foldProgress.value,
        maxTopY
      ),
    };
  }, [stageWidth, paperBottom, maxTopY]);

  const intensityFactor = getIntensityFactor(lamp.intensity);
  const reachScale = lamp.reach / 210;
  const halfAngleRad = Math.min(
    Math.PI * 0.44,
    Math.max(0.28, ((lamp.spread / 2) * Math.PI) / 180)
  );

  const vGeometry = useMemo(() => {
    const sinA = Math.sin(halfAngleRad);
    const cosA = Math.cos(halfAngleRad);
    const feather = 72;
    const apexOffset = 14;
    const oy = lampOriginY + 12;

    const rOriginX = lampCx + apexOffset;
    const rS = {
      x: rOriginX - cosA * 10,
      y: oy - sinA * 10,
    };
    const rE = {
      x: rOriginX + cosA * feather,
      y: oy + sinA * feather,
    };

    const lOriginX = lampCx - apexOffset;
    const lS = {
      x: lOriginX + cosA * 10,
      y: oy - sinA * 10,
    };
    const lE = {
      x: lOriginX - cosA * feather,
      y: oy + sinA * feather,
    };

    return { rS, rE, lS, lE };
  }, [halfAngleRad, lampCx, lampOriginY]);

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

  const renderedLines = value.length === 0 ? ["Begin here."] : visualLines;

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
            style={styles.fullBackdrop}
          >
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <Image
                source={PAPER_TEXTURE_SOURCE}
                contentFit="cover"
                transition={0}
                style={[styles.paperTextureImage, { opacity: 0.92 }]}
              />
              <Svg
                width={stageSize.width}
                height={stageSize.height}
                style={StyleSheet.absoluteFill}
              >
                <Defs>
                  <LinearGradient
                    id="fullDeskVignette"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2={stageSize.height}
                    gradientUnits="userSpaceOnUse"
                  >
                    <Stop offset="0%" stopColor="#2A251F" stopOpacity={0.34} />
                    <Stop offset="48%" stopColor={PAPER_TONE} stopOpacity={0.08} />
                    <Stop offset="100%" stopColor="#24201A" stopOpacity={0.42} />
                  </LinearGradient>
                </Defs>
                <Rect
                  x={0}
                  y={0}
                  width={stageSize.width}
                  height={stageSize.height}
                  fill="url(#fullDeskVignette)"
                />
              </Svg>
            </View>
          </Pressable>

          {/* Upper Lamp Light Layer (0 .. paperBottom) */}
          <View
            pointerEvents="none"
            style={[styles.upperStageMask, { height: paperBottom }]}
          >
            {/* Sliding Clean V-Shaped Warm Lamp Bloom */}
            <Animated.View
              pointerEvents="none"
              style={[
                styles.lampLayer,
                { width: lampW, height: paperBottom },
                lampAnimatedStyle,
              ]}
            >
              <Svg width={lampW} height={paperBottom}>
                <Defs>
                  <RadialGradient
                    id="lampRadialBloom"
                    cx={lampCx}
                    cy={lampOriginY - 12}
                    rx={Math.max(240, stageSize.width * 0.7 * reachScale)}
                    ry={Math.max(230, paperBottom * 0.96 * reachScale)}
                    gradientUnits="userSpaceOnUse"
                  >
                    <Stop
                      offset="0%"
                      stopColor="#FFF6DC"
                      stopOpacity={Math.min(1, 0.96 * intensityFactor)}
                    />
                    <Stop
                      offset="18%"
                      stopColor="#F2DFAC"
                      stopOpacity={Math.min(0.95, 0.86 * intensityFactor)}
                    />
                    <Stop
                      offset="42%"
                      stopColor="#BBA67B"
                      stopOpacity={Math.min(0.75, 0.62 * intensityFactor)}
                    />
                    <Stop
                      offset="72%"
                      stopColor="#5A503E"
                      stopOpacity={Math.min(0.42, 0.28 * intensityFactor)}
                    />
                    <Stop offset="100%" stopColor={PAPER_TONE} stopOpacity="0" />
                  </RadialGradient>

                  <LinearGradient
                    id="leftVShadow"
                    x1={vGeometry.lS.x}
                    y1={vGeometry.lS.y}
                    x2={vGeometry.lE.x}
                    y2={vGeometry.lE.y}
                    gradientUnits="userSpaceOnUse"
                  >
                    <Stop offset="0%" stopColor="#26241F" stopOpacity="0" />
                    <Stop offset="48%" stopColor="#26241F" stopOpacity="0.46" />
                    <Stop offset="100%" stopColor="#26241F" stopOpacity="0.88" />
                  </LinearGradient>

                  <LinearGradient
                    id="rightVShadow"
                    x1={vGeometry.rS.x}
                    y1={vGeometry.rS.y}
                    x2={vGeometry.rE.x}
                    y2={vGeometry.rE.y}
                    gradientUnits="userSpaceOnUse"
                  >
                    <Stop offset="0%" stopColor="#26241F" stopOpacity="0" />
                    <Stop offset="48%" stopColor="#26241F" stopOpacity="0.46" />
                    <Stop offset="100%" stopColor="#26241F" stopOpacity="0.88" />
                  </LinearGradient>

                  <RadialGradient
                    id="typingCoreGlow"
                    cx={lampCx}
                    cy={lampOriginY - 10}
                    r={64}
                    gradientUnits="userSpaceOnUse"
                  >
                    <Stop
                      offset="0%"
                      stopColor="#FFF9E8"
                      stopOpacity={Math.min(0.9, 0.74 * intensityFactor)}
                    />
                    <Stop
                      offset="60%"
                      stopColor="#F5E1B0"
                      stopOpacity={Math.min(0.42, 0.3 * intensityFactor)}
                    />
                    <Stop offset="100%" stopColor="#F5E1B0" stopOpacity="0" />
                  </RadialGradient>
                </Defs>

                <Rect
                  x={0}
                  y={0}
                  width={lampW}
                  height={paperBottom}
                  fill="url(#lampRadialBloom)"
                />

                <Rect
                  x={0}
                  y={0}
                  width={lampCx}
                  height={paperBottom}
                  fill="url(#leftVShadow)"
                />
                <Rect
                  x={lampCx}
                  y={0}
                  width={lampW - lampCx}
                  height={paperBottom}
                  fill="url(#rightVShadow)"
                />

                <Rect
                  x={0}
                  y={0}
                  width={lampW}
                  height={paperBottom}
                  fill="url(#typingCoreGlow)"
                />
              </Svg>
            </Animated.View>

            {/* Plain warm paper tooth overlay across the lit upper paper */}
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <Image
                source={PAPER_TEXTURE_SOURCE}
                contentFit="cover"
                transition={0}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: stageSize.width,
                  height: stageSize.height,
                  opacity: 0.2,
                }}
              />
            </View>

            {/* Subtle keystroke tungsten shimmer */}
            <Animated.View
              pointerEvents="none"
              style={[
                styles.flareSpot,
                { top: Math.max(0, lampOriginY - 46) },
                flareAnimatedStyle,
              ]}
            >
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
            </Animated.View>

            {/* Quiet resting prompt when sheet is empty */}
            {value.length === 0 && (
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
          </View>

          {/* Full-Height Typewriter Ink Paper Scroll & Editor (lines bend along top curve) */}
          <Pressable
            onPress={handlePaperPress}
            style={[
              styles.editorTouchWrap,
              {
                height: stageSize.height,
                paddingHorizontal: TEXT_HORIZONTAL_PADDING,
              },
            ]}
          >
            <Animated.ScrollView
              ref={scrollRef}
              showsVerticalScrollIndicator={false}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              scrollEventThrottle={16}
              onScroll={animatedScrollHandler}
              onContentSizeChange={handleScrollViewContentSizeChange}
              contentContainerStyle={{
                paddingTop: scrollTopPad,
                paddingBottom: scrollBottomPad,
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
                      isPlaceholder={value.length === 0}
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

                {/* Interactive native TextInput overlay (transparent glyphs, visible cursor) */}
                <TextInput
                  ref={inputRef}
                  value={value}
                  onKeyPress={handleKeyPress}
                  onChangeText={handleChangeText}
                  onSelectionChange={handleSelectionChange}
                  onContentSizeChange={handleContentSizeChange}
                  onFocus={handleInputFocus}
                  onBlur={handleInputBlur}
                  multiline
                  scrollEnabled={false}
                  selectionColor="rgba(128, 86, 26, 0.35)"
                  cursorColor="#171512"
                  textAlignVertical="top"
                  autoCapitalize="sentences"
                  autoCorrect
                  style={activeTextStyle}
                />
              </View>
            </Animated.ScrollView>
          </Pressable>

          {/* Top-Bent Paper Shading & Void Mask (clips upper edge above platen) */}
          <View
            pointerEvents="none"
            style={[styles.topOverlayLayer, { height: paperBottom }]}
          >
            <Animated.View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, shadeAnimatedStyle]}
            >
              <Svg width={stageSize.width} height={paperBottom}>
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
                    <Stop offset="55%" stopColor="#2E2B25" stopOpacity="0.18" />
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
              height={paperBottom}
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
          </View>

          {/* Full-Width Platen Roller Bar + Draggable Capsule Carriage */}
          <View
            style={[
              styles.platenBarWrap,
              { top: paperBottom - PAPER_OVERLAP_INTO_PLATEN },
            ]}
          >
            <Svg pointerEvents="none" width={stageSize.width} height={PLATEN_HEIGHT}>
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

              <Rect
                x={0}
                y={15}
                width={stageSize.width}
                height={18}
                fill="url(#rollerMetal)"
              />
              <Rect
                x={0}
                y={15}
                width={stageSize.width}
                height={1}
                fill="rgba(255, 240, 200, 0.14)"
              />

              <Rect x={8} y={12} width={16} height={24} rx={3} fill="#141413" />
              <Rect
                x={stageSize.width - 24}
                y={12}
                width={16}
                height={24}
                rx={3}
                fill="#141413"
              />
            </Svg>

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
          </View>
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
    top: 0,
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
    color: "rgba(26, 22, 17, 0.58)",
    textShadowColor: "rgba(24, 20, 15, 0.12)",
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 0.65,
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
    left: 0,
    right: 0,
    height: PLATEN_HEIGHT,
    zIndex: 6,
  },
  carriageHitArea: {
    position: "absolute",
    top: -12,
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
    width: 18,
    height: 4,
    borderRadius: 1.5,
    backgroundColor: "#161513",
    borderTopWidth: 0.6,
    borderTopColor: "rgba(255, 240, 200, 0.35)",
  },
  hammerStem: {
    width: 4.5,
    height: 9,
    backgroundColor: "#1E1D19",
    borderLeftWidth: 0.5,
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
