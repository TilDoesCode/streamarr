import { TwoFactorScreen } from '@/screens/settings/account-security';
import { ShellDesign } from '@/shell/shell-design';

export default function SettingsTwoFactorRoute() {
  return (
    <ShellDesign>
      <TwoFactorScreen />
    </ShellDesign>
  );
}
