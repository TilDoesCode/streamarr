import {
  overviewLinesBeside,
  phoneStatusMinHeight,
  STAGE_SLOTS,
  stageSlotHeights,
} from '../stage-slots';

describe('stageSlotHeights', () => {
  it('reserves two heading lines, one facts line and three overview lines in design points', () => {
    const slots = stageSlotHeights((points) => points);
    expect(slots.heading).toBe(128);
    expect(slots.facts).toBeCloseTo(33.6);
    expect(slots.overview).toBeCloseTo(100.8);
  });

  it('scales every slot with the shell', () => {
    const half = stageSlotHeights((points) => points / 2);
    expect(half.heading).toBe(64);
    expect(half.overview).toBeCloseTo(50.4);
  });

  it('does not depend on the episode: the same scale always gives the same slots', () => {
    const s = (points: number) => points * 0.72;
    expect(stageSlotHeights(s)).toEqual(stageSlotHeights(s));
  });
});

describe('overviewLinesBeside', () => {
  const line = STAGE_SLOTS.overviewLine;
  const slot = line * STAGE_SLOTS.overviewLines;

  it('keeps all three lines without a card', () => {
    expect(overviewLinesBeside(0, slot, line, 18)).toBe(3);
  });

  it('gives the lines left under a card to the overview', () => {
    expect(overviewLinesBeside(40, slot, line, 18)).toBe(1);
    expect(overviewLinesBeside(10, slot, line, 10)).toBe(2);
  });

  it('drops the overview when the card fills the slot (the slot then grows, never the copy above)', () => {
    expect(overviewLinesBeside(slot, slot, line, 18)).toBe(0);
    expect(overviewLinesBeside(slot * 2, slot, line, 18)).toBe(0);
  });

  it('never exceeds the maximum', () => {
    expect(overviewLinesBeside(1, slot * 4, line, 0)).toBe(3);
    expect(overviewLinesBeside(1, slot * 4, line, 0, 5)).toBe(5);
  });
});

describe('phoneStatusMinHeight', () => {
  it('fits the episode line and the resume row', () => {
    expect(
      phoneStatusMinHeight({ callout: { lineHeight: 21 }, caption: { lineHeight: 16 } }, 4)
    ).toBe(41);
  });
});
