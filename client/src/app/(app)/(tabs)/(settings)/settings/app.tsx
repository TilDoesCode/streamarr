import { AppSettingsScreen } from '@/screens/settings/app-screen';
import { ShellDesign } from '@/shell/shell-design';

export default function SettingsAppRoute() {
  return (
    <ShellDesign>
      <AppSettingsScreen />
    </ShellDesign>
  );
}
