import { SafeAreaProvider } from 'react-native-safe-area-context';

import { PlayScreen } from '@/screens/player/play-screen';
import { colors } from '@/theme';

export { PlayerErrorBoundary as ErrorBoundary } from '@/screens/player/player-error-boundary';

/** Own insets: the root provider measures the portrait-locked root view, not this landscape modal (stale top 62). */
export default function PlayRoute() {
  return (
    <SafeAreaProvider style={{ flex: 1, backgroundColor: colors.video }}>
      <PlayScreen />
    </SafeAreaProvider>
  );
}
