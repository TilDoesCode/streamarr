import { useTranslation } from 'react-i18next';

import { AppUpdateSection } from '@/app-update/app-update-ui';
import { END_OF_ROW, FocusGuide } from '@/components/focus';
import { GlassChip } from '@/components/glass';
import { Gauge, Languages } from '@/components/icons';
import { SettingsRow, SettingsSection } from '@/components/settings';
import { Text } from '@/components/ui/text';
import {
  LANGUAGE_PREFERENCES,
  setLanguagePreference,
  useLanguagePreference,
  type LanguagePreference,
} from '@/i18n';
import { LocalServerSection } from '@/local-server/settings-entry';
import {
  deviceWeakReason,
  PERFORMANCE_PREFERENCES,
  usePerformancePreference,
  writePerformancePreference,
  type PerformancePreference,
} from '@/performance';
import { useDesign, useFocusGap } from '@/theme';
import { hostDevice } from '@modules/host-system';

import { SettingsPage } from './settings-page';

/** Settings → App: per-device preferences, updates and (Android TV) the server on this device. */
export function AppSettingsScreen() {
  const { t } = useTranslation();
  return (
    <SettingsPage title={t('settings.app.title')} testID="settings-app-screen">
      <SettingsSection title={t('settings.app.preferences')} testID="settings-app" pageTop>
        <LanguageRow />
        <PerformanceRow />
      </SettingsSection>
      <AppUpdateSection />
      <LocalServerSection />
    </SettingsPage>
  );
}

/** "Deutsch · Leistung: Automatisch" for the overview. */
export function useAppSummary(): string {
  const { t, i18n } = useTranslation();
  const preference = usePerformancePreference();
  return t('settings.overview.appSummary', {
    language: t(`language.${i18n.language === 'de' ? 'de' : 'en'}`),
    performance: t(`settings.performance.${preference}`),
  });
}

export function LanguageRow() {
  const { t, i18n } = useTranslation();
  const design = useDesign();
  const chipGap = useFocusGap(design.space.sm);
  const preference = useLanguagePreference();
  const label = (value: LanguagePreference) => t(`language.${value}`);
  return (
    <SettingsRow
      testID="settings-language"
      icon={Languages}
      label={t('language.title')}
      description={t('language.current', { language: label(i18n.language === 'de' ? 'de' : 'en') })}
      descriptionTestID="settings-language-current">
      <FocusGuide
        remember
        trap={END_OF_ROW}
        testID="settings-language-chips"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: chipGap }}>
        {LANGUAGE_PREFERENCES.map((value) => (
          <GlassChip
            key={value}
            testID={`settings-language-${value}`}
            role="radio"
            aria-checked={preference === value}
            label={label(value)}
            selected={preference === value}
            onPress={() => void setLanguagePreference(value)}
          />
        ))}
      </FocusGuide>
    </SettingsRow>
  );
}

/** Performance mode: per device; Automatic turns the lite UI on for weak TV hardware. */
export function PerformanceRow() {
  const { t } = useTranslation();
  const design = useDesign();
  const chipGap = useFocusGap(design.space.sm);
  const preference = usePerformancePreference();
  const label = (value: PerformancePreference) => t(`settings.performance.${value}`);
  const chip = hostDevice.socModel || hostDevice.boardPlatform || '';
  const status =
    preference === 'auto'
      ? deviceWeakReason
        ? t('settings.performance.autoOn', {
            reason: t(`settings.performance.reason.${deviceWeakReason}`, { chip }),
          })
        : t('settings.performance.autoOff')
      : t(preference === 'on' ? 'settings.performance.stateOn' : 'settings.performance.stateOff');
  return (
    <SettingsRow
      testID="settings-performance"
      icon={Gauge}
      label={t('settings.performance.title')}
      description={t('settings.performance.hint')}>
      <FocusGuide
        remember
        trap={END_OF_ROW}
        testID="settings-performance-chips"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: chipGap }}>
        {PERFORMANCE_PREFERENCES.map((value) => (
          <GlassChip
            key={value}
            testID={`settings-performance-${value}`}
            role="radio"
            aria-checked={preference === value}
            label={label(value)}
            selected={preference === value}
            onPress={() => writePerformancePreference(value)}
          />
        ))}
      </FocusGuide>
      <Text testID="settings-performance-current" variant="callout" tone="muted">
        {status}
      </Text>
    </SettingsRow>
  );
}
