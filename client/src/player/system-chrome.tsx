import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

/** Whether a full-screen player hides the system bars: phones and tablets, not in PiP, not while the app is away. */
export function immersive(
  platform: { os: string; isTV: boolean },
  state: { pip: boolean; appState: AppStateStatus }
): boolean {
  if (!hasSystemBars(platform)) return false;
  return !state.pip && state.appState !== 'background';
}

function hasSystemBars({ os, isTV }: { os: string; isTV: boolean }): boolean {
  return !isTV && (os === 'ios' || os === 'android');
}

/**
 * Hides the status bar (iOS, Android) and the Android navigation bar (immersive sticky: a swipe from the edge shows it
 * for a moment) while mounted; the bars come back on unmount, in picture-in-picture and in the background. The iOS
 * home indicator is the route's `autoHideHomeIndicator`.
 */
export function ImmersiveSystemBars({ pip = false }: { pip?: boolean }) {
  const [appState, setAppState] = useState<AppStateStatus>(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription.remove();
  }, []);
  const platform = { os: Platform.OS, isTV: Platform.isTV };
  if (!hasSystemBars(platform)) return null;
  const hidden = immersive(platform, { pip, appState });
  return (
    <>
      <StatusBar hidden={hidden} animated />
      {Platform.OS === 'android' ? <NavigationBar hidden={hidden} /> : null}
    </>
  );
}
