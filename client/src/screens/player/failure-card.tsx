import { useRef, useState, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChevronDown, ChevronUp } from '@/components/icons';
import { Focusable, FocusLift } from '@/components/focus';
import { ErrorActions, ErrorState, type ErrorAction } from '@/components/states/error-state';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { ServiceStatusLine, usePlaybackOutage } from '@/diagnostics/service-status-ui';
import type { PlaybackController } from '@/player/controller';
import type { Playback } from '@/player/playback-api';
import { usePlayerT } from '@/player/use-player-t';
import { useShell } from '@/shell/use-shell';
import { fonts, useDesign } from '@/theme';

import { outageButtons, withServerStatus } from './card-actions';
import { detailLines, failureCardFrame, technicalSummary } from './failure-details';
import { RecoveryLog } from './player-status';
import { PlayerCard, PlayerCardTitle, StartStepper } from './start-stepper';

export type FailureCardProps = {
  title: string;
  code: string;
  failure: PlaybackController['failure'] | undefined;
  /** The card's own buttons; null = only Back (no title to retry). */
  actions: ErrorAction[] | null;
  explainable: boolean;
  /** A download: the server's state plays no part. */
  local: boolean;
  autoFocus: boolean;
  reason: string | null;
  hint: string | null;
  playback: Playback | null;
  states: readonly string[];
  onAction: (action: ErrorAction) => void;
};

/**
 * A failed start: the cause scrolls inside a card that always fits the window, the actions stay pinned below it, and
 * the technical text (native error, start steps, every recovery step) waits under Details.
 */
export function FailureCard({
  title,
  code,
  failure,
  actions,
  explainable,
  local,
  autoFocus,
  reason,
  hint,
  playback,
  states,
  onAction,
}: FailureCardProps) {
  const pt = usePlayerT();
  const design = useDesign();
  const { large, s } = useShell();
  const insets = useSafeAreaInsets();
  const pad = large ? s(40) : design.space.sm;
  const frame = failureCardFrame({ large, window: design.window, insets, s, pad });
  const tight = frame.tight;
  // A short, wide window (a phone in landscape): the actions stand in a column beside the scrolling cause.
  const side = tight && frame.maxWidth > frame.maxHeight * 1.3;
  const width = Math.min(frame.maxWidth, large ? s(900) : design.px(side ? 720 : 560));
  const [open, setOpen] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const playbackOutage = usePlaybackOutage();
  const outage = explainable && actions ? playbackOutage : null;
  const buttons: ErrorAction[] = !actions
    ? ['back']
    : outage
      ? outageButtons(actions)
      : local
        ? actions
        : withServerStatus(actions);
  const summary = reason && !outage ? technicalSummary(reason) : null;
  const tried = failure?.tried ?? [];
  const limit = tight ? 2 : 3;
  const full = summary?.clipped ? reason : null;
  const engineText = failure?.detail && !full?.includes(failure.detail) ? failure.detail : null;
  const technical = [full, engineText].filter((text): text is string => !!text).join('\n\n');
  const hasDetails = !!technical || states.length > 0 || tried.length > limit;

  return (
    <View
      style={{
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: insets.top + pad,
        paddingBottom: insets.bottom + pad,
        paddingLeft: insets.left + pad,
        paddingRight: insets.right + pad,
      }}>
      <PlayerCard
        testID="play-error-card"
        compact={tight}
        frame={{ width, maxHeight: frame.maxHeight }}>
        <View
          style={{
            flexDirection: side ? 'row' : 'column',
            alignSelf: 'stretch',
            flexShrink: 1,
            gap: side ? design.space.lg : tight ? design.space.sm : design.space.lg,
          }}>
          <ScrollView
            ref={scroll}
            testID="play-error-body"
            style={{
              alignSelf: 'stretch',
              flexGrow: side ? 1 : 0,
              flexShrink: 1,
              flexBasis: side ? 0 : 'auto',
            }}
            contentContainerStyle={{
              alignItems: 'center',
              gap: tight ? design.space.sm : design.space.md,
            }}>
            <View style={{ gap: design.space.xs, alignItems: 'center' }}>
              <Text variant="overline" tone="muted">
                {pt('stepper.failed')}
              </Text>
              {title ? <PlayerCardTitle>{title}</PlayerCardTitle> : null}
            </View>
            <ErrorState
              testID="play-error"
              compact
              dense={tight}
              code={code}
              params={failure?.params}
              status={failure?.status}
              title={outage?.title}
              message={outage?.message}
              actions={[]}
            />
            {outage || local ? null : <ServiceStatusLine testID="play-error-service" />}
            {summary ? (
              <Text
                testID="play-error-reason"
                variant="callout"
                tone="muted"
                numberOfLines={tight ? 2 : 3}
                style={{ textAlign: 'center' }}>
                {summary.summary}
              </Text>
            ) : null}
            {hint && !outage ? (
              <Text
                testID="play-error-hint"
                variant="callout"
                numberOfLines={tight ? 2 : 3}
                style={{ textAlign: 'center' }}>
                {hint}
              </Text>
            ) : null}
            {tried.length ? <RecoveryLog tried={tried} limit={limit} /> : null}
            {hasDetails ? (
              <Button
                testID="play-error-details-toggle"
                variant="ghost"
                size="sm"
                icon={open ? ChevronUp : ChevronDown}
                label={pt('stepper.details.toggle')}
                accessibilityLabel={pt(open ? 'stepper.details.hide' : 'stepper.details.show')}
                accessibilityState={{ expanded: open }}
                onPress={() => setOpen((value) => !value)}
              />
            ) : null}
            {open ? (
              <View
                testID="play-error-details"
                style={{ alignSelf: 'stretch', gap: design.space.md }}
                onLayout={(event) => {
                  if (!design.isTV)
                    scroll.current?.scrollTo({ y: event.nativeEvent.layout.y, animated: true });
                }}>
                {states.length ? (
                  <DetailBlock
                    label={pt('stepper.details.steps')}
                    testID="play-error-details-steps">
                    <StartStepper playback={playback} states={states} failed />
                  </DetailBlock>
                ) : null}
                {tried.length > limit ? (
                  <DetailBlock testID="play-error-details-tried-stop">
                    <RecoveryLog tried={tried} testID="play-error-details-tried" />
                  </DetailBlock>
                ) : null}
                {technical ? (
                  <TechnicalText text={technical} label={pt('stepper.details.message')} />
                ) : null}
              </View>
            ) : null}
          </ScrollView>
          <ScrollView
            testID="play-error-actions-scroll"
            style={{ flexGrow: 0, flexShrink: side ? 1 : 0, width: side ? '38%' : undefined }}
            contentContainerStyle={{ justifyContent: 'center', flexGrow: 1 }}
            scrollEnabled={side}>
            <ErrorActions
              testID="play-error-actions"
              actions={buttons}
              onAction={onAction}
              autoFocus={autoFocus}
              size={tight ? 'sm' : undefined}
              column={side}
            />
          </ScrollView>
        </View>
      </PlayerCard>
    </View>
  );
}

