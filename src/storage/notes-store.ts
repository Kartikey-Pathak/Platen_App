import AsyncStorage from "@react-native-async-storage/async-storage";
import { DEFAULT_LAMP_SETTINGS, LampSettings, Note } from "@/types/note";

const NOTES_STORAGE_KEY = "platen.offline.notes.v1";
const SEEDED_STORAGE_KEY = "platen.offline.seeded.v1";
const LAMP_SETTINGS_KEY = "platen.offline.lampSettings.v1";
const ONBOARDING_SEEN_KEY = "platen.offline.onboardingSeen.v1";

function createNoteId(): string {
  return `note_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function createStarterNote(): Note {
  const now = Date.now();
  return {
    id: createNoteId(),
    content: "Night desk, warm lamp.\nEverything you write stays offline on this device.",
    createdAt: now,
    updatedAt: now,
  };
}

export async function loadNotes(): Promise<Note[]> {
  try {
    const [rawNotes, seeded] = await Promise.all([
      AsyncStorage.getItem(NOTES_STORAGE_KEY),
      AsyncStorage.getItem(SEEDED_STORAGE_KEY),
    ]);

    if (rawNotes !== null) {
      const parsed = JSON.parse(rawNotes) as Note[];
      if (Array.isArray(parsed)) {
        return parsed.sort((a, b) => b.updatedAt - a.updatedAt);
      }
    }

    if (!seeded) {
      const starter = createStarterNote();
      await Promise.all([
        AsyncStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify([starter])),
        AsyncStorage.setItem(SEEDED_STORAGE_KEY, "1"),
      ]);
      return [starter];
    }

    return [];
  } catch {
    return [];
  }
}

export async function saveNotes(notes: Note[]): Promise<void> {
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  await AsyncStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(sorted));
}

export async function getNoteById(id: string): Promise<Note | null> {
  const notes = await loadNotes();
  return notes.find((item) => item.id === id) ?? null;
}

export async function createNote(initialContent = ""): Promise<Note> {
  const notes = await loadNotes();
  const now = Date.now();
  const note: Note = {
    id: createNoteId(),
    content: initialContent,
    createdAt: now,
    updatedAt: now,
  };
  await saveNotes([note, ...notes]);
  return note;
}

export async function upsertNoteContent(id: string, content: string): Promise<Note> {
  const notes = await loadNotes();
  const now = Date.now();
  const existing = notes.find((item) => item.id === id);

  if (existing) {
    const updated: Note = {
      ...existing,
      content,
      updatedAt: now,
    };
    const next = notes.map((item) => (item.id === id ? updated : item));
    await saveNotes(next);
    return updated;
  }

  const created: Note = {
    id,
    content,
    createdAt: now,
    updatedAt: now,
  };
  await saveNotes([created, ...notes]);
  return created;
}

export async function deleteNoteById(id: string): Promise<Note[]> {
  const notes = await loadNotes();
  const next = notes.filter((item) => item.id !== id);
  await saveNotes(next);
  return next;
}

export async function loadLampSettings(): Promise<LampSettings> {
  try {
    const raw = await AsyncStorage.getItem(LAMP_SETTINGS_KEY);
    if (!raw) return DEFAULT_LAMP_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<LampSettings>;
    return {
      intensity:
        parsed.intensity === "low" ||
        parsed.intensity === "med" ||
        parsed.intensity === "high"
          ? parsed.intensity
          : DEFAULT_LAMP_SETTINGS.intensity,
      spread:
        typeof parsed.spread === "number"
          ? Math.min(170, Math.max(80, parsed.spread))
          : DEFAULT_LAMP_SETTINGS.spread,
      reach:
        typeof parsed.reach === "number"
          ? Math.min(260, Math.max(110, parsed.reach))
          : DEFAULT_LAMP_SETTINGS.reach,
      hapticsEnabled:
        typeof parsed.hapticsEnabled === "boolean"
          ? parsed.hapticsEnabled
          : DEFAULT_LAMP_SETTINGS.hapticsEnabled,
      soundEnabled:
        typeof parsed.soundEnabled === "boolean"
          ? parsed.soundEnabled
          : DEFAULT_LAMP_SETTINGS.soundEnabled,
    };
  } catch {
    return DEFAULT_LAMP_SETTINGS;
  }
}

export async function saveLampSettings(settings: LampSettings): Promise<void> {
  await AsyncStorage.setItem(LAMP_SETTINGS_KEY, JSON.stringify(settings));
}

export function getNoteHeadline(content: string): string {
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine || "Untitled Sheet";
}

export function getNoteExcerpt(content: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length <= 1) return "Empty sheet";
  return lines.slice(1).join(" ");
}

export function formatRelativeDate(timestamp: number): string {
  const diffMs = Date.now() - timestamp;
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const date = new Date(timestamp);
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export async function hasSeenOnboarding(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(ONBOARDING_SEEN_KEY)) === "1";
  } catch {
    return false;
  }
}

export async function markOnboardingSeen(): Promise<void> {
  try {
    await AsyncStorage.setItem(ONBOARDING_SEEN_KEY, "1");
  } catch {
    // Ignore storage write errors
  }
}
