# Platen

Offline, distraction-free paper-and-ink notes app built with **Expo SDK 58**, **React Native**, **Expo Router**, **NativeWind v4**, **React Native Reanimated 4**, and **React Native Gesture Handler**.

Everything stays local on your device via `AsyncStorage` — no account or internet connection required.

---

## Android APK Downloads (EAS Build)

| Build | Date | Status | Direct APK | EAS Build Page |
| --- | --- | --- | --- | --- |
| **Latest (Floating Keyboard Controls, Bouncy T & Battery Opt.)** | 2026-12-29 | `FINISHED` | [Download APK](https://expo.dev/artifacts/eas/000K78w1I4ZYvFxfMNQjs_yDM54lN9QJGqq9K39yLAk.apk) | [Build e876c192](https://expo.dev/accounts/kartikey70/projects/platen/builds/e876c192-d606-4409-9b5f-30cddc75344e) |
| Android Optimized & Keyboard Fix | 2026-12-24 | `FINISHED` | [Download APK](https://expo.dev/artifacts/eas/EiBEL8uNt4VR-xrZFGX2pG7d0soIHHsT3iySCUn3Tdg.apk) | [Build 695875fb](https://expo.dev/accounts/kartikey70/projects/platen/builds/695875fb-b634-4337-bd71-0412f90f1404) |
| Initial Preview Release | 2026-12-23 | `FINISHED` | [Download APK](https://expo.dev/artifacts/eas/bYrTEtTMm-kUYDWECXg62jJTUw5Jvg8nYMNH6auzECY.apk) | [Build b13a18d2](https://expo.dev/accounts/kartikey70/projects/platen/builds/b13a18d2-227e-4330-be47-48e2f6555085) |

---

## Key Features

- **Offline-Only Storage**: Notes and lamp/audio/haptics settings are saved locally with `@react-native-async-storage/async-storage`.
- **Persistent Center Console**: The platen roller bar, capsule carriage, T-hammer, warm V-lamp bloom, and plain textured cotton paper (`assets/paper-texture.jpg`) stay anchored across Welcome, Home, and Note Editing.
- **Launch Welcome Sequence**: Opens with an automated typewriter welcome (`"Welcome to your space."`) without popping the keyboard, then transitions smoothly to the Home desk (tap anywhere to skip).
- **Home Desk (`PLATEN`)**:
  - Numbered sheets (`001`, `002`, ...) displayed directly on textured paper, scrolling smoothly behind the center console.
  - Inline search filter and a circular `+` new-sheet button with scale, opacity, and haptic press feedback.
  - **Pull Down to Create**: Dragging down from the top reveals a downward arrow and filling circle; pulling past `30%` fills the circle with warm cream `#F5DFAA` and opens a fresh sheet on release.
  - **Swipe Left to Delete**: Dragging a sheet left reveals an expanding bright red trash panel; dragging past `40%` commits deletion with subtle haptics and collapse animation.
- **Typewriter Writing Stage**:
  - Smooth top-bent paper fold while typing (`BentLine` perspective curve) that flattens back to full screen when scrolling.
  - Enlarged mechanical typewriter `T` hammer with a springy keystroke bounce animation across iOS and Android.
  - Drag the center capsule carriage horizontally along the bar to scrub the cursor with tactile haptics.
  - Multi-stop anti-banding V-shaped lamp bloom and seamless backdrop transitions tuned for smooth rendering on both iOS and Android.
  - Event-driven `expo-audio` playback for keystrokes (`assets/type.mp3`) and Enter line returns (`assets/next.mp3`), toggleable via the top sound speaker icon alongside `TAP`/`MUTE` haptics, releasing the audio session cleanly when muted, on Home, or in the background.
  - Adjustable warm lamp `LIGHT`, `SPREAD`, and `REACH` floating pill controls (`PlatenControls`) that ride smoothly above the keyboard in writing mode via UI-thread keyboard tracking (`useKeyboardHeightSV`).
  - Dragging vertically enters Scrolling Mode (dismissing the keyboard cleanly until you tap a line/column to resume typing); dragging left-to-right returns smoothly to the Home desk.
  - Automatic background save flush (`AppState`) and share support via the native share dialog.

---

## Tech Stack

- **Framework**: Expo `~58.1.4` / React Native `0.88.2` / React `19.3.0`
- **Navigation**: `expo-router` (`~58.1.1`)
- **Styling**: `nativewind` (`4.2.7`) + `tailwindcss` (`^3.4.17`) + `@expo-google-fonts/courier-prime`
- **Animation & Gestures**: `react-native-reanimated` (`4.7.1`), `react-native-gesture-handler` (`~3.3.0`), `react-native-worklets`, `react-native-svg`
- **Media & Device**: `expo-audio`, `expo-haptics`, `expo-image`, `expo-asset`, `@react-native-async-storage/async-storage`

---

## Project Structure

```text
├── app.json                         # App identity (Platen), icons, splash, Android resize mode
├── eas.json                         # EAS Build profiles (APK output for development/preview/production)
├── assets/
│   ├── icon.png                     # Source Platen app icon artwork
│   ├── paper-texture.jpg            # Warm matte typewriter paper texture
│   ├── type.mp3                     # Keystroke sound effect
│   ├── next.mp3                     # Enter / carriage return sound effect
│   └── images/                      # Generated launcher, adaptive foreground, and splash assets
└── src/
    ├── app/
    │   ├── _layout.tsx              # Root GestureHandler + SafeArea + Courier Prime font loader
    │   ├── index.tsx                # Unified Platen workspace (Onboarding -> Home -> Editor)
    │   └── note/[id].tsx            # Direct note route fallback
    ├── components/
    │   ├── PlatenPaperStage.tsx     # Persistent textured paper, V-lamp, bent text & platen bar
    │   ├── PlatenHomeSheet.tsx      # Paper-ink Home list, pull-down new sheet & swipe-to-delete
    │   └── PlatenControls.tsx       # LIGHT, SPREAD, REACH sliders and lamp brightness dial
    ├── hooks/
    │   ├── useKeyboardHeightSV.ts   # Reanimated UI-thread keyboard height/state hook (iOS/Android)
    │   ├── useKeyboardHeightSV.web.ts # Web keyboard stub
    │   └── useTypewriterSound.ts    # Event-driven Expo Audio pool & Web Audio sound engine
    ├── storage/
    │   └── notes-store.ts           # Offline AsyncStorage persistence for notes & lamp settings
    ├── types/
    │   └── note.ts                  # Note & LampSettings types and defaults
    └── utils/
        └── typewriter.ts            # Line wrapping, cursor layout, typography & haptic helpers
```

---

## Getting Started

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Start the development server**

   ```bash
   npx expo start
   ```

3. **Lint & Typecheck**

   ```bash
   npx expo lint
   npx tsc --noEmit
   npx expo-doctor
   ```

4. **Build an Android APK with EAS**

   ```bash
   npx eas-cli@latest build --platform android --profile preview
   ```

