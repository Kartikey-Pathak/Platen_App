import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  LayoutChangeEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  GestureDetector,
  useNativeGesture,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import {
  formatRelativeDate,
  getNoteExcerpt,
  getNoteHeadline,
} from "@/storage/notes-store";
import { Note } from "@/types/note";
import {
  FALLBACK_MONO_FONT,
  triggerControlHaptic,
  TYPEWRITER_FONT_BOLD,
  TYPEWRITER_FONT_FAMILY,
} from "@/utils/typewriter";

interface PlatenHomeSheetProps {
  notes: Note[];
  isLoaded: boolean;
  fontLoaded: boolean;
  hapticsEnabled: boolean;
  onCreateNote: () => void;
  onSelectNote: (note: Note) => void;
  onDeleteNote: (note: Note) => void;
  onSwipeDeleteNote: (note: Note) => void;
}

interface SwipeableSheetRowProps {
  item: Note;
  serial: string;
  fontRegular: string | undefined;
  fontBold: string | undefined;
  hapticsEnabled: boolean;
  onSelect: (note: Note) => void;
  onDeletePrompt: (note: Note) => void;
  onSwipeDelete: (note: Note) => void;
}

const DELETE_THRESHOLD_RATIO = 0.4;
/** Pull distance (~30% of upper paper area) to arm new sheet creation. */
const PULL_ARM_RAW_PX = 112;
const PULL_DAMPING = 0.62;
const PULL_MAX_VISUAL_PX = 128;
const PULL_ARM_VISUAL_PX = PULL_ARM_RAW_PX * PULL_DAMPING;

function triggerSwipeHaptic(
  enabled: boolean,
  kind: "start" | "threshold" | "delete"
): void {
  if (!enabled || Platform.OS === "web") return;
  if (kind === "start") {
    Haptics.selectionAsync().catch(() => {});
    return;
  }
  const style =
    kind === "delete"
      ? Haptics.ImpactFeedbackStyle.Medium
      : Haptics.ImpactFeedbackStyle.Light;
  Haptics.impactAsync(style).catch(() => {});
}

function formatMonthYear(timestamp: number): string {
  const date = new Date(timestamp);
  const month = date
    .toLocaleString("en-US", { month: "short" })
    .toUpperCase();
  return `${month} ${date.getFullYear()}`;
}

