import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveAccount } from '@/accounts/accounts-provider';
import { AppVersionRows } from '@/app-update/app-update-ui';
import { unwrap } from '@/api/client';
import { displayServerUrl } from '@/api/server-url';
import { Focusable, FocusLift } from '@/components/focus';
import { Clapperboard, LayoutGrid, Server } from '@/components/icons';
import {
  SettingsBlock,
  SettingsInfoRow,
  SettingsRow,
  SettingsSection,
} from '@/components/settings';
import { platformKey } from '@/lib/platform';
import { accountKey } from '@/query/keys';
import { useDesign } from '@/theme';

import { SettingsPage } from './settings-page';

/** Server build of the active account's server (anonymous health endpoint). */
export function useServerVersion() {
  const { account, client } = useActiveAccount();
  return useQuery({
    queryKey: accountKey(account.id, 'server', 'health'),
    queryFn: ({ signal }) =>
      unwrap(client.GET('/api/v1/health', { signal })).then((health) => health.version ?? null),
    staleTime: 10 * 60_000,
  });
}

/** "0.22.1" without build metadata; undefined while loading. */
export function useServerVersionText(): string | undefined {
  const { t } = useTranslation();
  const server = useServerVersion();
  return server.data
    ? server.data.split('+')[0]
    : server.isPending
      ? undefined
      : t('settings.about.unavailable');
}

/** Settings → About: versions of app and server, this device, the server's address. */
export function AboutScreen() {
  const { t } = useTranslation();
  const design = useDesign();
  const { account } = useActiveAccount();
  const serverVersion = useServerVersionText();
  return (
    <SettingsPage title={t('settings.about.title')} testID="settings-about-screen">
      <SettingsSection title={t('settings.about.app')} testID="settings-about" pageTop>
        <InfoBlock preferred>
          <AppVersionRows />
          <SettingsInfoRow
            label={t('settings.about.device')}
            value={`${t(`platform.${platformKey()}`)} · ${t(`formFactor.${design.formFactor}`)}`}
          />
        </InfoBlock>
      </SettingsSection>
      <SettingsSection title={t('settings.about.server')} testID="settings-about-server">
        <InfoBlock>
          <SettingsInfoRow label={t('settings.about.name')} value={account.serverName} />
          <SettingsInfoRow
            label={t('settings.about.address')}
            value={displayServerUrl(account.serverUrl)}
          />
          <SettingsInfoRow
            valueTestID="settings-server-version"
            label={t('settings.about.serverVersion')}
            value={serverVersion}
            loading={serverVersion === undefined}
          />
        </InfoBlock>
      </SettingsSection>
      {__DEV__ ? <DeveloperSection /> : null}
    </SettingsPage>
  );
}

/** Facts only; on TV a focus stop so the remote can reach and scroll to them. */
function InfoBlock({ preferred, children }: { preferred?: boolean; children: ReactNode }) {
  const design = useDesign();
  if (!design.isTV) return <SettingsBlock>{children}</SettingsBlock>;
  return (
    <Focusable hasTVPreferredFocus={preferred}>
      <FocusLift kind="none" radius={design.radius.md}>
        <SettingsBlock>{children}</SettingsBlock>
      </FocusLift>
    </Focusable>
  );
}

function DeveloperSection() {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <SettingsSection title={t('settings.developer.title')} testID="settings-developer">
      <SettingsRow
        testID="open-gallery"
        icon={LayoutGrid}
        label={t('settings.developer.gallery')}
        onPress={() => router.push('/dev/gallery')}
      />
      <SettingsRow
        testID="open-player-lab"
        icon={Clapperboard}
        label={t('settings.developer.playerLab')}
        onPress={() => router.push('/dev/player')}
      />
      <SettingsRow
        testID="open-server-lab"
        icon={Server}
        label={t('settings.developer.serverLab')}
        onPress={() => router.push('/dev/server')}
      />
    </SettingsSection>
  );
}
