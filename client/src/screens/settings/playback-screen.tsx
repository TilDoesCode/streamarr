import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Cpu } from '@/components/icons';
import { SettingsRow, SettingsSection } from '@/components/settings';
import { ServerStatusEntry } from '@/diagnostics/service-status-ui';

import { RankingProfileEntry } from './ranking-profile';
import { SettingsPage } from './settings-page';

/** Settings → Playback: which version plays, what this device can play and how it reaches the server. */
export function PlaybackSettingsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <SettingsPage title={t('settings.playback.title')} testID="settings-playback-screen">
      <SettingsSection title={t('settings.playback.quality')} testID="settings-playback" pageTop>
        <RankingProfileEntry />
      </SettingsSection>
      <SettingsSection title={t('settings.playback.deviceAndServer')} testID="settings-diagnostics">
        <SettingsRow
          testID="settings-capabilities"
          icon={Cpu}
          label={t('settings.capabilities.title')}
          description={t('settings.capabilities.summary')}
          onPress={() => router.push('/capabilities')}
        />
        <ServerStatusEntry />
      </SettingsSection>
    </SettingsPage>
  );
}
