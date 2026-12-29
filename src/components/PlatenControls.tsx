import React, { useCallback, useRef, useState } from "react";
import {
  GestureResponderEvent,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Circle, Line } from "react-native-svg";
import { LampIntensity, LampSettings } from "@/types/note";
import {
  FALLBACK_MONO_FONT,
  triggerControlHaptic,
  TYPEWRITER_FONT_FAMILY,
} from "@/utils/typewriter";

interface PlatenControlsProps {
  lamp: LampSettings;
  onChangeLamp: (next: LampSettings) => void;
  fontLoaded: boolean;
  floating?: boolean;
}

interface TickSliderProps {
  label: string;
  valueLabel: string;
  progress: number; // 0 .. 1
  onChangeProgress: (nextProgress: number) => void;
  fontFamily: string | undefined;
  hapticsEnabled: boolean;
}

const TICK_COUNT = 11;

function TickSlider({
  label,
  valueLabel,
  progress,
  onChangeProgress,
  fontFamily,
  hapticsEnabled,
}: TickSliderProps) {
  const [trackWidth, setTrackWidth] = useState(80);
  const lastStepRef = useRef<number>(-1);

  const clamped = Math.min(1, Math.max(0, progress));

  const updateFromLocationX = useCallback(
    (locationX: number) => {
      const width = Math.max(1, trackWidth);
      const next = Math.min(1, Math.max(0, locationX / width));
      const quantizedStep = Math.round(next * 10);
      if (quantizedStep !== lastStepRef.current) {
        lastStepRef.current = quantizedStep;
        triggerControlHaptic(hapticsEnabled);
      }
      onChangeProgress(next);
    },
    [hapticsEnabled, onChangeProgress, trackWidth]
  );

  const handleTrackLayout = useCallback((event: LayoutChangeEvent) => {
    const { width } = event.nativeEvent.layout;
    if (width > 0) {
      setTrackWidth(width);
    }
  }, []);

  const handleResponder = useCallback(
    (event: GestureResponderEvent) => {
      updateFromLocationX(event.nativeEvent.locationX);
    },
    [updateFromLocationX]
  );

  const thumbOffset = Math.max(
    0,
    Math.min(trackWidth - 7, clamped * (trackWidth - 7))
  );

  return (
    <View style={styles.sliderBlock}>
      <View style={styles.sliderHeader}>
        <Text style={[styles.sliderLabel, { fontFamily }]}>{label}</Text>
        <Text style={[styles.sliderValue, { fontFamily }]}>{valueLabel}</Text>
      </View>

      <View
        onLayout={handleTrackLayout}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={handleResponder}
        onResponderMove={handleResponder}
        style={styles.trackArea}
      >
        <View pointerEvents="none" style={styles.trackLine} />
        <View pointerEvents="none" style={styles.ticksRow}>
          {Array.from({ length: TICK_COUNT }).map((_, idx) => {
            const isMajor = idx === 0 || idx === 5 || idx === TICK_COUNT - 1;
            const isLit = idx / (TICK_COUNT - 1) <= clamped + 0.04;
            return (
              <View
                key={`tick-${idx}`}
                style={[
                  styles.tick,
                  isMajor ? styles.tickMajor : styles.tickMinor,
                  isLit ? styles.tickActive : styles.tickInactive,
                ]}
              />
            );
          })}
        </View>

        <View pointerEvents="none" style={[styles.thumb, { left: thumbOffset }]} />
      </View>
    </View>
  );
}

const INTENSITY_ORDER: LampIntensity[] = ["low", "med", "high"];

function intensityToProgress(intensity: LampIntensity): number {
  if (intensity === "low") return 0;
  if (intensity === "med") return 0.5;
  return 1;
}

function progressToIntensity(progress: number): LampIntensity {
  if (progress < 0.33) return "low";
  if (progress < 0.68) return "med";
  return "high";
}

function formatIntensityLabel(intensity: LampIntensity): string {
  if (intensity === "low") return "Low";
  if (intensity === "med") return "Med";
  return "High";
}

