import {
  CourierPrime_400Regular,
  CourierPrime_700Bold,
  useFonts,
} from "@expo-google-fonts/courier-prime";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Keyboard,
  LayoutChangeEvent,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { PlatenControls } from "@/components/PlatenControls";
import { PlatenPaperStage } from "@/components/PlatenPaperStage";
import { useKeyboardHeightSV } from "@/hooks/useKeyboardHeightSV";
import {
  getNoteById,
  loadLampSettings,
  saveLampSettings,
  upsertNoteContent,
} from "@/storage/notes-store";
import { DEFAULT_LAMP_SETTINGS, LampSettings } from "@/types/note";
import {
  FALLBACK_MONO_FONT,
  formatGroupedNumber,
  triggerControlHaptic,
  TYPEWRITER_FONT_FAMILY,
} from "@/utils/typewriter";

const PAGE_TARGET_CHARS = 3000;

export default function NoteEditorScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const noteId = Array.isArray(params.id) ? params.id[0] : params.id;

  const [fontsLoaded] = useFonts({
    CourierPrime_400Regular,
    CourierPrime_700Bold,
  });

  const [content, setContent] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isEditorFocused, setIsEditorFocused] = useState(false);
  const [lamp, setLamp] = useState<LampSettings>(DEFAULT_LAMP_SETTINGS);

  const rootHeightSV = useSharedValue(0);
  const rootMaxHeightSV = useSharedValue(0);
  const restBottomPaddingSV = useSharedValue(Math.max(8, insets.bottom));
  const animatedKeyboard = useKeyboardHeightSV();

  const latestContentRef = useRef("");
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lampSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;

    async function hydrate() {
      const [note, storedLamp] = await Promise.all([
        noteId ? getNoteById(noteId) : Promise.resolve(null),
        loadLampSettings(),
      ]);
      if (!active) return;

      const initialText = note?.content ?? "";
      latestContentRef.current = initialText;
      setContent(initialText);
      setLamp(storedLamp);
      setLoaded(true);
    }

    hydrate();
    return () => {
      active = false;
    };
  }, [noteId]);

  const flushSave = useCallback(async () => {
    if (!noteId || !dirtyRef.current) return;
    dirtyRef.current = false;
    await upsertNoteContent(noteId, latestContentRef.current);
  }, [noteId]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        if (lampSaveTimerRef.current) {
          clearTimeout(lampSaveTimerRef.current);
          lampSaveTimerRef.current = null;
        }
        flushSave().catch(() => {});
      }
    });
    return () => {
      sub.remove();
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      if (lampSaveTimerRef.current) {
        clearTimeout(lampSaveTimerRef.current);
      }
      if (noteId && dirtyRef.current) {
        upsertNoteContent(noteId, latestContentRef.current).catch(() => {});
      }
    };
  }, [flushSave, noteId]);

  const handleChangeText = useCallback(
    (nextText: string) => {
      setContent(nextText);
      latestContentRef.current = nextText;
      dirtyRef.current = true;
      setIsSaving(true);

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }

      saveTimerRef.current = setTimeout(async () => {
        if (!noteId) return;
        dirtyRef.current = false;
        await upsertNoteContent(noteId, latestContentRef.current);
        setIsSaving(false);
      }, 220);
    },
    [noteId]
  );

  const handleChangeLamp = useCallback((nextLamp: LampSettings) => {
    setLamp(nextLamp);
    if (lampSaveTimerRef.current) {
      clearTimeout(lampSaveTimerRef.current);
    }
    lampSaveTimerRef.current = setTimeout(() => {
      saveLampSettings(nextLamp).catch(() => {});
    }, 180);
  }, []);

  const handleToggleHaptics = useCallback(() => {
    const nextHaptics = !lamp.hapticsEnabled;
    triggerControlHaptic(nextHaptics);
    handleChangeLamp({ ...lamp, hapticsEnabled: nextHaptics });
  }, [lamp, handleChangeLamp]);

  const handleToggleSound = useCallback(() => {
    const nextSound = !lamp.soundEnabled;
    triggerControlHaptic(lamp.hapticsEnabled);
    handleChangeLamp({ ...lamp, soundEnabled: nextSound });
  }, [lamp, handleChangeLamp]);

  const handleBack = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await flushSave();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  }, [flushSave, router]);

  const handleShare = useCallback(async () => {
    try {
      await Share.share({
        message: latestContentRef.current,
      });
    } catch {
      // User dismissed or share unavailable
    }
  }, []);

  const handleDismissKeyboard = useCallback(() => {
    Keyboard.dismiss();
  }, []);

  const fontFamily = fontsLoaded ? TYPEWRITER_FONT_FAMILY : FALLBACK_MONO_FONT;
  const charCountLabel =
    content.length <= PAGE_TARGET_CHARS
      ? `${formatGroupedNumber(content.length)} / ${formatGroupedNumber(PAGE_TARGET_CHARS)}`
      : `${formatGroupedNumber(content.length)} chars`;

  useEffect(() => {
    restBottomPaddingSV.set(Math.max(8, insets.bottom));
  }, [insets.bottom, restBottomPaddingSV]);

  const handleRootLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { height } = event.nativeEvent.layout;
      if (height > 0) {
        rootHeightSV.set(height);
        if (height > rootMaxHeightSV.get()) {
          rootMaxHeightSV.set(height);
        }
      }
    },
    [rootHeightSV, rootMaxHeightSV]
  );

  const bottomControlsAnimatedStyle = useAnimatedStyle(() => {
    const kbH = animatedKeyboard.height.value;
    const osShrankBy = Math.max(0, rootMaxHeightSV.value - rootHeightSV.value);
    const effectiveKbOffset = Math.max(0, kbH - osShrankBy);
    const closedRestOffset = Math.max(0, restBottomPaddingSV.value - kbH);
    const liftY = effectiveKbOffset + closedRestOffset;
    return {
      transform: [{ translateY: -liftY }],
    };
  });

  const topHeaderHeight = insets.top + 52;
  const controlsReserved = isEditorFocused ? 84 : 88 + insets.bottom;

  return (
    <View style={styles.root} onLayout={handleRootLayout}>
      <View style={styles.flex}>
        {/* Full-Screen Platen Stage */}
        <View style={styles.flex}>
          {loaded && (
            <PlatenPaperStage
              value={content}
              onChangeText={handleChangeText}
              lamp={lamp}
              fontLoaded={fontsLoaded}
              topInsetPadding={topHeaderHeight}
              bottomReservedHeight={controlsReserved}
              onFocusChange={setIsEditorFocused}
              keyboardHeightSV={animatedKeyboard.height}
              keyboardStateSV={animatedKeyboard.state}
            />
          )}

          {/* Floating Transparent Top Header */}
          <Pressable
            onPress={handleDismissKeyboard}
            accessible={false}
            style={[styles.floatingTopBar, { paddingTop: insets.top + 8 }]}
          >
            <Pressable
              onPress={handleBack}
              hitSlop={12}
              accessibilityLabel="Back to notes"
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.iconButtonPressed,
              ]}
            >
              <Svg width={20} height={20} viewBox="0 0 24 24">
                <Path
                  d="M19 12H5M11 6l-6 6 6 6"
                  fill="none"
                  stroke="#C4BEB0"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Pressable>

            <View style={styles.rightActions}>
              {isSaving && <View style={styles.savingDot} />}
              <Text style={[styles.counterText, { fontFamily }]}>
                {charCountLabel}
              </Text>

              <Pressable
                onPress={handleToggleSound}
                hitSlop={8}
                accessibilityLabel={
                  lamp.soundEnabled
                    ? "Mute typewriter key sound"
                    : "Enable typewriter key sound"
                }
                style={({ pressed }) => [
                  styles.hapticsChip,
                  !lamp.soundEnabled && styles.hapticsChipOff,
                  pressed && styles.iconButtonPressed,
                ]}
              >
                <Svg width={13} height={13} viewBox="0 0 24 24">
                  <Path
                    d="M11 5L6 9H2v6h4l5 4V5z"
                    fill="none"
                    stroke={lamp.soundEnabled ? "#D3C5A2" : "#7E796F"}
                    strokeWidth={1.8}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {lamp.soundEnabled ? (
                    <Path
                      d="M15.54 8.46a5 5 0 0 1 0 7.07M18.6 5.4a9 9 0 0 1 0 13.2"
                      fill="none"
                      stroke="#D3C5A2"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : (
                    <Path
                      d="M22 9l-6 6M16 9l6 6"
                      fill="none"
                      stroke="#7E796F"
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                </Svg>
              </Pressable>

              <Pressable
                onPress={handleToggleHaptics}
                hitSlop={8}
                accessibilityLabel="Toggle keystroke haptics"
                style={({ pressed }) => [
                  styles.hapticsChip,
                  !lamp.hapticsEnabled && styles.hapticsChipOff,
                  pressed && styles.iconButtonPressed,
                ]}
              >
                <Text
                  style={[
                    styles.hapticsText,
                    { fontFamily },
                    !lamp.hapticsEnabled && styles.hapticsTextOff,
                  ]}
                >
                  {lamp.hapticsEnabled ? "TAP" : "MUTE"}
                </Text>
              </Pressable>

              <Pressable
                onPress={handleShare}
                hitSlop={10}
                accessibilityLabel="Share note"
                style={({ pressed }) => [
                  styles.iconButton,
                  pressed && styles.iconButtonPressed,
                ]}
              >
                <Svg width={19} height={19} viewBox="0 0 24 24">
                  <Path
                    d="M12 3v12M7 8l5-5 5 5M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"
                    fill="none"
                    stroke="#C4BEB0"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
              </Pressable>
            </View>
          </Pressable>

          {/* Floating Mechanical Lamp Controls */}
          <Animated.View
            pointerEvents="box-none"
            style={[styles.bottomControlsAnchor, bottomControlsAnimatedStyle]}
          >
            <PlatenControls
              lamp={lamp}
              onChangeLamp={handleChangeLamp}
              fontLoaded={fontsLoaded}
              floating
            />
          </Animated.View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#26241F",
  },
  flex: {
    flex: 1,
  },
  floatingTopBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingBottom: 10,
    zIndex: 20,
  },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  iconButtonPressed: {
    opacity: 0.65,
  },
  rightActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  savingDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: "#E8A64E",
  },
  counterText: {
    fontSize: 12,
    color: "#B6B0A2",
  },
  hapticsChip: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: "rgba(245, 225, 174, 0.25)",
    backgroundColor: "rgba(245, 225, 174, 0.08)",
  },
  hapticsChipOff: {
    borderColor: "rgba(255, 255, 255, 0.12)",
    backgroundColor: "transparent",
  },
  hapticsText: {
    fontSize: 9,
    letterSpacing: 0.8,
    color: "#D3C5A2",
  },
  hapticsTextOff: {
    color: "#7E796F",
  },
  bottomControlsAnchor: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
  },
});