/** A block under Details; on TV a focus stop, so the remote scrolls the card to it. */
function DetailBlock({
  label,
  testID,
  children,
}: {
  label?: string;
  testID?: string;
  children: ReactNode;
}) {
  const design = useDesign();
  const body = (
    <View style={{ gap: design.space.xs }}>
      {label ? (
        <Text variant="overline" tone="muted">
          {label}
        </Text>
      ) : null}
      {children}
    </View>
  );
  if (!design.isTV)
    return (
      <View testID={testID} style={{ alignSelf: 'stretch' }}>
        {body}
      </View>
    );
  return (
    <Focusable testID={testID} style={{ alignSelf: 'stretch' }}>
      <FocusLift kind="none" radius={design.radius.sm}>
        {body}
      </FocusLift>
    </Focusable>
  );
}

/** The engine's own words: selectable on touch and web; on TV one focus stop per line, so D-pad scrolls through it. */
function TechnicalText({ text, label }: { text: string; label: string }) {
  const design = useDesign();
  const style = { fontFamily: fonts.mono };
  if (!design.isTV)
    return (
      <DetailBlock label={label} testID="play-error-details-message">
        <Text variant="caption" tone="muted" selectable style={style}>
          {text}
        </Text>
      </DetailBlock>
    );
  return (
    <View
      testID="play-error-details-message"
      style={{ alignSelf: 'stretch', gap: design.space.xxs }}>
      <Text variant="overline" tone="muted">
        {label}
      </Text>
      {detailLines(text).map((line, index) => (
        <Focusable key={index} testID={`play-error-details-line-${index}`}>
          <FocusLift kind="none" radius={design.radius.sm}>
            <Text variant="caption" tone="muted" style={style}>
              {line}
            </Text>
          </FocusLift>
        </Focusable>
      ))}
    </View>
  );
}
