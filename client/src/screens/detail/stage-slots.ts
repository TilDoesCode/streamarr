/** Fixed copy slots of the series Bühne (1920 × 1080 points): switching episodes only changes what is inside them. */
export const STAGE_SLOTS = {
  headingLines: 2,
  headingLine: 64,
  factsLine: 24 * 1.4,
  overviewLines: 3,
  overviewLine: 24 * 1.4,
  gap: 18,
} as const;

/** Slot heights in screen px for the shell scale `s`. */
export function stageSlotHeights(s: (points: number) => number) {
  return {
    heading: s(STAGE_SLOTS.headingLine * STAGE_SLOTS.headingLines),
    facts: s(STAGE_SLOTS.factsLine),
    overview: s(STAGE_SLOTS.overviewLine * STAGE_SLOTS.overviewLines),
  };
}

/** Overview lines left in a slot of `slot` px once a card of `card` px (plus `gap`) sits above them. */
export function overviewLinesBeside(
  card: number,
  slot: number,
  line: number,
  gap: number,
  max: number = STAGE_SLOTS.overviewLines
): number {
  if (card <= 0) return max;
  return Math.max(0, Math.min(max, Math.floor((slot - card - gap + 0.5) / line)));
}

type Line = { lineHeight: number };

/** Phone hero: the least height of the status block (episode line, resume bar row) so states of one series match. */
export function phoneStatusMinHeight(type: { callout: Line; caption: Line }, gap: number): number {
  return type.callout.lineHeight + gap + type.caption.lineHeight;
}

/** Phone hero: the version card's height (overline, headline, method row) inside its vertical `padding`. */
export function phoneVersionCardHeight(
  type: { overline: Line; caption: Line },
  headline: number,
  gap: number,
  padding: number,
  chipPadding: number
): number {
  return (
    padding * 2 +
    type.overline.lineHeight +
    headline +
    type.caption.lineHeight +
    chipPadding * 2 +
    gap * 2
  );
}
