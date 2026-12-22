import { useFonts, CourierPrime_400Regular, CourierPrime_700Bold } from "@expo-google-fonts/courier-prime";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  Alert,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import {
  createNote,
  deleteNoteById,
  formatRelativeDate,
  getNoteExcerpt,
  getNoteHeadline,
  loadNotes,
} from "@/storage/notes-store";
import { Note } from "@/types/note";
import {
  FALLBACK_MONO_FONT,
  formatGroupedNumber,
  TYPEWRITER_FONT_BOLD,
  TYPEWRITER_FONT_FAMILY,
} from "@/utils/typewriter";

export default function NotesDeskScreen() {
  const router = useRouter();
  const [fontsLoaded] = useFonts({
    CourierPrime_400Regular,
    CourierPrime_700Bold,
  });

  const [notes, setNotes] = useState<Note[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  const refreshNotes = useCallback(async () => {
    const items = await loadNotes();
    setNotes(items);
    setIsLoaded(true);
  }, []);

  useFocusEffect(
    useCallback(() => {
      refreshNotes();
    }, [refreshNotes])
  );

  const handleCreateSheet = useCallback(async () => {
    const note = await createNote("");
    router.push({ pathname: "/note/[id]", params: { id: note.id } });
  }, [router]);

  const handleOpenNote = useCallback(
    (id: string) => {
      router.push({ pathname: "/note/[id]", params: { id } });
    },
    [router]
  );

  const performDelete = useCallback(async (id: string) => {
    const updated = await deleteNoteById(id);
    setNotes(updated);
  }, []);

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

  const fontRegular = fontsLoaded ? TYPEWRITER_FONT_FAMILY : FALLBACK_MONO_FONT;
  const fontBold = fontsLoaded ? TYPEWRITER_FONT_BOLD : FALLBACK_MONO_FONT;

  return (
    <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
      {/* Subtle warm overhead lamp glow */}
      <View pointerEvents="none" style={styles.ambientHeaderGlow}>
        <Svg width="100%" height={240}>
          <Defs>
            <RadialGradient
              id="deskLamp"
              cx="50%"
              cy="12%"
              rx="68%"
              ry="78%"
            >
              <Stop offset="0%" stopColor="#F5E1AF" stopOpacity="0.22" />
              <Stop offset="45%" stopColor="#9A855B" stopOpacity="0.08" />
              <Stop offset="100%" stopColor="#141413" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="240" fill="url(#deskLamp)" />
        </Svg>
      </View>

      {/* Top Desk Header */}
      <View style={styles.header}>
        <View>
          <View style={styles.brandRow}>
            <View style={styles.lampDot} />
            <Text style={[styles.brandTitle, { fontFamily: fontBold }]}>
              PLATEN
            </Text>
          </View>
          <Text style={[styles.brandSub, { fontFamily: fontRegular }]}>
            OFFLINE · SAVED ON DEVICE
          </Text>
        </View>

        <Pressable
          onPress={handleCreateSheet}
          style={({ pressed }) => [
            styles.newSheetButton,
            pressed && styles.newSheetButtonPressed,
          ]}
        >
          <Text style={[styles.newSheetPlus, { fontFamily: fontBold }]}>+</Text>
          <Text style={[styles.newSheetText, { fontFamily: fontRegular }]}>
            New Sheet
          </Text>
        </Pressable>
      </View>

      {/* Saved Sheets List */}
      <FlatList
        data={notes}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          isLoaded ? (
            <Pressable
              onPress={handleCreateSheet}
              style={({ pressed }) => [
                styles.emptyCard,
                pressed && styles.cardPressed,
              ]}
            >
              <View style={styles.emptyGlowDot} />
              <Text style={[styles.emptyTitle, { fontFamily: fontBold }]}>
                Blank Desk
              </Text>
              <Text style={[styles.emptyCopy, { fontFamily: fontRegular }]}>
                Tap here to feed a fresh sheet into the platen and start typing
                under the lamp.
              </Text>
            </Pressable>
          ) : undefined
        }
        renderItem={({ item, index }) => {
          const headline = getNoteHeadline(item.content);
          const excerpt = getNoteExcerpt(item.content);
          const charCount = formatGroupedNumber(item.content.length);

          return (
            <Pressable
              onPress={() => handleOpenNote(item.id)}
              style={({ pressed }) => [
                styles.noteCard,
                index === 0 && styles.noteCardLatest,
                pressed && styles.cardPressed,
              ]}
            >
              <View style={styles.cardTopRow}>
                <View style={styles.cardTitleWrap}>
                  {index === 0 && <View style={styles.activeDot} />}
                  <Text
                    numberOfLines={1}
                    style={[styles.cardTitle, { fontFamily: fontBold }]}
                  >
                    {headline}
                  </Text>
                </View>

                <Pressable
                  onPress={() => handleDeletePrompt(item)}
                  hitSlop={10}
                  accessibilityLabel={`Delete ${headline}`}
                  style={({ pressed }) => [
                    styles.deleteBtn,
                    pressed && styles.deleteBtnPressed,
                  ]}
                >
                  <Text style={styles.deleteBtnText}>×</Text>
                </Pressable>
              </View>

              <Text
                numberOfLines={2}
                style={[styles.cardExcerpt, { fontFamily: fontRegular }]}
              >
                {excerpt}
              </Text>

              <View style={styles.cardMetaRow}>
                <Text style={[styles.cardMeta, { fontFamily: fontRegular }]}>
                  {formatRelativeDate(item.updatedAt)}
                </Text>
                <Text style={[styles.cardMeta, { fontFamily: fontRegular }]}>
                  {charCount} {item.content.length === 1 ? "char" : "chars"}
                </Text>
              </View>
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#141413",
  },
  ambientHeaderGlow: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 240,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 18,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  lampDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: "#F2C97D",
    shadowColor: "#F5DFAA",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 6,
  },
  brandTitle: {
    fontSize: 18,
    letterSpacing: 3.2,
    color: "#EFE6D0",
  },
  brandSub: {
    fontSize: 10,
    letterSpacing: 1.4,
    color: "#767268",
    marginTop: 4,
  },
  newSheetButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: "#26231C",
    borderWidth: 1,
    borderColor: "rgba(245, 225, 174, 0.28)",
    shadowColor: "#F5DFAA",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
  },
  newSheetButtonPressed: {
    opacity: 0.8,
    transform: [{ scale: 0.97 }],
  },
  newSheetPlus: {
    fontSize: 15,
    color: "#F5DFAA",
    lineHeight: 16,
  },
  newSheetText: {
    fontSize: 12.5,
    color: "#EFE5CB",
  },
  listContent: {
    paddingHorizontal: 18,
    paddingBottom: 32,
    gap: 12,
    flexGrow: 1,
  },
  noteCard: {
    backgroundColor: "#1B1A17",
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderWidth: 1,
    borderColor: "rgba(255, 245, 215, 0.08)",
  },
  noteCardLatest: {
    backgroundColor: "#201E19",
    borderColor: "rgba(245, 223, 168, 0.22)",
  },
  cardPressed: {
    opacity: 0.86,
    transform: [{ scale: 0.99 }],
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardTitleWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  activeDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: "#E8BA6B",
  },
  cardTitle: {
    flex: 1,
    fontSize: 15,
    color: "#EDE4CC",
  },
  deleteBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 255, 255, 0.04)",
  },
  deleteBtnPressed: {
    backgroundColor: "rgba(255, 255, 255, 0.12)",
  },
  deleteBtnText: {
    fontSize: 16,
    lineHeight: 18,
    color: "#7E7A70",
  },
  cardExcerpt: {
    fontSize: 13,
    lineHeight: 19,
    color: "#8D887C",
    marginTop: 6,
  },
  cardMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 12,
  },
  cardMeta: {
    fontSize: 10.5,
    letterSpacing: 0.5,
    color: "#636058",
  },
  emptyCard: {
    marginTop: 28,
    backgroundColor: "#1D1B17",
    borderRadius: 16,
    padding: 24,
    borderWidth: 1,
    borderColor: "rgba(245, 225, 174, 0.2)",
    alignItems: "flex-start",
    gap: 10,
  },
  emptyGlowDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#F5DFAA",
  },
  emptyTitle: {
    fontSize: 16,
    color: "#EFE6D0",
  },
  emptyCopy: {
    fontSize: 13.5,
    lineHeight: 21,
    color: "#9C9688",
  },
});
