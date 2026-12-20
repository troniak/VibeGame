import { describe, expect, it } from 'vitest';
import { computeMapSize, DRAG_THRESHOLD_PX, isDragGesture } from '../client/src/ui/MapOverlay';

describe('map drag vs click', () => {
  it('treats tiny jitter as a click', () => {
    expect(isDragGesture(0, 0)).toBe(false);
    expect(isDragGesture(2, 2)).toBe(false);
    expect(isDragGesture(DRAG_THRESHOLD_PX, 0)).toBe(false);
  });
  it('treats movement beyond the threshold as a drag (no ping), independent of zoom', () => {
    expect(isDragGesture(5, 0)).toBe(true);
    expect(isDragGesture(0, -5)).toBe(true);
    expect(isDragGesture(3, 3)).toBe(true); // hypot ≈ 4.24
  });
});

describe('map canvas size', () => {
  const CHROME_MIN = 96;
  const fits = (w: number, h: number) => {
    const s = computeMapSize(w, h);
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(w - 16);
    expect(s + CHROME_MIN).toBeLessThanOrEqual(h);
    return s;
  };
  it('keeps the previous preferred size on a normal desktop viewport', () => {
    expect(computeMapSize(1920, 1080)).toBe(1080 - 170);
    expect(computeMapSize(800, 1200)).toBe(720); // width-bound: 90% of width
  });
  it('fits the whole overlay on short viewports', () => {
    for (const h of [480, 400, 360, 300, 260]) fits(1280, h);
    expect(computeMapSize(1280, 400)).toBe(230);
  });
  it('fits narrow viewports', () => {
    for (const w of [320, 240, 200]) fits(w, 900);
  });
  it('uses a floor when there is room for it', () => {
    expect(computeMapSize(1280, 300)).toBe(160);
  });
});
