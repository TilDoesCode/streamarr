import { Stack } from 'expo-router';
import type { ReactNode } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui/text';
import { BackControl } from '@/navigation/back-control';
import { useScreenTitle } from '@/navigation/screen-title';
import { useShell } from '@/shell/use-shell';
import { gutterPadding, useDesign } from '@/theme';

/** Large shell column incl. gutters in mockup points: 1368 of content on TV (the left gutter is 168, the right 64). */
export const SETTINGS_MAX_WIDTH = 1600;

/** A pushed Settings page: native header on phones, back control and heading on the page elsewhere. */
export function SettingsPage({
  title,
  intro,
  testID,
  children,
}: {
  title: string;
  /** Muted line under the heading. */
  intro?: string;
  testID: string;
  children: ReactNode;
}) {
  const design = useDesign();
  const shell = useShell();
  const insets = useSafeAreaInsets();
  useScreenTitle(title);
  const pageHeading = design.isTV || Platform.OS === 'web' || shell.large;
  return (
    <ScrollView
      testID={testID}
      style={{ flex: 1 }}
      contentInsetAdjustmentBehavior="automatic"
      showsVerticalScrollIndicator={!shell.large && Platform.OS !== 'web'}
      contentContainerStyle={{
        paddingTop: pageHeading ? design.layout.edgeVertical + insets.top : design.space.lg,
        paddingBottom: Math.max(insets.bottom, design.layout.edgeVertical) + design.space['3xl'],
        ...gutterPadding(design),
        gap: design.layout.sectionGap,
        width: '100%',
        maxWidth: shell.large ? shell.s(SETTINGS_MAX_WIDTH) : design.layout.maxContentWidth,
      }}
      snapToAlignment={design.isTV ? 'item' : undefined}
      snapToItemPadding={design.isTV ? design.layout.edgeVertical : undefined}>
      <Stack.Screen options={{ headerShown: !pageHeading, title }} />
      {pageHeading || intro ? (
        <View style={{ gap: design.space.xs }}>
          {pageHeading ? (
            <BackControl floating={false} style={{ marginBottom: design.space.md }} />
          ) : null}
          {pageHeading ? (
            <Text variant="title" role="heading" style={shell.large ? shell.pageTitle : undefined}>
              {title}
            </Text>
          ) : null}
          {intro ? (
            <Text variant="callout" tone="muted">
              {intro}
            </Text>
          ) : null}
        </View>
      ) : null}
      {children}
    </ScrollView>
  );
}
