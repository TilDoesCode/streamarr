import { NavigationBar } from 'expo-navigation-bar';
import { useNavigation } from 'expo-router';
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
 * Hides the status bar and, on Android, the navigation bar (immersive sticky: a swipe from the edge shows it for a
 * moment) while mounted; the bars come back on unmount, in picture-in-picture and in the background. iOS (UIScene)
 * ignores the app-wide status bar API, so there the screen's own `statusBarHidden` option decides; the home indicator
 * is the route's `autoHideHomeIndicator`.
 */
export function ImmersiveSystemBars({ pip = false }: { pip?: boolean }) {
  const [appState, setAppState] = useState<AppStateStatus>(AppState.currentState);
  const navigation = useNavigation();
  const platform = { os: Platform.OS, isTV: Platform.isTV };
  const bars = hasSystemBars(platform);
  const hidden = immersive(platform, { pip, appState });
  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!bars || Platform.OS !== 'ios') return;
    navigation.setOptions({ statusBarHidden: hidden });
  }, [bars, navigation, hidden]);
  useEffect(() => {
    if (!bars || Platform.OS !== 'ios') return;
    return () => navigation.setOptions({ statusBarHidden: false });
  }, [bars, navigation]);
  if (!bars || Platform.OS !== 'android') return null;
  return (
    <>
      <StatusBar hidden={hidden} animated />
      <NavigationBar hidden={hidden} />
    </>
  );
}