const SwipeableSheetRow = React.memo(function SwipeableSheetRow({
  item,
  serial,
  fontRegular,
  fontBold,
  hapticsEnabled,
  onSelect,
  onDeletePrompt,
  onSwipeDelete,
}: SwipeableSheetRowProps) {
  const headline = getNoteHeadline(item.content);
  const excerpt = getNoteExcerpt(item.content);

  const rowWidthSV = useSharedValue(340);
  const rowHeightSV = useSharedValue(0);
  const translateX = useSharedValue(0);
  const isDeletingSV = useSharedValue(false);
  const collapseProgress = useSharedValue(1);
  const crossedThresholdSV = useSharedValue(false);
  const hapticsEnabledSV = useSharedValue(hapticsEnabled);

  useEffect(() => {
    hapticsEnabledSV.set(hapticsEnabled);
  }, [hapticsEnabled, hapticsEnabledSV]);

  const swipeDeleteRef = useRef(onSwipeDelete);
  useEffect(() => {
    swipeDeleteRef.current = onSwipeDelete;
  }, [onSwipeDelete]);

  const commitDelete = useCallback(
    (note: Note) => {
      swipeDeleteRef.current(note);
    },
    []
  );

  const handleRowLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      if (width > 0) {
        rowWidthSV.set(width);
      }
      if (height > 0 && !isDeletingSV.get()) {
        rowHeightSV.set(height);
      }
    },
    [isDeletingSV, rowHeightSV, rowWidthSV]
  );

  const panGesture = usePanGesture({
    activeOffsetX: [-12, 12],
    failOffsetY: [-8, 8],
    onActivate: () => {
      "worklet";
      if (isDeletingSV.get()) return;
      crossedThresholdSV.set(false);
      scheduleOnRN(triggerSwipeHaptic, hapticsEnabledSV.get(), "start");
    },
    onUpdate: (event) => {
      "worklet";
      if (isDeletingSV.get()) return;
      const width = Math.max(120, rowWidthSV.get());
      const nextX = Math.max(-width, Math.min(0, event.translationX));
      translateX.set(nextX);

      const crossed = Math.abs(nextX) >= width * DELETE_THRESHOLD_RATIO;
      if (crossed !== crossedThresholdSV.get()) {
        crossedThresholdSV.set(crossed);
        scheduleOnRN(triggerSwipeHaptic, hapticsEnabledSV.get(), "threshold");
      }
    },
    onDeactivate: () => {
      "worklet";
      if (isDeletingSV.get()) return;
      const width = Math.max(120, rowWidthSV.get());
      const currentX = translateX.get();
      const shouldDelete = Math.abs(currentX) >= width * DELETE_THRESHOLD_RATIO;

      if (shouldDelete) {
        isDeletingSV.set(true);
        scheduleOnRN(triggerSwipeHaptic, hapticsEnabledSV.get(), "delete");
        translateX.set(
          withTiming(
            -width,
            {
              duration: 210,
              easing: Easing.out(Easing.cubic),
            },
            (finished) => {
              "worklet";
              if (finished) {
                collapseProgress.set(
                  withTiming(
                    0,
                    {
                      duration: 190,
                      easing: Easing.inOut(Easing.cubic),
                    },
                    (collapsed) => {
                      "worklet";
                      if (collapsed) {
                        scheduleOnRN(commitDelete, item);
                      }
                    }
                  )
                );
              }
            }
          )
        );
        return;
      }

      crossedThresholdSV.set(false);
      translateX.set(
        withSpring(0, {
          damping: 20,
          stiffness: 280,
          mass: 0.65,
        })
      );
    },
  });

  const outerAnimatedStyle = useAnimatedStyle(() => {
    if (!isDeletingSV.get() || rowHeightSV.get() <= 0) {
      return {};
    }
    return {
      height: collapseProgress.get() * rowHeightSV.get(),
      opacity: collapseProgress.get(),
    };
  });

  const rowAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.get() }],
  }));

  const revealAnimatedStyle = useAnimatedStyle(() => {
    const revealW = Math.max(0, -translateX.get());
    const width = Math.max(120, rowWidthSV.get());
    const ratio = revealW / width;
    const isArmed = ratio >= DELETE_THRESHOLD_RATIO;

    return {
      opacity: Math.min(1, revealW / 18),
      backgroundColor: isArmed ? "#E03A34" : "rgba(205, 52, 46, 0.88)",
      transform: [{ translateX: width - revealW }],
    };
  });

  const iconAnimatedStyle = useAnimatedStyle(() => {
    const revealW = Math.max(0, -translateX.get());
    const width = Math.max(120, rowWidthSV.get());
    const isArmed = revealW >= width * DELETE_THRESHOLD_RATIO;

    return {
      opacity: Math.min(1, Math.max(0, (revealW - 14) / 28)),
      transform: [
        { translateX: (revealW - width) * 0.5 },
        {
          scale: withSpring(isArmed ? 1.14 : 0.94, {
            damping: 16,
            stiffness: 320,
          }),
        },
      ],
    };
  });

  return (
    <Animated.View
      onLayout={handleRowLayout}
      style={[styles.rowOuter, outerAnimatedStyle]}
    >
      {/* Expanding light-red delete reveal anchored to the right edge */}
      <Animated.View
        pointerEvents="none"
        style={[styles.deleteRevealWrap, revealAnimatedStyle]}
      >
        <Animated.View style={iconAnimatedStyle}>
          <Svg width={20} height={20} viewBox="0 0 24 24">
            <Path
              d="M4 7h16M10 4h4M6 7l1 13a1.5 1.5 0 0 0 1.5 1.4h7A1.5 1.5 0 0 0 17 20l1-13M10 11v6M14 11v6"
              fill="none"
              stroke="#FFF4F2"
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Animated.View>
      </Animated.View>

      <GestureDetector gesture={panGesture}>
        <Animated.View style={rowAnimatedStyle}>
          <Pressable
            onPress={() => {
              if (Math.abs(translateX.get()) > 4 || isDeletingSV.get()) return;
              triggerControlHaptic(hapticsEnabled);
              onSelect(item);
            }}
            style={({ pressed }) => [
              styles.sheetRow,
              pressed && styles.sheetRowPressed,
            ]}
          >
            <View style={styles.rowMetaTop}>
              <Text style={[styles.serialText, { fontFamily: fontRegular }]}>
                {serial}
              </Text>

              <View style={styles.rowRightMeta}>
                <Text style={[styles.dateText, { fontFamily: fontRegular }]}>
                  {formatRelativeDate(item.updatedAt)}
                </Text>
                <Pressable
                  onPress={() => {
                    triggerControlHaptic(hapticsEnabled);
                    onDeletePrompt(item);
                  }}
                  hitSlop={10}
                  accessibilityLabel={`Delete ${headline}`}
                  style={({ pressed }) => [
                    styles.deleteBtn,
                    pressed && styles.iconPressed,
                  ]}
                >
                  <Text style={styles.deleteText}>×</Text>
                </Pressable>
              </View>
            </View>

            <Text
              numberOfLines={1}
              style={[styles.headlineText, { fontFamily: fontBold }]}
            >
              {headline}
            </Text>

            {excerpt !== "Empty sheet" && (
              <Text
                numberOfLines={2}
                style={[styles.excerptText, { fontFamily: fontRegular }]}
              >
                {excerpt}
              </Text>
            )}
          </Pressable>
        </Animated.View>
      </GestureDetector>
    </Animated.View>
  );
});

