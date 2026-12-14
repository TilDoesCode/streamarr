import { CircleAlert, Lock, WifiOff, type LucideIcon } from '@/components/icons';
import { useTranslation } from 'react-i18next';

import { describeError } from '@/api/error-text';
import type { ErrorParams } from '@/api/errors';

import { ActionRow, EmptyState } from '@/components/states/empty-state';
import { Button, type ButtonSize } from '@/components/ui/button';
import { colors, useDesign } from '@/theme';

export type ErrorAction =
  | 'retry'
  | 'otherVersion'
  | 'lowerQuality'
  | 'useVlc'
  | 'signIn'
  | 'goHome'
  | 'back'
  | 'serverStatus'
  | 'removeDownload'
  | 'streamInstead';

const ICONS: Record<string, LucideIcon> = {
  network_unreachable: WifiOff,
  timeout: WifiOff,
  age_restricted: Lock,
  forbidden: Lock,
  unauthorized: Lock,
};

export type ErrorStateProps = {
  /** Stable server/client error code; unknown codes fall back to a generic message. */
  code?: string;
  /** Server error params (age-gate reason, other device) for a more specific message. */
  params?: ErrorParams;
  /** HTTP status (0 = no answer): picks the category text of a code the app does not know. */
  status?: number;
  /** Overrides the code's own headline and message (a known cause outside the code, e.g. a server outage). */
  title?: string;
  message?: string;
  /** Actions in priority order; the first is rendered as the primary button. */
  actions?: readonly ErrorAction[];
  onAction?: (action: ErrorAction) => void;
  /** Moves TV focus to the primary action when shown. */
  autoFocus?: boolean;
  /** Inside a card that already has padding. */
  compact?: boolean;
  /** A short window: no icon, tighter gaps. */
  dense?: boolean;
  testID?: string;
};

export function ErrorState({
  code = 'unknown',
  params,
  status,
  title,
  message,
  actions = ['retry'],
  onAction,
  autoFocus = false,
  compact = false,
  dense = false,
  testID,
}: ErrorStateProps) {
  const { t } = useTranslation();
  const text = describeError(t, { code, params, status });
  return (
    <EmptyState
      testID={testID}
      compact={compact}
      dense={dense}
      icon={ICONS[code] ?? CircleAlert}
      iconColor={colors.danger.DEFAULT}
      title={title ?? text.title}
      message={message ?? text.message}
      detail={t('errors.codeLabel', { code })}
      actions={
        onAction && actions.length ? (
          <ErrorButtons actions={actions} onAction={onAction} autoFocus={autoFocus} />
        ) : undefined
      }
    />
  );
}

/** An error's actions as buttons: the first is primary and takes TV focus with `autoFocus`. */
function ErrorButtons({
  actions,
  onAction,
  autoFocus,
  size,
}: {
  actions: readonly ErrorAction[];
  onAction: (action: ErrorAction) => void;
  autoFocus: boolean;
  size?: ButtonSize;
}) {
  const { t } = useTranslation();
  return actions.map((action, index) => (
    <Button
      key={action}
      testID={`error-action-${action}`}
      label={t(`errors.actions.${action}`)}
      variant={index === 0 ? 'primary' : 'secondary'}
      size={size}
      hasTVPreferredFocus={autoFocus && index === 0}
      onPress={() => onAction(action)}
    />
  ));
}

/** The actions of an ErrorState on their own row, e.g. pinned under a scrolling card. */
export function ErrorActions({
  actions,
  onAction,
  autoFocus = false,
  size,
  column = false,
  testID,
}: {
  actions: readonly ErrorAction[];
  onAction: (action: ErrorAction) => void;
  autoFocus?: boolean;
  size?: ButtonSize;
  /** One button per line, as wide as the row (a side column next to a scrolling text). */
  column?: boolean;
  testID?: string;
}) {
  const design = useDesign();
  return (
    <ActionRow
      testID={testID}
      style={
        column
          ? { flexDirection: 'column', alignItems: 'stretch', gap: design.space.sm }
          : undefined
      }>
      <ErrorButtons actions={actions} onAction={onAction} autoFocus={autoFocus} size={size} />
    </ActionRow>
  );
}
