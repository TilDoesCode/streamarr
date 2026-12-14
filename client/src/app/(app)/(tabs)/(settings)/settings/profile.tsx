import { ProfileScreen } from '@/screens/settings/account-screen';
import { ShellDesign } from '@/shell/shell-design';

export default function SettingsProfileRoute() {
  return (
    <ShellDesign>
      <ProfileScreen />
    </ShellDesign>
  );
}
