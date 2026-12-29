'use no memo';
import { useState, type RefObject } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';

import { Focusable, useFocusState } from '@/components/focus';
import { Glass } from '@/components/glass';
import { Text } from '@/components/ui/text';
import { clock as formatClock, clockDelta } from '@/player/format';
import type { ServerRange } from '@/player/server-buffer';
import { useShell } from '@/shell/use-shell';
import { colors, fonts, useDesign } from '@/theme';

export type SeekBarProps = {
  seekRef: RefObject<View | null>;
  position: number;
  /** Seconds the player has buffered ahead. */
  buffered: number;
  /** Parts of the file the server already holds (fractions). */
  held?: readonly ServerRange[];
  duration: number;
  /** Where the picture still is while the viewer looks for another place; null = not scrubbing. */
  scrubFrom: number | null;
  label: string;
  onFocus: () => void;
  onScrub: (target: number) => void;
  onScrubEnd: () => void;
};

const fractionOf = (value: number, duration: number) =>
  duration ? Math.min(1, Math.max(0, value / duration)) : 0;

/** Progress over the player's buffer over what the server holds; focusable on TV (◀/▶ scrub), draggable on touch and mouse. */
export function SeekBar({ seekRef, label, onFocus, onScrub, onScrubEnd, ...bar }: SeekBarProps) {
  const design = useDesign();
  const [width, setWidth] = useState(0);
  const { duration, position } = bar;
  const target = (x: number) => (width ? (x / width) * duration : 0);
  const pan = Gesture.Pan()
    .runOnJS(true)
    .minDistance(0)
    .onBegin((event) => onScrub(target(event.x)))
    .onUpdate((event) => onScrub(target(event.x)))
    .onFinalize(() => onScrubEnd());
  const accessibility = {
    testID: 'player-seek',
    role: 'slider' as const,
    accessibilityLabel: label,
    accessibilityValue: duration
      ? { min: 0, max: Math.round(duration), now: Math.round(position) }
      : { text: formatClock(position) },
  };

  if (design.isTV)
    return (
      <Focusable ref={seekRef} {...accessibility} onFocus={onFocus}>
        <FocusedTrack {...bar} />
      </Focusable>
    );
  return (
    <GestureDetector gesture={pan}>
      <View
        {...accessibility}
        onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}>
        <Track {...bar} height={design.px(4)} thumb={design.px(14)} />
      </View>
    </GestureDetector>
  );
}

type TrackProps = Pick<
  SeekBarProps,
  'position' | 'buffered' | 'held' | 'duration' | 'scrubFrom'
> & {
  height: number;
  thumb: number;
  styles?: { track: object; fill: object; thumb: object; halo: object };
};

const TV_REST_SCALE = 0.5;
const TV_REST_THUMB = 0.6;

/** TV: focus grows the line and its handle and colours the played part; no ring, and nothing around it moves. */
function FocusedTrack(props: Omit<TrackProps, 'height' | 'thumb' | 'styles'>) {
  const design = useDesign();
  const { focus } = useFocusState();
  const track = useAnimatedStyle(() => ({
    transform: [{ scaleY: TV_REST_SCALE + (1 - TV_REST_SCALE) * focus.get() }],
  }));
  const fill = useAnimatedStyle(() => ({ opacity: focus.get() }));
  const thumb = useAnimatedStyle(() => ({
    transform: [{ scale: TV_REST_THUMB + (1 - TV_REST_THUMB) * focus.get() }],
  }));
  const halo = useAnimatedStyle(() => ({
    opacity: focus.get(),
    transform: [{ scale: 0.5 + 0.5 * focus.get() }],
  }));
  return (
    <Track
      {...props}
      height={design.px(8)}
      thumb={design.px(18)}
      styles={{ track, fill, thumb, halo }}
    />
  );
}

