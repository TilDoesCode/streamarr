import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useAccountsApi, useActiveAccount } from '@/accounts/accounts-provider';
import { useAccountDownloadsPrompt } from '@/components/downloads/account-downloads-prompt';
import { LogOut, MonitorSmartphone, Pencil } from '@/components/icons';
import { SettingsButtonRow, SettingsRow, SettingsSection } from '@/components/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useDesign } from '@/theme';

import { SecuritySection, useSessions } from './account-security';
import { ProfileEditor } from './profile-editor';
import { SettingsPage } from './settings-page';

/** Settings → Account: profile, sign-in and security, devices, sign out. */
export function AccountScreen() {
  const { t } = useTranslation();
  const design = useDesign();
  const router = useRouter();
  const { account } = useActiveAccount();
  const sessions = useSessions();
  return (
    <SettingsPage title={t('settings.account.title')} testID="settings-account-screen">
      {/* TV shows the name and avatar on the overview; editing them needs a keyboard (phone or web). */}
      {design.isTV ? null : (
        <SettingsSection title={t('settings.profile.title')} testID="settings-profile" pageTop>
          <SettingsRow
            testID="settings-edit-profile"
            icon={Pencil}
            label={t('settings.profile.edit')}
            description={t('settings.profile.summary', { name: account.displayName })}
            descriptionLines={1}
            onPress={() => router.push('/settings/profile')}
          />
        </SettingsSection>
      )}
      <SecuritySection />
      <SettingsSection title={t('settings.devices.title')} testID="settings-devices-entry">
        <SettingsRow
          testID="settings-devices-open"
          icon={MonitorSmartphone}
          label={t('settings.devices.manage')}
          description={
            sessions.data
              ? t('settings.devices.count', { count: sessions.data.length })
              : t('settings.devices.hint')
          }
          descriptionTestID="settings-devices-count"
          descriptionLines={1}
          hasTVPreferredFocus
          onPress={() => router.push('/settings/devices')}
        />
      </SettingsSection>
      <SignOut />
    </SettingsPage>
  );
}

function SignOut() {
  const { t } = useTranslation();
  const api = useAccountsApi();
  const { account } = useActiveAccount();
  const [confirm, setConfirm] = useState(false);
  const downloadsPrompt = useAccountDownloadsPrompt();
  return (
    <SettingsSection
      testID="settings-sign-out-section"
      plain
      footer={
        <>
          {downloadsPrompt.dialog}
          <Dialog
            testID="sign-out-dialog"
            open={confirm}
            onClose={() => setConfirm(false)}
            title={t('settings.account.signOutTitle', { name: account.displayName })}
            message={t('settings.account.signOutMessage')}
            actions={[
              {
                label: t('common.cancel'),
                variant: 'secondary',
                preferred: true,
                onPress: () => setConfirm(false),
              },
              {
                label: t('settings.account.signOut'),
                variant: 'destructive',
                onPress: () => {
                  setConfirm(false);
                  downloadsPrompt.ask(account, () => api.signOut(account.id));
                },
              },
            ]}
          />
        </>
      }>
      <SettingsButtonRow>
        <Button
          testID="settings-sign-out"
          variant="secondary"
          icon={LogOut}
          label={t('settings.account.signOut')}
          onPress={() => setConfirm(true)}
        />
      </SettingsButtonRow>
    </SettingsSection>
  );
}

/** Settings → Account → Edit profile (phone and web). */
export function ProfileScreen() {
  const { t } = useTranslation();
  const design = useDesign();
  const router = useRouter();
  return (
    <SettingsPage title={t('settings.profile.edit')} testID="settings-profile-screen">
      <SettingsSection testID="settings-profile-card" pageTop>
        <View style={{ padding: design.space.md }}>
          <ProfileEditor
            onDone={() =>
              router.canGoBack() ? router.back() : router.replace('/settings/account')
            }
          />
        </View>
      </SettingsSection>
    </SettingsPage>
  );
}
