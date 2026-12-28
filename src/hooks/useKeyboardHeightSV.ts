import { useAnimatedKeyboard } from "react-native-reanimated";

/**
 * Tracks live keyboard height and state on the UI thread across iOS and Android
 * (edge-to-edge compatible) with zero React re-renders during keyboard motion.
 */
export function useKeyboardHeightSV() {
  return useAnimatedKeyboard({
    isStatusBarTranslucentAndroid: true,
    isNavigationBarTranslucentAndroid: true,
  });
}
