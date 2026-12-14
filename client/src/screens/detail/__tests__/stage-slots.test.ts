import {
  overviewLinesBeside,
  phoneFactsMinHeight,
  phoneStatusMinHeight,
  phoneVersionCardHeight,
  phoneVersionRows,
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

describe('phone version card', () => {
  const type = { caption: { lineHeight: 16 } };
  const px = (value: number) => value;

  it('gives the badge line room for a badge (caption, padding, hairline)', () => {
    expect(phoneVersionRows(type, px)).toEqual({ badge: 22, headline: 24, chips: 20 });
  });

  it('adds padding, gaps and the glass hairline to the rows', () => {
    // 2 × 16 padding + 2 × 1 border + 22 + 24 + 20 + 2 × 4 gap
    expect(phoneVersionCardHeight(phoneVersionRows(type, px), 4, 16)).toBe(108);
  });

  it('scales the badge padding with the design', () => {
    expect(phoneVersionRows(type, (value) => value * 2).badge).toBe(26);
  });
});

describe('phoneFactsMinHeight', () => {
  it('is as tall as a spec label when that is taller than the facts line', () => {
    const px = (value: number) => value;
    expect(phoneFactsMinHeight({ callout: { lineHeight: 21 }, spec: { lineHeight: 14 } }, px)).toBe(
      22
    );
    expect(phoneFactsMinHeight({ callout: { lineHeight: 30 }, spec: { lineHeight: 14 } }, px)).toBe(
      30
    );
  });
});
