import { PlaybackSettingsScreen } from '@/screens/settings/playback-screen';
import { ShellDesign } from '@/shell/shell-design';

export default function SettingsPlaybackRoute() {
  return (
    <ShellDesign>
      <PlaybackSettingsScreen />
    </ShellDesign>
  );
}
