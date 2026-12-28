import { KeyboardState, useSharedValue } from "react-native-reanimated";

/**
 * Web stub matching useKeyboardHeightSV without triggering Reanimated web warnings.
 */
export function useKeyboardHeightSV() {
  const height = useSharedValue(0);
  const state = useSharedValue<KeyboardState>(KeyboardState.CLOSED);
  return { height, state };
}
