import {
  CourierPrime_400Regular,
  CourierPrime_700Bold,
  useFonts,
} from "@expo-google-fonts/courier-prime";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  BackHandler,
  Keyboard,
  LayoutChangeEvent,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { PlatenControls } from "@/components/PlatenControls";
import { PlatenHomeSheet } from "@/components/PlatenHomeSheet";
import {
  PlatenPaperStage,
  PlatenStageMode,
} from "@/components/PlatenPaperStage";
import { useKeyboardHeightSV } from "@/hooks/useKeyboardHeightSV";
import {
  createNote,
  deleteNoteById,
  getNoteHeadline,
  loadLampSettings,
  loadNotes,
  markOnboardingSeen,
  saveLampSettings,
  upsertNoteContent,
} from "@/storage/notes-store";
import { DEFAULT_LAMP_SETTINGS, LampSettings, Note } from "@/types/note";
import {
  FALLBACK_MONO_FONT,
  formatGroupedNumber,
  triggerControlHaptic,
  TYPEWRITER_FONT_FAMILY,
} from "@/utils/typewriter";

const PAGE_TARGET_CHARS = 3000;
const ONBOARDING_TEXT = "Welcome to your space.";
const ONBOARDING_DELAYS_MS = [
  480, 105, 85, 80, 95, 88, 92, 145, 95, 85, 140, 100, 88, 84, 92, 150, 98,
  86, 82, 88, 94, 115,
];
const ONBOARDING_HOLD_MS = 650;

let welcomePlayedThisLaunch = false;

