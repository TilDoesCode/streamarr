import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { KeyRound, LogOut, Mail, MonitorSmartphone, ShieldCheck } from '@/components/icons';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { useActiveAccount } from '@/accounts/accounts-provider';
import { activeError, CooldownButton, useCooldown } from '@/accounts/cooldown';
import { unwrap } from '@/api/client';
import { displayDeviceName } from '@/api/device';
import { describeError, errorTone } from '@/api/error-text';
import { toAppError } from '@/api/errors';
import type { components } from '@/api/schema';
import { FocusGuide } from '@/components/focus';
import {
  SettingsBlock,
  SettingsButtonRow,
  SettingsRow,
  SettingsSection,
} from '@/components/settings';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { QrCode } from '@/components/ui/qr-code';
import { FormMessage } from '@/components/ui/form-message';
import { SkeletonText } from '@/components/ui/skeleton';
import { Text } from '@/components/ui/text';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { accountKey, queryKeys } from '@/query/keys';
import { PasswordField } from '@/screens/onboarding/form-parts';
import { useServerInfo } from '@/screens/onboarding/use-onboarding';
import { useDesign } from '@/theme';

import { SettingsPage } from './settings-page';

type DeviceSession = components['schemas']['ViewerDeviceSessionResponse'];
type Profile = components['schemas']['ViewerProfileResponse'];

/** On /viewer/me a wrong current password answers invalid_credentials, which the login text would misname. */
export function accountErrorText(t: TFunction, error: unknown) {
  const appError = toAppError(error);
  if (appError.code === 'invalid_credentials')
    return {
      code: appError.code,
      title: t('settings.security.wrongPassword'),
      message: t('settings.security.wrongPasswordMessage'),
    };
  return { code: appError.code, ...describeError(t, appError) };
}

function AccountError({ error, testID }: { error: unknown; testID: string }) {
  const { t } = useTranslation();
  if (!error) return null;
  const text = accountErrorText(t, error);
  return (
    <FormMessage
      tone={errorTone(text)}
      title={text.title}
      message={text.message}
      testID={`${testID}-${text.code}`}
    />
  );
}

function useMeClient() {
  const { account, client } = useActiveAccount();
  return { account, client };
}

function formatLastSeen(iso: string | undefined, language: string) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso)
    );
  } catch {
    return new Date(iso).toLocaleString();
  }
}

/** Signed-in sessions of this viewer. */
export function useSessions() {
  const { account, client } = useMeClient();
  return useQuery({
    queryKey: accountKey(account.id, 'me', 'sessions'),
    queryFn: ({ signal }) => unwrap(client.GET('/api/v1/viewer/me/sessions', { signal })),
    // Opening Settings shows the current state, also after changes made on another device.
    refetchOnMount: 'always',
  });
}

/** Settings → Account → Devices. */
export function DevicesScreen() {
  const { t } = useTranslation();
  return (
    <SettingsPage title={t('settings.devices.title')} testID="settings-devices-screen">
      <DevicesSection />
    </SettingsPage>
  );
}

