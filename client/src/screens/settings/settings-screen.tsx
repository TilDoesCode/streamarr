import { useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useActiveAccount } from '@/accounts/accounts-provider';
import { useAppUpdateBannerShown } from '@/app-update/app-update-ui';
import {
  AppWindow,
  Download,
  Info,
  Play,
  UserRound,
  Users,
  type LucideIcon,
} from '@/components/icons';
import { SettingsButtonRow, SettingsRow, SettingsSection } from '@/components/settings';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { StatusDot, useServiceSummary } from '@/diagnostics/service-status-ui';
import { useScreenTitle } from '@/navigation/screen-title';
import { accountKey } from '@/query/keys';
import { useDownloadsUi } from '@/screens/downloads/use-download-ui';
import { SHELL } from '@/shell/shell-metrics';
import { TabBarClip } from '@/shell/tab-bar-clip';
import { useShell } from '@/shell/use-shell';
import { colors, gutterPadding, useDesign } from '@/theme';

import { useServerVersionText } from './about-screen';
import { useMe, useSessions } from './account-security';
import { useAppSummary } from './app-screen';
import { useDownloadsSummary } from './downloads-section';
import { currentRankingLabel, useRankingProfile } from './ranking-profile';

// Native tabs keep Settings mounted: coming back refetches profile, security and devices (mount uses refetchOnMount).
function useRefetchAccountOnRefocus() {
  const queryClient = useQueryClient();
  const { account } = useActiveAccount();
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (first.current) first.current = false;
      else
        void queryClient.refetchQueries({ queryKey: accountKey(account.id, 'me'), type: 'active' });
    }, [queryClient, account.id])
  );
}

/** Large shell column incl. gutters in mockup points: 1368 of content on TV (the left gutter is 168, the right 64). */
const SETTINGS_MAX_WIDTH = 1600;

/** Settings tab: the active profile, then one row per category with a one-line summary; each opens its own page. */
export function SettingsScreen() {
  const { t } = useTranslation();
  useScreenTitle(t('tabs.settings'));
  useRefetchAccountOnRefocus();
  const design = useDesign();
  const insets = useSafeAreaInsets();
  const shell = useShell();
  const downloads = useDownloadsUi();
  // The large shell (TV, web, tablet) has no native header: the page draws its own heading.
  const pageHeading = design.isTV || Platform.OS === 'web' || shell.large;
  return (
    <TabBarClip>
      <ScrollView
        testID="settings-screen"
        showsVerticalScrollIndicator={!shell.large && Platform.OS !== 'web'}
        style={{ flex: 1 }}
        // Apple TV: no tab-bar inset, so the heading sits at the page top like Filme/Serien.
        contentInsetAdjustmentBehavior={
          Platform.OS === 'ios' && Platform.isTV ? 'never' : 'automatic'
        }
        contentContainerStyle={{
          paddingTop: shell.large
            ? shell.s(SHELL.page.top)
            : pageHeading
              ? design.layout.edgeVertical + insets.top
              : design.space.lg,
          paddingBottom: Math.max(insets.bottom, design.layout.edgeVertical) + design.space['3xl'],
          ...gutterPadding(design),
          gap: design.layout.sectionGap,
          width: '100%',
          maxWidth: shell.large ? shell.s(SETTINGS_MAX_WIDTH) : design.layout.maxContentWidth,
        }}
        snapToAlignment={design.isTV ? 'item' : undefined}
        snapToItemPadding={design.isTV ? design.layout.edgeVertical : undefined}>
        {pageHeading ? (
          <Text variant="title" role="heading" style={shell.pageTitle}>
            {t('tabs.settings')}
          </Text>
        ) : null}
        <ProfileCard />
        <SettingsSection testID="settings-categories">
          <AccountCategory />
          <PlaybackCategory />
          {downloads ? <DownloadsCategory /> : null}
          <AppCategory />
          <AboutCategory />
        </SettingsSection>
      </ScrollView>
    </TabBarClip>
  );
}