export const PlatenControls = React.memo(function PlatenControls({
  lamp,
  onChangeLamp,
  fontLoaded,
  floating = false,
}: PlatenControlsProps) {
  const fontFamily = fontLoaded ? TYPEWRITER_FONT_FAMILY : FALLBACK_MONO_FONT;

  const handleIntensityProgress = useCallback(
    (p: number) => {
      const nextIntensity = progressToIntensity(p);
      if (nextIntensity !== lamp.intensity) {
        onChangeLamp({ ...lamp, intensity: nextIntensity });
      }
    },
    [lamp, onChangeLamp]
  );

  const handleSpreadProgress = useCallback(
    (p: number) => {
      const nextSpread = Math.round(80 + p * (170 - 80));
      if (nextSpread !== lamp.spread) {
        onChangeLamp({ ...lamp, spread: nextSpread });
      }
    },
    [lamp, onChangeLamp]
  );

  const handleReachProgress = useCallback(
    (p: number) => {
      const nextReach = Math.round(110 + p * (260 - 110));
      if (nextReach !== lamp.reach) {
        onChangeLamp({ ...lamp, reach: nextReach });
      }
    },
    [lamp, onChangeLamp]
  );

  const handleCycleIntensity = useCallback(() => {
    triggerControlHaptic(lamp.hapticsEnabled);
    const currentIdx = INTENSITY_ORDER.indexOf(lamp.intensity);
    const nextIntensity =
      INTENSITY_ORDER[(currentIdx + 1) % INTENSITY_ORDER.length];
    onChangeLamp({ ...lamp, intensity: nextIntensity });
  }, [lamp, onChangeLamp]);

  const spreadProgress = (lamp.spread - 80) / (170 - 80);
  const reachProgress = (lamp.reach - 110) / (260 - 110);

  return (
    <View style={[styles.container, floating ? styles.floating : styles.docked]}>
      <View style={styles.slidersRow}>
        <TickSlider
          label="LIGHT"
          valueLabel={formatIntensityLabel(lamp.intensity)}
          progress={intensityToProgress(lamp.intensity)}
          onChangeProgress={handleIntensityProgress}
          fontFamily={fontFamily}
          hapticsEnabled={lamp.hapticsEnabled}
        />

        <TickSlider
          label="SPREAD"
          valueLabel={`${lamp.spread}°`}
          progress={spreadProgress}
          onChangeProgress={handleSpreadProgress}
          fontFamily={fontFamily}
          hapticsEnabled={lamp.hapticsEnabled}
        />

        <TickSlider
          label="REACH"
          valueLabel={`${lamp.reach}%`}
          progress={reachProgress}
          onChangeProgress={handleReachProgress}
          fontFamily={fontFamily}
          hapticsEnabled={lamp.hapticsEnabled}
        />

        <Pressable
          onPress={handleCycleIntensity}
          accessibilityLabel="Cycle lamp brightness"
          style={({ pressed }) => [
            styles.dialButton,
            pressed && styles.dialButtonPressed,
          ]}
        >
          <Svg width={28} height={28} viewBox="0 0 28 28">
            <Circle
              cx={14}
              cy={14}
              r={5}
              fill={
                lamp.intensity === "high"
                  ? "#F5E1AE"
                  : lamp.intensity === "med"
                  ? "#C4B188"
                  : "#7C7564"
              }
            />
            {Array.from({ length: 8 }).map((_, idx) => {
              const angle = (idx * Math.PI) / 4;
              const x1 = 14 + Math.cos(angle) * 8;
              const y1 = 14 + Math.sin(angle) * 8;
              const x2 = 14 + Math.cos(angle) * 11.2;
              const y2 = 14 + Math.sin(angle) * 11.2;
              return (
                <Line
                  key={`ray-${idx}`}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={lamp.intensity === "low" ? "#6C685F" : "#C8BC9E"}
                  strokeWidth={1.3}
                  strokeLinecap="round"
                />
              );
            })}
          </Svg>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
  },
  docked: {
    backgroundColor: "#141413",
    borderTopWidth: 1,
    borderTopColor: "rgba(255, 240, 200, 0.06)",
  },
  floating: {
    marginHorizontal: 16,
    marginBottom: 10,
    borderRadius: 24,
    backgroundColor: "rgba(62, 58, 50, 0.62)",
    borderWidth: 1,
    borderColor: "rgba(235, 222, 188, 0.22)",
  },
  slidersRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  sliderBlock: {
    flex: 1,
    gap: 6,
  },
  sliderHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sliderLabel: {
    fontSize: 10,
    letterSpacing: 1.1,
    color: "#9A9488",
  },
  sliderValue: {
    fontSize: 10.5,
    color: "#D8D0BE",
  },
  trackArea: {
    height: 24,
    justifyContent: "center",
    position: "relative",
  },
  trackLine: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: "rgba(255, 245, 215, 0.16)",
  },
  ticksRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
  },
  tick: {
    width: 1,
  },
  tickMajor: {
    height: 10,
  },
  tickMinor: {
    height: 6,
  },
  tickActive: {
    backgroundColor: "rgba(235, 222, 188, 0.55)",
  },
  tickInactive: {
    backgroundColor: "rgba(255, 255, 255, 0.14)",
  },
  thumb: {
    position: "absolute",
    width: 7,
    height: 15,
    borderRadius: 1.5,
    backgroundColor: "#EFE8D6",
    borderWidth: 0.5,
    borderColor: "#141413",
    shadowColor: "#F5DFAA",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 3,
  },
  dialButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(29, 28, 25, 0.72)",
    borderWidth: 1,
    borderColor: "rgba(245, 225, 174, 0.22)",
  },
  dialButtonPressed: {
    opacity: 0.75,
    transform: [{ scale: 0.95 }],
  },
});
