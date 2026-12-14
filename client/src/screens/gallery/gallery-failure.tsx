import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, View } from 'react-native';

import { Button } from '@/components/ui/button';
import type { PlaybackController } from '@/player/controller';
import { hintText } from '@/player/recovery/hints';
import { usePlayerT } from '@/player/use-player-t';
import { cardButtons } from '@/screens/player/card-actions';
import { FailureCard } from '@/screens/player/failure-card';
import { colors } from '@/theme';

import { FAILURE_SAMPLE } from './gallery-data';

/** The player's failure card at its worst, full screen as in the player (PLAYERUX). */
export function GalleryFailureCard() {
  const { t } = useTranslation();
  const pt = usePlayerT();
  const [open, setOpen] = useState(false);
  const failure = FAILURE_SAMPLE.failure as unknown as NonNullable<PlaybackController['failure']>;
  return (
    <>
      <Button
        testID="open-failure-card"
        label={t('gallery.failureCard')}
        variant="secondary"
        onPress={() => setOpen(true)}
      />
      <Modal visible={open} animationType="none" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, backgroundColor: colors.video }}>
          <FailureCard
            title={FAILURE_SAMPLE.title}
            code={FAILURE_SAMPLE.code}
            failure={failure}
            actions={cardButtons(failure.actions)}
            explainable={false}
            local={false}
            autoFocus
            reason={t('errors.reasonLabel', { reason: failure.params?.reason ?? '' })}
            hint={hintText(pt, 'endedEarly', { time: '41:12', missing: '3:48' })}
            playback={null}
            states={FAILURE_SAMPLE.states}
            onAction={() => setOpen(false)}
          />
        </View>
      </Modal>
    </>
  );
}