/** The active profile with its server; switching profiles is the one action here. */
function ProfileCard() {
  const { t } = useTranslation();
  const design = useDesign();
  const router = useRouter();
  const { account } = useActiveAccount();
  return (
    <SettingsSection testID="settings-account" pageTop>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: design.space.lg,
          padding: design.space.md,
        }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: design.space.lg,
            flexGrow: 1,
            flexShrink: 1,
            minWidth: design.px(220),
          }}>
          <Avatar name={account.displayName} color={account.color} size={design.px(56)} />
          <View style={{ flex: 1, gap: design.space.xxs }}>
            <Text testID="settings-account-name" variant="subheading" numberOfLines={1}>
              {account.displayName}
            </Text>
            <Text variant="callout" tone="muted" numberOfLines={1}>
              {t('settings.account.signedInAs', {
                username: account.username,
                server: account.serverName,
              })}
            </Text>
          </View>
        </View>
        <SettingsButtonRow>
          <Button
            testID="settings-switch-profile"
            variant="secondary"
            icon={Users}
            label={t('settings.account.switch')}
            hasTVPreferredFocus
            onPress={() => router.push('/profiles')}
          />
        </SettingsButtonRow>
      </View>
    </SettingsSection>
  );
}

function Category({
  id,
  icon,
  label,
  summary,
  dot,
  href,
}: {
  id: string;
  icon: LucideIcon;
  label: string;
  summary: string;
  /** Status colour shown before the chevron. */
  dot?: string;
  href: Href;
}) {
  const design = useDesign();
  const router = useRouter();
  return (
    <SettingsRow
      testID={`settings-category-${id}`}
      icon={icon}
      label={label}
      description={summary}
      descriptionTestID={`settings-category-${id}-summary`}
      descriptionLines={1}
      trailing={
        dot ? (
          <StatusDot testID={`settings-category-${id}-dot`} color={dot} size={design.px(10)} />
        ) : undefined
      }
      onPress={() => router.push(href)}
    />
  );
}

function AccountCategory() {
  const { t } = useTranslation();
  const me = useMe();
  const sessions = useSessions();
  const parts = [
    me.data
      ? t(
          me.data.twoFactorEnabled
            ? 'settings.overview.twoFactorOn'
            : 'settings.overview.twoFactorOff'
        )
      : null,
    sessions.data ? t('settings.devices.count', { count: sessions.data.length }) : null,
  ].filter(Boolean);
  return (
    <Category
      id="account"
      icon={UserRound}
      label={t('settings.account.title')}
      summary={parts.length ? parts.join(' · ') : t('settings.overview.accountHint')}
      href="/settings/account"
    />
  );
}

function PlaybackCategory() {
  const { t } = useTranslation();
  const status = useServiceSummary();
  const ranking = useRankingProfile();
  const parts = [status.title, ranking.data ? currentRankingLabel(ranking.data, t) : null].filter(
    Boolean
  );
  return (
    <Category
      id="playback"
      icon={Play}
      label={t('settings.playback.title')}
      summary={parts.join(' · ')}
      dot={status.color}
      href="/settings/playback"
    />
  );
}

function DownloadsCategory() {
  const { t } = useTranslation();
  return (
    <Category
      id="downloads"
      icon={Download}
      label={t('downloads.settings.title')}
      summary={useDownloadsSummary()}
      href="/settings/downloads"
    />
  );
}

function AppCategory() {
  const { t } = useTranslation();
  const summary = useAppSummary();
  const update = useAppUpdateBannerShown();
  return (
    <Category
      id="app"
      icon={AppWindow}
      label={t('settings.app.title')}
      summary={update ? `${t('settings.overview.updateReady')} · ${summary}` : summary}
      dot={update ? colors.warning.DEFAULT : undefined}
      href="/settings/app"
    />
  );
}

function AboutCategory() {
  const { t } = useTranslation();
  const server = useServerVersionText();
  const app = Constants.expoConfig?.version ?? t('settings.about.unavailable');
  return (
    <Category
      id="about"
      icon={Info}
      label={t('settings.about.title')}
      summary={t('settings.overview.aboutSummary', {
        app,
        server: server ?? t('settings.overview.loading'),
      })}
      href="/settings/about"
    />
  );
}