export default function PlatenDeskScreen() {
  const insets = useSafeAreaInsets();
  const [fontsLoaded] = useFonts({
    CourierPrime_400Regular,
    CourierPrime_700Bold,
  });

  const [ready, setReady] = useState(false);
  const [stageMode, setStageMode] = useState<PlatenStageMode>(() =>
    welcomePlayedThisLaunch ? "home" : "onboarding"
  );
  const [notes, setNotes] = useState<Note[]>([]);
  const [lamp, setLamp] = useState<LampSettings>(DEFAULT_LAMP_SETTINGS);

  const [onboardingText, setOnboardingText] = useState("");
  const [onboardingBent, setOnboardingBent] = useState(false);

  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isEditorFocused, setIsEditorFocused] = useState(false);

  const latestContentRef = useRef("");
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lampSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onboardingFinishedRef = useRef(welcomePlayedThisLaunch);

  const editorChromeOpacity = useSharedValue(0);
  const rootHeightSV = useSharedValue(0);
  const rootMaxHeightSV = useSharedValue(0);
  const restBottomPaddingSV = useSharedValue(Math.max(8, insets.bottom));
  const animatedKeyboard = useKeyboardHeightSV();

  useEffect(() => {
    let active = true;

    async function hydrate() {
      const [items, storedLamp] = await Promise.all([
        loadNotes(),
        loadLampSettings(),
      ]);
      if (!active) return;

      setNotes(items);
      setLamp(storedLamp);
      setReady(true);
    }

    hydrate();
    return () => {
      active = false;
    };
  }, []);

  const finishOnboarding = useCallback(() => {
    if (onboardingFinishedRef.current) return;
    onboardingFinishedRef.current = true;
    welcomePlayedThisLaunch = true;
    setOnboardingBent(false);
    markOnboardingSeen().catch(() => {});
    setStageMode("home");
  }, []);

  useEffect(() => {
    if (stageMode !== "onboarding") return;
    const timers: ReturnType<typeof setTimeout>[] = [];

    timers.push(
      setTimeout(() => {
        setOnboardingBent(true);
      }, 90)
    );

    let elapsed = 0;
    for (let i = 0; i < ONBOARDING_TEXT.length; i += 1) {
      elapsed += ONBOARDING_DELAYS_MS[i] ?? 100;
      const sliceEnd = i + 1;
      timers.push(
        setTimeout(() => {
          setOnboardingText(ONBOARDING_TEXT.slice(0, sliceEnd));
        }, elapsed)
      );
    }

    timers.push(
      setTimeout(() => {
        finishOnboarding();
      }, elapsed + ONBOARDING_HOLD_MS)
    );

    return () => {
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [stageMode, finishOnboarding]);

  useEffect(() => {
    editorChromeOpacity.set(
      withTiming(stageMode === "editor" ? 1 : 0, {
        duration: stageMode === "editor" ? 280 : 180,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
      })
    );
  }, [stageMode, editorChromeOpacity]);

  const flushSave = useCallback(async () => {
    if (!activeNoteId || !dirtyRef.current) return;
    dirtyRef.current = false;
    const updated = await upsertNoteContent(
      activeNoteId,
      latestContentRef.current
    );
    setNotes((prev) =>
      [updated, ...prev.filter((item) => item.id !== updated.id)].sort(
        (a, b) => b.updatedAt - a.updatedAt
      )
    );
  }, [activeNoteId]);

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
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (lampSaveTimerRef.current) clearTimeout(lampSaveTimerRef.current);
    };
  }, [flushSave]);

  const handleOpenNote = useCallback((note: Note) => {
    latestContentRef.current = note.content;
    dirtyRef.current = false;
    setActiveNoteId(note.id);
    setEditorContent(note.content);
    setIsSaving(false);
    setIsEditorFocused(false);
    setStageMode("editor");
  }, []);

  const handleCreateNote = useCallback(async () => {
    const created = await createNote("");
    setNotes((prev) => [created, ...prev]);
    handleOpenNote(created);
  }, [handleOpenNote]);

  const performDelete = useCallback(async (id: string) => {
    const updated = await deleteNoteById(id);
    setNotes(updated);
  }, []);

  const handleSwipeDelete = useCallback(
    (note: Note) => {
      performDelete(note.id);
    },
    [performDelete]
  );

  const handleDeletePrompt = useCallback(
    (note: Note) => {
      const headline = getNoteHeadline(note.content);
      if (Platform.OS === "web") {
        const confirmed =
          typeof window !== "undefined"
            ? window.confirm(`Delete "${headline}" from this device?`)
            : true;
        if (confirmed) {
          performDelete(note.id);
        }
        return;
      }

      Alert.alert(
        "Discard sheet?",
        `"${headline}" will be removed from device memory.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Discard",
            style: "destructive",
            onPress: () => {
              performDelete(note.id);
            },
          },
        ]
      );
    },
    [performDelete]
  );

  const handleChangeText = useCallback(
    (nextText: string) => {
      setEditorContent(nextText);
      latestContentRef.current = nextText;
      dirtyRef.current = true;
      setIsSaving(true);

      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }

      const targetId = activeNoteId;
      saveTimerRef.current = setTimeout(async () => {
        if (!targetId) return;
        dirtyRef.current = false;
        const updated = await upsertNoteContent(
          targetId,
          latestContentRef.current
        );
        setNotes((prev) =>
          [updated, ...prev.filter((item) => item.id !== updated.id)].sort(
            (a, b) => b.updatedAt - a.updatedAt
          )
        );
        setIsSaving(false);
      }, 220);
    },
    [activeNoteId]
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

  const handleBackToHome = useCallback(async () => {
    Keyboard.dismiss();
    setIsEditorFocused(false);
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await flushSave();
    setIsSaving(false);
    setStageMode("home");
  }, [flushSave]);

  useEffect(() => {
    if (stageMode !== "editor") return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        handleBackToHome();
        return true;
      }
    );
    return () => subscription.remove();
  }, [stageMode, handleBackToHome]);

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

  const editorChromeStyle = useAnimatedStyle(() => ({
    opacity: editorChromeOpacity.value,
  }));

  const bottomControlsAnimatedStyle = useAnimatedStyle(() => {
    const kbH = animatedKeyboard.height.value;
    const osShrankBy = Math.max(0, rootMaxHeightSV.value - rootHeightSV.value);
    const effectiveKbOffset = Math.max(0, kbH - osShrankBy);
    const closedRestOffset = Math.max(0, restBottomPaddingSV.value - kbH);
    const liftY = effectiveKbOffset + closedRestOffset;
    return {
      opacity: editorChromeOpacity.value,
      transform: [{ translateY: -liftY }],
    };
  });

  const homeContent = useMemo(
    () => (
      <PlatenHomeSheet
        notes={notes}
        isLoaded={ready}
        fontLoaded={fontsLoaded}
        hapticsEnabled={lamp.hapticsEnabled}
        onCreateNote={handleCreateNote}
        onSelectNote={handleOpenNote}
        onDeleteNote={handleDeletePrompt}
        onSwipeDeleteNote={handleSwipeDelete}
      />
    ),
    [
      notes,
      ready,
      fontsLoaded,
      lamp.hapticsEnabled,
      handleCreateNote,
      handleOpenNote,
      handleDeletePrompt,
      handleSwipeDelete,
    ]
  );

  const fontFamily = fontsLoaded ? TYPEWRITER_FONT_FAMILY : FALLBACK_MONO_FONT;
  const charCountLabel =
    editorContent.length <= PAGE_TARGET_CHARS
      ? `${formatGroupedNumber(editorContent.length)} / ${formatGroupedNumber(PAGE_TARGET_CHARS)}`
      : `${formatGroupedNumber(editorContent.length)} chars`;

  const topHeaderHeight = insets.top + 52;
  const controlsReserved = isEditorFocused ? 84 : 88 + insets.bottom;
  const stageValue = stageMode === "editor" ? editorContent : onboardingText;
  const isEditorActive = stageMode === "editor";

  return (
    <View style={styles.root} onLayout={handleRootLayout}>
      <View style={styles.flex}>
        <PlatenPaperStage
          value={stageValue}
          onChangeText={handleChangeText}
          lamp={lamp}
          fontLoaded={fontsLoaded}
          stageMode={stageMode}
          noteKey={activeNoteId ?? "home"}
          previewFocused={onboardingBent}
          topInsetPadding={
            stageMode === "onboarding"
              ? Math.max(44, insets.top + 12)
              : topHeaderHeight
          }
          bottomReservedHeight={isEditorActive ? controlsReserved : 0}
          onFocusChange={setIsEditorFocused}
          keyboardHeightSV={animatedKeyboard.height}
          keyboardStateSV={animatedKeyboard.state}
          onSwipeBack={handleBackToHome}
          homeContent={homeContent}
        />

          {/* Optional tap-to-skip surface during onboarding */}
          {stageMode === "onboarding" && (
            <Pressable
              onPress={finishOnboarding}
              accessible={false}
              style={styles.onboardingSkipOverlay}
            />
          )}

          {/* Editor Floating Top Header */}
          <Animated.View
            pointerEvents={isEditorActive ? "box-none" : "none"}
            style={[
              styles.floatingTopBarWrap,
              { paddingTop: insets.top + 8 },
              editorChromeStyle,
            ]}
          >
            <Pressable
              onPress={handleDismissKeyboard}
              accessible={false}
              style={styles.floatingTopBar}
            >
              <Pressable
                onPress={handleBackToHome}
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
          </Animated.View>

          {/* Bottom Lamp & Spread Controls (shown only on Editor) */}
          <Animated.View
            pointerEvents={isEditorActive ? "box-none" : "none"}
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
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#141413",
  },
  flex: {
    flex: 1,
  },
  onboardingSkipOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 30,
  },
  floatingTopBarWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  floatingTopBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingBottom: 10,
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
