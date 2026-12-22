export interface Note {
  id: string;
  content: string;
  createdAt: number;
  updatedAt: number;
}

export type LampIntensity = "low" | "med" | "high";

export interface LampSettings {
  intensity: LampIntensity;
  /** Beam spread angle in degrees (80 - 170). */
  spread: number;
  /** Beam reach percentage (110 - 260). */
  reach: number;
  hapticsEnabled: boolean;
  soundEnabled: boolean;
}

export const DEFAULT_LAMP_SETTINGS: LampSettings = {
  intensity: "high",
  spread: 144,
  reach: 210,
  hapticsEnabled: true,
  soundEnabled: true,
};