/**
 * Paper-ink home sheets view matching the desk reference: lives transparently on
 * the persistent textured paper and scrolls smoothly behind the center console.
 */
export const PlatenHomeSheet = React.memo(function PlatenHomeSheet({
  notes,
  isLoaded,
  fontLoaded,
  hapticsEnabled,
  onCreateNote,
  onSelectNote,
  onDeleteNote,
  onSwipeDeleteNote,
}: PlatenHomeSheetProps) {
  const insets = useSafeAreaInsets();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pressHapticFiredRef = useRef(false);
  const createNoteRef = useRef(onCreateNote);
  useEffect(() => {
    createNoteRef.current = onCreateNote;
  }, [onCreateNote]);

  const fabScale = useSharedValue(1);
  const fabOpacity = useSharedValue(1);

  const listScrollYSV = useSharedValue(0);
  const pullStartedAtTopSV = useSharedValue(true);
  const pullOffsetY = useSharedValue(0);
  const pullArmedSV = useSharedValue(false);
  const pullHapticsSV = useSharedValue(hapticsEnabled);

  useEffect(() => {
    pullHapticsSV.set(hapticsEnabled);
  }, [hapticsEnabled, pullHapticsSV]);

  const fontRegular = fontLoaded ? TYPEWRITER_FONT_FAMILY : FALLBACK_MONO_FONT;
  const fontBold = fontLoaded ? TYPEWRITER_FONT_BOLD : FALLBACK_MONO_FONT;

  const filteredNotes = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return notes;
    return notes.filter((n) => n.content.toLowerCase().includes(trimmed));
  }, [notes, query]);

  const groupHeading = useMemo(() => {
    const latest = filteredNotes[0]?.updatedAt;
    return latest !== undefined ? formatMonthYear(latest) : "DESK";
  }, [filteredNotes]);

  const triggerFabHaptic = useCallback(() => {
    if (!hapticsEnabled || Platform.OS === "web") return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }, [hapticsEnabled]);

  const handleFabPressIn = useCallback(() => {
    pressHapticFiredRef.current = true;
    triggerFabHaptic();
    fabScale.set(
      withTiming(0.88, { duration: 100, easing: Easing.out(Easing.quad) })
    );
    fabOpacity.set(
      withTiming(0.68, { duration: 100, easing: Easing.out(Easing.quad) })
    );
  }, [fabOpacity, fabScale, triggerFabHaptic]);

  const handleFabPressOut = useCallback(() => {
    fabScale.set(withSpring(1, { damping: 15, stiffness: 320, mass: 0.5 }));
    fabOpacity.set(
      withTiming(1, { duration: 150, easing: Easing.out(Easing.quad) })
    );
  }, [fabOpacity, fabScale]);

  const handleCreatePress = useCallback(() => {
    if (!pressHapticFiredRef.current) {
      triggerFabHaptic();
    }
    pressHapticFiredRef.current = false;
    onCreateNote();
  }, [onCreateNote, triggerFabHaptic]);

  const handleToggleSearch = useCallback(() => {
    triggerControlHaptic(hapticsEnabled);
    setSearchOpen((prev) => {
      if (prev) setQuery("");
      return !prev;
    });
  }, [hapticsEnabled]);

  const triggerPullCreate = useCallback(() => {
    createNoteRef.current();
  }, []);

  const nativeScrollGesture = useNativeGesture();

  const pullPanGesture = usePanGesture({
    simultaneousWith: nativeScrollGesture,
    activeOffsetY: 10,
    failOffsetX: [-12, 12],
    onBegin: () => {
      "worklet";
      pullStartedAtTopSV.set(listScrollYSV.get() <= 2);
    },
    onActivate: () => {
      "worklet";
      if (!pullStartedAtTopSV.get()) return;
      pullArmedSV.set(false);
      scheduleOnRN(triggerSwipeHaptic, pullHapticsSV.get(), "start");
    },
    onUpdate: (event) => {
      "worklet";
      if (!pullStartedAtTopSV.get() || listScrollYSV.get() > 2) return;
      const rawPull = Math.max(0, event.translationY - 10);
      const visualPull = Math.min(PULL_MAX_VISUAL_PX, rawPull * PULL_DAMPING);
      pullOffsetY.set(visualPull);

      const isArmed = visualPull >= PULL_ARM_VISUAL_PX;
      if (isArmed !== pullArmedSV.get()) {
        pullArmedSV.set(isArmed);
        scheduleOnRN(triggerSwipeHaptic, pullHapticsSV.get(), "threshold");
      }
    },
    onDeactivate: () => {
      "worklet";
      const shouldCreate = pullStartedAtTopSV.get() && pullArmedSV.get();
      pullStartedAtTopSV.set(false);
      pullArmedSV.set(false);

      if (shouldCreate) {
        scheduleOnRN(triggerSwipeHaptic, pullHapticsSV.get(), "delete");
        pullOffsetY.set(
          withTiming(
            0,
            { duration: 220, easing: Easing.out(Easing.cubic) },
            (finished) => {
              "worklet";
              if (finished) {
                scheduleOnRN(triggerPullCreate);
              }
            }
          )
        );
        return;
      }

      pullOffsetY.set(
        withSpring(0, { damping: 18, stiffness: 280, mass: 0.6 })
      );
    },
  });

  const listPullAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: pullOffsetY.get() }],
  }));

  const pullIndicatorAnimatedStyle = useAnimatedStyle(() => {
    const pull = pullOffsetY.get();
    const progress = Math.min(1, pull / PULL_ARM_VISUAL_PX);
    return {
      opacity: Math.min(1, pull / 20),
      transform: [
        { translateY: -22 + Math.min(34, pull * 0.42) },
        { scale: 0.84 + progress * 0.16 },
      ],
    };
  });

  const pullCircleFillAnimatedStyle = useAnimatedStyle(() => {
    const pull = pullOffsetY.get();
    const progress = Math.min(1, pull / PULL_ARM_VISUAL_PX);
    const armed = pull >= PULL_ARM_VISUAL_PX;
    return {
      opacity: armed ? 1 : progress * 0.42,
      transform: [
        {
          scale: withSpring(armed ? 1 : Math.max(0.08, progress * 0.72), {
            damping: 16,
            stiffness: 320,
          }),
        },
      ],
    };
  });

  const pullLightArrowStyle = useAnimatedStyle(() => ({
    opacity: pullOffsetY.get() >= PULL_ARM_VISUAL_PX ? 0 : 1,
  }));

  const pullDarkArrowStyle = useAnimatedStyle(() => ({
    opacity: pullOffsetY.get() >= PULL_ARM_VISUAL_PX ? 1 : 0,
  }));

  const fabAnimatedStyle = useAnimatedStyle(() => ({
    opacity: fabOpacity.get(),
    transform: [{ scale: fabScale.get() }],
  }));

  const countLabel = `${filteredNotes.length} ${
    filteredNotes.length === 1 ? "sheet" : "sheets"
  }`;

  return (
    <View style={[styles.container, { paddingTop: insets.top + 8 }]}>
      {/* Top Paper Header */}
      <View style={styles.header}>
        <Text style={[styles.brandTitle, { fontFamily: fontBold }]}>
          PLATEN
        </Text>

        <View style={styles.headerActions}>
          <Pressable
            onPress={handleToggleSearch}
            hitSlop={10}
            accessibilityLabel="Search sheets"
            style={({ pressed }) => [
              styles.searchButton,
              pressed && styles.iconPressed,
            ]}
          >
            <Svg width={20} height={20} viewBox="0 0 24 24">
              <Circle
                cx={11}
                cy={11}
                r={6.5}
                fill="none"
                stroke="#EAE2CA"
                strokeWidth={1.6}
              />
              <Path
                d="M16 16l4.5 4.5"
                fill="none"
                stroke="#EAE2CA"
                strokeWidth={1.6}
                strokeLinecap="round"
              />
            </Svg>
          </Pressable>

          <Animated.View style={fabAnimatedStyle}>
            <Pressable
              onPressIn={handleFabPressIn}
              onPressOut={handleFabPressOut}
              onPress={handleCreatePress}
              accessibilityRole="button"
              accessibilityLabel="Create new sheet"
              style={styles.plusCircleButton}
            >
              <Svg width={22} height={22} viewBox="0 0 24 24">
                <Path
                  d="M12 5v14M5 12h14"
                  fill="none"
                  stroke="#F5DFAA"
                  strokeWidth={1.9}
                  strokeLinecap="round"
                />
              </Svg>
            </Pressable>
          </Animated.View>
        </View>
      </View>

      {/* Optional Inline Filter Row */}
      {searchOpen && (
        <View style={styles.searchBarRow}>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search sheets..."
            placeholderTextColor="rgba(239, 230, 206, 0.42)"
            autoFocus
            style={[styles.searchInput, { fontFamily: fontRegular }]}
          />
          {query.length > 0 && (
            <Pressable
              onPress={() => setQuery("")}
              hitSlop={8}
              style={styles.clearSearchBtn}
            >
              <Text style={[styles.clearSearchText, { fontFamily: fontRegular }]}>
                Clear
              </Text>
            </Pressable>
          )}
        </View>
      )}

      {/* Group Rule Header matching reference (e.g. DEC 2026 · 3 sheets) */}
      <View style={styles.groupBar}>
        <Text style={[styles.groupText, { fontFamily: fontRegular }]}>
          {groupHeading}
          <Text style={styles.groupCountText}> · {countLabel}</Text>
        </Text>
      </View>

      {/* Numbered Sheets Scrolling Directly on Textured Paper */}
      <View style={styles.listArea}>
        {/* Pull-down arrow & filling circle indicator */}
        <Animated.View
          pointerEvents="none"
          style={[styles.pullIndicatorWrap, pullIndicatorAnimatedStyle]}
        >
          <View style={styles.pullCircleOuter}>
            <Animated.View
              style={[styles.pullCircleFill, pullCircleFillAnimatedStyle]}
            />
            <Animated.View style={[styles.pullArrowLayer, pullLightArrowStyle]}>
              <Svg width={18} height={18} viewBox="0 0 24 24">
                <Path
                  d="M12 5v14M6 13l6 6 6-6"
                  fill="none"
                  stroke="#EFE7D1"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Animated.View>
            <Animated.View style={[styles.pullArrowLayer, pullDarkArrowStyle]}>
              <Svg width={18} height={18} viewBox="0 0 24 24">
                <Path
                  d="M12 5v14M6 13l6 6 6-6"
                  fill="none"
                  stroke="#1E1A14"
                  strokeWidth={1.9}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </Animated.View>
          </View>
        </Animated.View>

        <GestureDetector gesture={pullPanGesture}>
          <Animated.View
            renderToHardwareTextureAndroid
            style={[styles.listSlideWrap, listPullAnimatedStyle]}
          >
            <GestureDetector gesture={nativeScrollGesture}>
              <FlatList
                data={filteredNotes}
                keyExtractor={(item) => item.id}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                bounces={false}
                overScrollMode="never"
                removeClippedSubviews={Platform.OS === "android"}
                initialNumToRender={8}
                maxToRenderPerBatch={6}
                windowSize={5}
                scrollEventThrottle={16}
                onScroll={(e) => {
                  listScrollYSV.set(e.nativeEvent.contentOffset.y);
                }}
                contentContainerStyle={[
                  styles.listContent,
                  { paddingBottom: Math.max(96, insets.bottom + 84) },
                ]}
                ListEmptyComponent={
                  isLoaded ? (
                    <View style={styles.emptyWrap}>
                      <Text style={[styles.emptyTitle, { fontFamily: fontBold }]}>
                        {query.trim() ? "No matching sheets" : "Empty desk"}
                      </Text>
                      <Text style={[styles.emptyCopy, { fontFamily: fontRegular }]}>
                        {query.trim()
                          ? "Try a different keyword."
                          : "Tap + above to start writing."}
                      </Text>
                      {!query.trim() && (
                        <Text
                          style={[styles.emptyHint, { fontFamily: fontRegular }]}
                        >
                          Drag down to start
                        </Text>
                      )}
                    </View>
                  ) : undefined
                }
                renderItem={({ item, index }) => {
                  const serial = String(filteredNotes.length - index).padStart(
                    3,
                    "0"
                  );
                  return (
                    <SwipeableSheetRow
                      item={item}
                      serial={serial}
                      fontRegular={fontRegular}
                      fontBold={fontBold}
                      hapticsEnabled={hapticsEnabled}
                      onSelect={onSelectNote}
                      onDeletePrompt={onDeleteNote}
                      onSwipeDelete={onSwipeDeleteNote}
                    />
                  );
                }}
              />
            </GestureDetector>
          </Animated.View>
        </GestureDetector>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 24,
    paddingTop: 10,
    paddingBottom: 16,
  },
  brandTitle: {
    fontSize: 20,
    letterSpacing: 2.6,
    color: "#EFE7D1",
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  searchButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  plusCircleButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#24211B",
    borderWidth: 1,
    borderColor: "rgba(245, 223, 170, 0.36)",
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 8,
    elevation: 4,
  },
  iconPressed: {
    opacity: 0.6,
  },
  searchBarRow: {
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: 24,
    marginBottom: 10,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(239, 230, 206, 0.26)",
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    color: "#EFE7D1",
    paddingVertical: 4,
  },
  clearSearchBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  clearSearchText: {
    fontSize: 12,
    color: "rgba(239, 230, 206, 0.65)",
  },
  groupBar: {
    marginHorizontal: 24,
    paddingTop: 14,
    paddingBottom: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "rgba(20, 17, 13, 0.38)",
  },
  groupText: {
    fontSize: 12.5,
    letterSpacing: 1.1,
    color: "rgba(239, 230, 206, 0.85)",
  },
  groupCountText: {
    color: "rgba(239, 230, 206, 0.5)",
  },
  listArea: {
    flex: 1,
    position: "relative",
    overflow: "hidden",
  },
  listSlideWrap: {
    flex: 1,
  },
  pullIndicatorWrap: {
    position: "absolute",
    top: 8,
    left: 0,
    right: 0,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
  },
  pullCircleOuter: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: "rgba(245, 223, 170, 0.48)",
    backgroundColor: "rgba(36, 33, 27, 0.72)",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  pullCircleFill: {
    position: "absolute",
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#F5DFAA",
  },
  pullArrowLayer: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
  },
  listContent: {
    paddingHorizontal: 24,
    flexGrow: 1,
  },
  rowOuter: {
    position: "relative",
    overflow: "hidden",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "rgba(20, 17, 13, 0.36)",
  },
  deleteRevealWrap: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
  },
  sheetRow: {
    paddingVertical: 15,
  },
  sheetRowPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.99 }],
  },
  rowMetaTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  serialText: {
    fontSize: 11.5,
    letterSpacing: 0.6,
    color: "rgba(239, 230, 206, 0.58)",
  },
  rowRightMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  dateText: {
    fontSize: 11.5,
    color: "rgba(239, 230, 206, 0.52)",
  },
  deleteBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteText: {
    fontSize: 16,
    lineHeight: 18,
    color: "rgba(239, 230, 206, 0.45)",
  },
  headlineText: {
    fontSize: 16.5,
    lineHeight: 23,
    color: "#EFE7D1",
  },
  excerptText: {
    fontSize: 13,
    lineHeight: 19,
    color: "rgba(239, 230, 206, 0.68)",
    marginTop: 4,
  },
  emptyWrap: {
    paddingTop: 56,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: {
    fontSize: 15.5,
    color: "#EFE7D1",
  },
  emptyCopy: {
    fontSize: 13,
    color: "rgba(239, 230, 206, 0.6)",
  },
  emptyHint: {
    fontSize: 12,
    color: "rgba(245, 223, 170, 0.56)",
    marginTop: 4,
  },
});
