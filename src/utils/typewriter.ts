import * as Haptics from "expo-haptics";
import { Platform } from "react-native";

export const TYPEWRITER_FONT_FAMILY = "CourierPrime_400Regular";
export const TYPEWRITER_FONT_BOLD = "CourierPrime_700Bold";
export const FALLBACK_MONO_FONT = Platform.select({
  ios: "Courier",
  android: "monospace",
  default: "monospace",
});

export interface CursorLayout {
  col: number;
  visualLine: number;
  totalVisualLines: number;
}

/**
 * Formats a number with thin-space thousands grouping (e.g. 3000 -> "3 000")
 * matching the quiet editorial readout style.
 */
export function formatGroupedNumber(value: number): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/**
 * Infers the immediate cursor index after a text edit so carriage and scroll
 * position update in the same frame before onSelectionChange fires.
 */
export function inferNextCursorIndex(
  prevText: string,
  nextText: string,
  prevCursor: number
): number {
  if (prevText === nextText) {
    return Math.max(0, Math.min(prevCursor, nextText.length));
  }

  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText[prefix] === nextText[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < prevText.length - prefix &&
    suffix < nextText.length - prefix &&
    prevText[prevText.length - 1 - suffix] ===
      nextText[nextText.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return Math.max(0, Math.min(nextText.length, nextText.length - suffix));
}

/**
 * Computes visual column, visual wrapped line index at cursorIndex, and total
 * wrapped visual lines across the entire text.
 */
export function computeCursorLayout(
  text: string,
  cursorIndex: number,
  maxCols: number
): CursorLayout {
  const safeCols = Math.max(12, maxCols);
  const clampedCursor = Math.max(0, Math.min(cursorIndex, text.length));

  let visualLine = 0;
  let col = 0;
  let cursorCol = 0;
  let cursorLine = 0;
  let captured = false;

  const maybeCaptureAt = (idx: number) => {
    if (!captured && idx >= clampedCursor) {
      cursorCol = col;
      cursorLine = visualLine;
      captured = true;
    }
  };

  let i = 0;
  while (i < text.length) {
    maybeCaptureAt(i);
    const ch = text[i];

    if (ch === "\n") {
      visualLine += 1;
      col = 0;
      i += 1;
      continue;
    }

    if (ch === " ") {
      col += 1;
      if (col > safeCols) {
        visualLine += 1;
        col = 0;
      }
      i += 1;
      continue;
    }

    // Word token up to next space or newline
    let end = i;
    while (end < text.length && text[end] !== " " && text[end] !== "\n") {
      end += 1;
    }
    const wordLen = end - i;

    if (col > 0 && col + wordLen > safeCols) {
      visualLine += 1;
      col = 0;
    }

    for (let k = 0; k < wordLen; k += 1) {
      maybeCaptureAt(i + k);
      col += 1;
      if (col > safeCols) {
        visualLine += 1;
        col = 1;
      }
    }

    i = end;
  }

  maybeCaptureAt(text.length);

  return {
    col: Math.min(cursorCol, safeCols),
    visualLine: cursorLine,
    totalVisualLines: visualLine + 1,
  };
}

/**
 * Resolves the character index in `text` closest to `(targetLine, targetCol)`
 * using the same word-wrap layout rules as `computeCursorLayout`.
 */
export function getTextIndexAtLineCol(
  text: string,
  targetLine: number,
  targetCol: number,
  maxCols: number
): number {
  const safeCols = Math.max(12, maxCols);
  const clampedLine = Math.max(0, targetLine);
  const clampedCol = Math.max(0, targetCol);

  let visualLine = 0;
  let col = 0;
  let bestIdx = text.length;
  let bestDist = Number.POSITIVE_INFINITY;
  let sawTargetLine = false;

  const consider = (idx: number) => {
    if (visualLine === clampedLine) {
      sawTargetLine = true;
      const dist = Math.abs(col - clampedCol);
      if (dist <= bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    }
  };

  let i = 0;
  while (i < text.length) {
    consider(i);
    const ch = text[i];

    if (ch === "\n") {
      if (visualLine === clampedLine) {
        return bestIdx;
      }
      visualLine += 1;
      col = 0;
      i += 1;
      continue;
    }

    if (ch === " ") {
      col += 1;
      if (col > safeCols) {
        if (visualLine === clampedLine) {
          return bestIdx;
        }
        visualLine += 1;
        col = 0;
      }
      i += 1;
      continue;
    }

    let end = i;
    while (end < text.length && text[end] !== " " && text[end] !== "\n") {
      end += 1;
    }
    const wordLen = end - i;

    if (col > 0 && col + wordLen > safeCols) {
      if (visualLine === clampedLine) {
        return bestIdx;
      }
      visualLine += 1;
      col = 0;
    }

    for (let k = 0; k < wordLen; k += 1) {
      consider(i + k);
      col += 1;
      if (col > safeCols) {
        if (visualLine === clampedLine) {
          return bestIdx;
        }
        visualLine += 1;
        col = 1;
      }
    }

    i = end;
  }

  consider(text.length);
  return sawTargetLine ? bestIdx : text.length;
}

/**
 * Splits `text` into wrapped visual lines matching `computeCursorLayout`
 * so each line can follow the paper's cylindrical bend smoothly.
 */
export function splitVisualLines(text: string, maxCols: number): string[] {
  const safeCols = Math.max(12, maxCols);
  if (text.length === 0) return [""];

  const lines: string[] = [];
  let current = "";
  let col = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (ch === "\n") {
      lines.push(current);
      current = "";
      col = 0;
      i += 1;
      continue;
    }

    if (ch === " ") {
      col += 1;
      if (col > safeCols) {
        lines.push(current);
        current = "";
        col = 0;
      } else {
        current += " ";
      }
      i += 1;
      continue;
    }

    let end = i;
    while (end < text.length && text[end] !== " " && text[end] !== "\n") {
      end += 1;
    }
    const word = text.slice(i, end);

    if (col > 0 && col + word.length > safeCols) {
      lines.push(current);
      current = "";
      col = 0;
    }

    for (let k = 0; k < word.length; k += 1) {
      col += 1;
      if (col > safeCols) {
        lines.push(current);
        current = word[k];
        col = 1;
      } else {
        current += word[k];
      }
    }

    i = end;
  }

  lines.push(current);
  return lines;
}

export function triggerKeystrokeHaptic(enabled: boolean, isNewline = false): void {
  if (!enabled || Platform.OS === "web") return;
  const style = isNewline
    ? Haptics.ImpactFeedbackStyle.Medium
    : Haptics.ImpactFeedbackStyle.Light;
  Haptics.impactAsync(style).catch(() => {});
}

export function triggerControlHaptic(enabled: boolean): void {
  if (!enabled || Platform.OS === "web") return;
  Haptics.selectionAsync().catch(() => {});
}

export function triggerDragHaptic(
  enabled: boolean,
  kind: "pickup" | "step" | "settle"
): void {
  if (!enabled || Platform.OS === "web") return;
  if (kind === "pickup") {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    return;
  }
  Haptics.selectionAsync().catch(() => {});
}