function Track({
  position,
  buffered,
  held = [],
  duration,
  scrubFrom,
  height,
  thumb,
  styles,
}: TrackProps) {
  const played = `${fractionOf(position, duration) * 100}%` as const;
  const halo = thumb * 2;
  const dot = (size: number) => ({
    position: 'absolute' as const,
    left: played,
    width: size,
    height: size,
    marginLeft: -size / 2,
    borderRadius: size / 2,
  });
  return (
    <View style={{ height: thumb * 1.6, justifyContent: 'center' }}>
      <Animated.View
        style={[
          {
            height,
            borderRadius: height,
            backgroundColor: colors.glass.strong,
            overflow: 'hidden',
          },
          styles?.track,
        ]}>
        {held.map((range) => (
          <View
            key={range.start}
            testID="player-seek-held"
            style={{
              position: 'absolute',
              left: `${range.start * 100}%`,
              top: 0,
              bottom: 0,
              width: `${(range.end - range.start) * 100}%`,
              backgroundColor: colors.accent.hover,
            }}
          />
        ))}
        <View
          testID="player-seek-buffered"
          style={[fillStyle, { width: `${fractionOf(buffered, duration) * 100}%` }, bufferedStyle]}
        />
        <View style={[fillStyle, { width: played, backgroundColor: colors.foreground.DEFAULT }]}>
          {styles ? (
            <Animated.View
              style={[fillStyle, { right: 0, backgroundColor: colors.accent.DEFAULT }, styles.fill]}
            />
          ) : null}
        </View>
        {scrubFrom === null || !duration ? null : (
          <View
            testID="player-seek-from"
            style={{
              position: 'absolute',
              left: `${fractionOf(scrubFrom, duration) * 100}%`,
              top: 0,
              bottom: 0,
              width: height / 2,
              backgroundColor: colors.foreground.DEFAULT,
            }}
          />
        )}
      </Animated.View>
      {duration && styles ? (
        <Animated.View
          pointerEvents="none"
          style={[dot(halo), { backgroundColor: colors.accent.hover }, styles.halo]}
        />
      ) : null}
      <Animated.View
        testID="player-seek-thumb"
        pointerEvents="none"
        style={[
          dot(thumb),
          {
            display: duration ? 'flex' : 'none',
            backgroundColor:
              scrubFrom !== null && !styles ? colors.accent.DEFAULT : colors.foreground.DEFAULT,
          },
          styles?.thumb,
        ]}
      />
    </View>
  );
}

const fillStyle = { position: 'absolute', left: 0, top: 0, bottom: 0 } as const;
const bufferedStyle = { backgroundColor: colors.foreground.subtle } as const;

const BUBBLE_WIDTH = 220;

/** The place the viewer is about to jump to, above the handle: time and distance (large shell). */
export function ScrubBubble({
  target,
  from,
  duration,
  left,
  right,
  bottom,
}: {
  target: number;
  from: number;
  duration: number;
  /** Where the line starts and ends, and the bubble's lower edge from the window's bottom. */
  left: number;
  right: number;
  bottom: number;
}) {
  const { s, font } = useShell();
  const width = s(BUBBLE_WIDTH);
  const centre = left + (right - left) * fractionOf(target, duration);
  return (
    <Glass
      testID="player-scrub-bubble"
      pointerEvents="none"
      intensity="strong"
      radius={s(24)}
      style={{
        position: 'absolute',
        left: Math.min(right - width, Math.max(left, centre - width / 2)),
        bottom,
        width,
        paddingVertical: s(12),
        alignItems: 'center',
      }}>
      <View
        style={[
          StyleSheet.absoluteFill,
          { borderRadius: s(24), backgroundColor: colors.glass.tinted, opacity: 0.55 },
        ]}
      />
      <Text
        testID="player-scrub-target"
        style={{
          fontFamily: fonts.displayBold,
          fontSize: font(34, 20),
          lineHeight: font(42, 26),
          color: colors.foreground.DEFAULT,
          fontVariant: ['tabular-nums'],
        }}>
        {formatClock(target)}
      </Text>
      <Text tone="muted" style={{ fontSize: font(20, 13), lineHeight: font(26, 17) }}>
        {clockDelta(target - from)}
      </Text>
    </Glass>
  );
}