/** Signed-in devices of this viewer: sign out one, or every other one. */
export function DevicesSection() {
  const { t, i18n } = useTranslation();
  const design = useDesign();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { account, client } = useMeClient();
  const key = accountKey(account.id, 'me', 'sessions');
  const sessions = useSessions();
  const revoke = useMutation({
    mutationFn: (id: string) =>
      unwrap(
        client.DELETE('/api/v1/viewer/me/sessions/{sessionId}', {
          params: { path: { sessionId: id } },
        })
      ).then(() => 1),
    onSuccess: (count) =>
      toast.show({ tone: 'success', message: t('settings.devices.signedOut', { count }) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const revokeOthers = useMutation({
    mutationFn: () =>
      unwrap(client.POST('/api/v1/viewer/me/sessions/sign-out-others')).then(
        (result) => result.signedOut ?? 0
      ),
    onSuccess: (count) =>
      toast.show({ tone: 'success', message: t('settings.devices.signedOutOthers', { count }) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const busy = revoke.isPending || revokeOthers.isPending;
  const [confirmOthers, setConfirmOthers] = useState(false);
  const list = [...(sessions.data ?? [])].sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '')
  );
  const others = list.filter((s) => !s.current && s.id).map((s) => s.id as string);
  // TV: after a device sign-out, focus moves to the neighbouring row instead of jumping to the first one.
  const buttons = useRef(new Map<string, View>());
  const focusAfter = useRef<{ removed: string; next: string | null } | null>(null);
  const signOut = (id: string) => {
    if (design.isTV) focusAfter.current = { removed: id, next: neighbourOf(others, id) };
    revoke.mutate(id);
  };
  useEffect(() => {
    const pending = focusAfter.current;
    if (!pending || busy || others.includes(pending.removed)) return;
    focusAfter.current = null;
    const node = pending.next ? buttons.current.get(pending.next) : undefined;
    node?.requestTVFocus?.();
  });
  return (
    <SettingsSection
      testID="settings-devices"
      pageTop
      footer={
        <Dialog
          testID="sign-out-others-dialog"
          open={confirmOthers}
          onClose={() => setConfirmOthers(false)}
          title={t('settings.devices.signOutOthersTitle', { count: others.length })}
          message={t('settings.devices.signOutOthersMessage')}
          actions={[
            {
              label: t('common.cancel'),
              variant: 'secondary',
              preferred: true,
              onPress: () => setConfirmOthers(false),
            },
            {
              label: t('settings.devices.signOutOthersConfirm'),
              variant: 'destructive',
              onPress: () => {
                setConfirmOthers(false);
                if (!busy) revokeOthers.mutate();
              },
            },
          ]}
        />
      }>
      {sessions.isPending ? (
        <SettingsBlock testID="settings-devices-loading">
          <SkeletonText width="60%" />
          <SkeletonText width="45%" />
        </SettingsBlock>
      ) : sessions.error ? (
        <SettingsBlock>
          <FormMessage
            tone="danger"
            testID="settings-devices-error"
            {...accountErrorText(t, sessions.error)}
            actions={
              <Button
                variant="secondary"
                label={t('common.retry')}
                onPress={() => void sessions.refetch()}
              />
            }
          />
        </SettingsBlock>
      ) : (
        // An array, not a fragment: the section puts a divider between each of its children.
        [
          ...list.map((session) => (
            <DeviceRow
              key={session.id}
              session={session}
              language={i18n.language}
              busy={busy}
              buttonRef={(node) => {
                if (!session.id) return;
                if (node) buttons.current.set(session.id, node);
                else buttons.current.delete(session.id);
              }}
              onSignOut={() => session.id && signOut(session.id)}
            />
          )),
          <SettingsBlock key="actions">
            {others.length === 0 ? (
              <Text testID="settings-devices-empty" variant="callout" tone="muted">
                {t('settings.devices.onlyThis')}
              </Text>
            ) : (
              <SettingsButtonRow>
                <Button
                  testID="settings-devices-sign-out-others"
                  variant="secondary"
                  icon={LogOut}
                  loading={revokeOthers.isPending}
                  disabled={revoke.isPending}
                  label={t('settings.devices.signOutOthers', { count: others.length })}
                  onPress={() => !busy && setConfirmOthers(true)}
                />
              </SettingsButtonRow>
            )}
            <AccountError
              error={revoke.error ?? revokeOthers.error}
              testID="settings-devices-revoke-error"
            />
          </SettingsBlock>,
        ]
      )}
    </SettingsSection>
  );
}

/** Sign-in method of a session (`password`, `email_code`, `password+2fa`, …) in the app language. */
export function methodLabel(t: TFunction, method: string | null | undefined): string {
  return t(`settings.devices.method.${method || 'other'}`, {
    defaultValue: t('settings.devices.method.other'),
  });
}

/** The row that takes focus after `id` leaves the list: the next one, else the previous one. */
export function neighbourOf(ids: readonly string[], id: string): string | null {
  const index = ids.indexOf(id);
  if (index < 0) return null;
  return ids[index + 1] ?? ids[index - 1] ?? null;
}

function DeviceRow({
  session,
  language,
  busy,
  buttonRef,
  onSignOut,
}: {
  session: DeviceSession;
  language: string;
  busy: boolean;
  buttonRef: (node: View | null) => void;
  onSignOut: () => void;
}) {
  const { t } = useTranslation();
  const design = useDesign();
  const name = displayDeviceName(session.deviceName) ?? t('settings.devices.unknownDevice');
  const method = methodLabel(t, session.authMethod);
  const details = [
    session.clientName,
    method,
    session.lastSeenAt
      ? t('settings.devices.lastSeen', { date: formatLastSeen(session.lastSeenAt, language) })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  // Apple TV: a full-width guide so Up/Down through the row lands on its right-aligned sign-out button.
  const Line = Platform.OS === 'ios' && Platform.isTV ? FocusGuide : View;
  return (
    <Line testID={`settings-device-${session.id}`}>
      <SettingsRow
        icon={MonitorSmartphone}
        label={name}
        badge={
          session.current ? (
            <Text variant="caption" tone="accent" testID="settings-device-current">
              {t('settings.devices.thisDevice')}
            </Text>
          ) : undefined
        }
        description={details}
        trailing={
          session.current ? undefined : (
            <SettingsButtonRow>
              <Button
                testID={`settings-device-sign-out-${session.id}`}
                ref={buttonRef}
                variant="ghost"
                size="sm"
                // TV: a disabled button drops focus to the first row; a pending sign-out ignores presses instead.
                disabled={busy && !design.isTV}
                label={t('settings.devices.signOut')}
                accessibilityLabel={t('settings.devices.signOutNamed', { name })}
                onPress={busy ? undefined : onSignOut}
              />
            </SettingsButtonRow>
          )
        }
      />
    </Line>
  );
}

/** The signed-in viewer's profile (e-mail, two-step state); refetched whenever a Settings page mounts. */
export function useMe() {
  const { account, client } = useMeClient();
  return useQuery({
    queryKey: queryKeys.me(account.id),
    queryFn: ({ signal }) => unwrap(client.GET('/api/v1/viewer/me', { signal })),
    refetchOnMount: 'always',
  });
}

/** Password, e-mail and two-factor, each opening its own page; TV shows a hint instead (typing secrets with a remote is no fun). */
export function SecuritySection() {
  const { t } = useTranslation();
  const design = useDesign();
  const router = useRouter();
  const me = useMe();
  if (design.isTV)
    return (
      <SettingsSection title={t('settings.security.title')} testID="settings-security">
        <SettingsBlock>
          <Text testID="settings-security-tv-hint" variant="callout" tone="muted">
            {t('settings.security.tvHint')}
          </Text>
        </SettingsBlock>
      </SettingsSection>
    );
  return (
    <SettingsSection title={t('settings.security.title')} testID="settings-security">
      {me.isPending ? (
        <SettingsBlock testID="settings-security-loading">
          <SkeletonText width="50%" />
          <SkeletonText width="40%" />
        </SettingsBlock>
      ) : me.error ? (
        <SettingsBlock>
          <FormMessage
            tone="danger"
            testID="settings-security-error"
            {...accountErrorText(t, me.error)}
            actions={
              <Button
                variant="secondary"
                label={t('common.retry')}
                onPress={() => void me.refetch()}
              />
            }
          />
        </SettingsBlock>
      ) : (
        [
          <SettingsRow
            key="password"
            icon={KeyRound}
            testID="settings-password"
            label={t('settings.security.password')}
            description={t('settings.security.passwordStatus')}
            descriptionTestID="settings-password-status"
            onPress={() => router.push('/settings/password')}
          />,
          <SettingsRow
            key="email"
            icon={Mail}
            testID="settings-email"
            label={t('settings.security.email')}
            description={emailStatus(t, me.data)}
            descriptionTestID="settings-email-status"
            onPress={() => router.push('/settings/email')}
          />,
          <SettingsRow
            key="twoFactor"
            icon={ShieldCheck}
            testID="settings-two-factor"
            label={t('settings.security.twoFactor')}
            description={twoFactorStatus(t, me.data)}
            descriptionTestID="settings-two-factor-status"
            onPress={() => router.push('/settings/two-factor')}
          />,
        ]
      )}
    </SettingsSection>
  );
}

export function twoFactorStatus(t: TFunction, profile: Profile) {
  return profile.twoFactorEnabled
    ? t('settings.security.twoFactorOn', { count: profile.recoveryCodesRemaining ?? 0 })
    : t('settings.security.twoFactorOff');
}

function emailStatus(t: TFunction, profile: Profile) {
  if (profile.pendingEmail) {
    const pending = t('settings.security.emailPending', { email: profile.pendingEmail });
    return profile.email ? `${profile.email} · ${pending}` : pending;
  }
  if (!profile.email) return t('settings.security.emailNone');
  return profile.emailVerified
    ? profile.email
    : t('settings.security.emailUnverified', { email: profile.email });
}

/** One security form on its own page: the profile loads first (the e-mail form starts from it). */
function SecurityFormPage({
  title,
  testID,
  intro,
  children,
}: {
  title: string;
  testID: string;
  intro?: (profile: Profile) => string;
  children: (profile: Profile, done: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const design = useDesign();
  const router = useRouter();
  const me = useMe();
  // Opened by URL (web reload, deep link) there is nothing to go back to.
  const done = () => (router.canGoBack() ? router.back() : router.replace('/settings/account'));
  return (
    <SettingsPage
      title={title}
      intro={me.data && intro ? intro(me.data) : undefined}
      testID={testID}>
      <SettingsSection testID={`${testID}-form`} pageTop>
        {me.data ? (
          <View style={{ padding: design.space.md, gap: design.space.md }}>
            {children(me.data, done)}
          </View>
        ) : me.error ? (
          <SettingsBlock>
            <FormMessage
              tone="danger"
              {...accountErrorText(t, me.error)}
              actions={
                <Button
                  variant="secondary"
                  label={t('common.retry')}
                  hasTVPreferredFocus
                  onPress={() => void me.refetch()}
                />
              }
            />
          </SettingsBlock>
        ) : (
          <SettingsBlock>
            <SkeletonText width="50%" />
            <SkeletonText width="40%" />
          </SettingsBlock>
        )}
      </SettingsSection>
    </SettingsPage>
  );
}

export function PasswordScreen() {
  const { t } = useTranslation();
  return (
    <SecurityFormPage
      title={t('settings.security.changePassword')}
      intro={() => t('settings.security.passwordStatus')}
      testID="settings-password-screen">
      {(_profile, done) => <PasswordForm onDone={done} />}
    </SecurityFormPage>
  );
}

export function EmailScreen() {
  const { t } = useTranslation();
  return (
    <SecurityFormPage
      title={t('settings.security.email')}
      intro={(profile) => t('settings.security.emailIntro', { state: emailStatus(t, profile) })}
      testID="settings-email-screen">
      {(profile, done) => <EmailForm profile={profile} onDone={done} />}
    </SecurityFormPage>
  );
}

export function TwoFactorScreen() {
  const { t } = useTranslation();
  return (
    <SecurityFormPage
      title={t('settings.security.twoFactor')}
      intro={(profile) =>
        t('settings.security.twoFactorIntro', { state: twoFactorStatus(t, profile) })
      }
      testID="settings-two-factor-screen">
      {(profile, done) => <TwoFactorForm enabled={!!profile.twoFactorEnabled} onDone={done} />}
    </SecurityFormPage>
  );
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { account, client } = useMeClient();
  const minLength = useServerInfo(account.serverUrl).data?.options.passwordMinLength ?? 8;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [missing, setMissing] = useState(false);
  const change = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST('/api/v1/viewer/me/password', {
          body: { currentPassword: current, newPassword: next },
        })
      ),
    onSuccess: () => {
      toast.show({ tone: 'success', message: t('settings.security.passwordChanged') });
      void queryClient.invalidateQueries({ queryKey: accountKey(account.id, 'me') });
      onDone();
    },
  });
  const submit = () => {
    if (change.isPending) return;
    setMissing(!current || !next);
    if (current && next) change.mutate();
  };
  return (
    <>
      <PasswordField
        testID="settings-password-current"
        label={t('settings.security.currentPassword')}
        value={current}
        onChangeText={setCurrent}
        error={missing && !current ? t('onboarding.validation.passwordRequired') : undefined}
        autoComplete="current-password"
        textContentType="password"
        initialFocus
      />
      <PasswordField
        testID="settings-password-new"
        label={t('settings.security.newPassword')}
        value={next}
        onChangeText={setNext}
        error={missing && !next ? t('onboarding.validation.passwordRequired') : undefined}
        hint={t('settings.security.newPasswordHint', { min: minLength })}
        autoComplete="new-password"
        textContentType="newPassword"
        returnKeyType="go"
        onSubmitEditing={submit}
      />
      <AccountError error={change.error} testID="settings-password-error" />
      <SettingsButtonRow>
        <Button
          testID="settings-password-submit"
          label={t('settings.security.changePassword')}
          loading={change.isPending}
          onPress={submit}
        />
      </SettingsButtonRow>
    </>
  );
}

function EmailForm({ profile, onDone }: { profile: Profile; onDone: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { account, client } = useMeClient();
  const [email, setEmail] = useState(profile.pendingEmail ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(profile.pendingEmail ?? null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.me(account.id) });
  const cooldown = useCooldown();
  const request = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST('/api/v1/viewer/me/email', {
          body: { email: email.trim(), currentPassword: password },
        })
      ),
    onError: cooldown.start,
    onSuccess: (result) => {
      void refresh();
      setPassword('');
      setCode('');
      if (result.verificationSent) setSentTo(result.pendingEmail ?? email.trim());
      else {
        toast.show({ tone: 'success', message: t('settings.security.emailSaved') });
        onDone();
      }
    },
  });
  const verify = useMutation({
    mutationFn: () =>
      unwrap(client.POST('/api/v1/viewer/me/email/verify', { body: { code: code.trim() } })),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.me(account.id), updated);
      toast.show({ tone: 'success', message: t('settings.security.emailVerified') });
      onDone();
    },
  });
  if (sentTo)
    return (
      <>
        <FormMessage
          tone="info"
          testID="settings-email-sent"
          title={t('settings.security.codeSentTitle')}
          message={t('settings.security.codeSent', { email: sentTo })}
        />
        <TextField
          testID="settings-email-code"
          label={t('settings.security.code')}
          value={code}
          onChangeText={setCode}
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          returnKeyType="go"
          onSubmitEditing={() => code.trim() && verify.mutate()}
          initialFocus
        />
        <AccountError error={verify.error} testID="settings-email-verify-error" />
        <SettingsButtonRow>
          <Button
            testID="settings-email-verify"
            label={t('settings.security.verify')}
            disabled={!code.trim()}
            loading={verify.isPending}
            onPress={() => verify.mutate()}
          />
          <Button
            testID="settings-email-restart"
            variant="ghost"
            label={t('settings.security.otherAddress')}
            onPress={() => {
              setCode('');
              setSentTo(null);
            }}
          />
        </SettingsButtonRow>
      </>
    );
  return (
    <>
      <TextField
        testID="settings-email-address"
        label={t('settings.security.newEmail')}
        hint={profile.email ? t('settings.security.emailRemoveHint') : undefined}
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="emailAddress"
        initialFocus
      />
      <PasswordField
        testID="settings-email-password"
        label={t('settings.security.currentPassword')}
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={() => password && !cooldown.active && request.mutate()}
      />
      <AccountError
        error={activeError(request.error, cooldown.active)}
        testID="settings-email-error"
      />
      <SettingsButtonRow>
        <CooldownButton
          testID="settings-email-submit"
          until={cooldown.until}
          label={t(email.trim() ? 'settings.security.sendCode' : 'settings.security.removeEmail')}
          disabled={!password || (!email.trim() && !profile.email)}
          loading={request.isPending}
          onPress={() => request.mutate()}
        />
      </SettingsButtonRow>
    </>
  );
}

type TwoFactorStep =
  | { kind: 'idle' }
  | { kind: 'setup'; secret: string; uri: string }
  | { kind: 'codes'; codes: string[] };

function TwoFactorForm({
  enabled,
  onDone,
}: {
  enabled: boolean;
  /** Leaves the page: after the recovery codes were saved and after turning two-step off. */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const design = useDesign();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { account, client } = useMeClient();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<TwoFactorStep>({ kind: 'idle' });
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.me(account.id) });
  const body = { body: { currentPassword: password } };
  const setup = useMutation({
    mutationFn: () => unwrap(client.POST('/api/v1/viewer/me/two-factor/setup', body)),
    onSuccess: (result) =>
      setStep({ kind: 'setup', secret: result.secret ?? '', uri: result.otpAuthUri ?? '' }),
  });
  const enable = useMutation({
    mutationFn: () =>
      unwrap(client.POST('/api/v1/viewer/me/two-factor/enable', { body: { code: code.trim() } })),
    onSuccess: (result) => {
      void refresh();
      setStep({ kind: 'codes', codes: result.recoveryCodes ?? [] });
    },
  });
  const disable = useMutation({
    mutationFn: () => unwrap(client.POST('/api/v1/viewer/me/two-factor/disable', body)),
    onSuccess: () => {
      void refresh();
      toast.show({ tone: 'success', message: t('settings.security.twoFactorDisabled') });
      onDone();
    },
  });
  const regenerate = useMutation({
    mutationFn: () => unwrap(client.POST('/api/v1/viewer/me/two-factor/recovery-codes', body)),
    onSuccess: (result) => {
      void refresh();
      setStep({ kind: 'codes', codes: result.recoveryCodes ?? [] });
    },
  });

  if (step.kind === 'codes')
    return (
      <View testID="settings-recovery-codes" style={{ gap: design.space.md }}>
        <FormMessage
          tone="warning"
          title={t('settings.security.recoveryTitle')}
          message={t('settings.security.recoveryMessage')}
        />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: design.space.sm }}>
          {step.codes.map((value) => (
            <Text
              key={value}
              variant="body"
              selectable
              style={{ fontFamily: 'monospace', minWidth: design.px(140) }}>
              {value}
            </Text>
          ))}
        </View>
        <SettingsButtonRow>
          <Button
            testID="settings-recovery-done"
            label={t('settings.security.recoverySaved')}
            onPress={onDone}
          />
        </SettingsButtonRow>
      </View>
    );

  if (step.kind === 'setup')
    return (
      <View testID="settings-two-factor-setup" style={{ gap: design.space.md }}>
        <Text variant="callout" tone="muted">
          {t('settings.security.scan')}
        </Text>
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            gap: design.space.lg,
            alignItems: 'center',
          }}>
          <QrCode
            testID="settings-two-factor-qr"
            value={step.uri}
            size={design.px(184)}
            label={t('settings.security.qrLabel')}
          />
          <View style={{ flex: 1, minWidth: design.px(200), gap: design.space.xs }}>
            <Text variant="caption" tone="muted">
              {t('settings.security.secret')}
            </Text>
            <Text
              testID="settings-two-factor-secret"
              variant="body"
              selectable
              style={{ fontFamily: 'monospace' }}>
              {groupSecret(step.secret)}
            </Text>
          </View>
        </View>
        <TextField
          testID="settings-two-factor-code"
          label={t('settings.security.authCode')}
          value={code}
          onChangeText={setCode}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={6}
          returnKeyType="go"
          onSubmitEditing={() => code.trim() && enable.mutate()}
        />
        <AccountError error={enable.error} testID="settings-two-factor-enable-error" />
        <SettingsButtonRow>
          <Button
            testID="settings-two-factor-enable"
            label={t('settings.security.enable')}
            disabled={code.trim().length < 6}
            loading={enable.isPending}
            onPress={() => enable.mutate()}
          />
        </SettingsButtonRow>
      </View>
    );

  const pending = setup.isPending || disable.isPending || regenerate.isPending;
  return (
    <>
      <PasswordField
        testID="settings-two-factor-password"
        label={t('settings.security.currentPassword')}
        value={password}
        onChangeText={setPassword}
        autoComplete="current-password"
        textContentType="password"
        initialFocus
      />
      <AccountError
        error={setup.error ?? disable.error ?? regenerate.error}
        testID="settings-two-factor-error"
      />
      <SettingsButtonRow>
        {enabled ? (
          <>
            <Button
              testID="settings-two-factor-regenerate"
              variant="secondary"
              label={t('settings.security.newRecoveryCodes')}
              disabled={!password || pending}
              loading={regenerate.isPending}
              onPress={() => regenerate.mutate()}
            />
            <Button
              testID="settings-two-factor-disable"
              variant="destructive"
              label={t('settings.security.disable')}
              disabled={!password || pending}
              loading={disable.isPending}
              onPress={() => disable.mutate()}
            />
          </>
        ) : (
          <Button
            testID="settings-two-factor-start"
            label={t('settings.security.continue')}
            disabled={!password || pending}
            loading={setup.isPending}
            onPress={() => setup.mutate()}
          />
        )}
      </SettingsButtonRow>
    </>
  );
}

function groupSecret(secret: string) {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}
