import { describe, expect, it } from 'vitest';
import {
  canScrollInDirection,
  computeSmoothScrollStep,
  isSteppedMouseWheelEvent,
  normalizeWheelDeltaY,
} from './smoothScroll';

describe('SmoothScroll utilities', () => {
  it('normalizes pixel, line, and page wheel deltas cleanly', () => {
    expect(normalizeWheelDeltaY(100, 0, 900)).toBe(100);
    expect(normalizeWheelDeltaY(3, 1, 900)).toBe(102);
    expect(normalizeWheelDeltaY(-1, 2, 1000)).toBe(-850);
    expect(normalizeWheelDeltaY(0, 0, 900)).toBe(0);
  });

  it('distinguishes discrete mouse wheel detents from precision touchpads and zoom gestures', () => {
    // Hardware mouse wheel in Chrome (deltaY=100) and Firefox (deltaMode=1)
    expect(isSteppedMouseWheelEvent({
      deltaX: 0,
      deltaY: 100,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      timeSinceLastWheelMs: 120,
      pageHeight: 900,
    })).toBe(true);

    expect(isSteppedMouseWheelEvent({
      deltaX: 0,
      deltaY: 3,
      deltaMode: 1,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      timeSinceLastWheelMs: 8,
      pageHeight: 900,
    })).toBe(true);

    // Pinch zoom and trackpad streams must stay native
    expect(isSteppedMouseWheelEvent({
      deltaX: 0,
      deltaY: 100,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      timeSinceLastWheelMs: 100,
      pageHeight: 900,
    })).toBe(false);

    expect(isSteppedMouseWheelEvent({
      deltaX: 0,
      deltaY: 8,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      timeSinceLastWheelMs: 10,
      pageHeight: 900,
    })).toBe(false);

    expect(isSteppedMouseWheelEvent({
      deltaX: 0,
      deltaY: 14.5,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      timeSinceLastWheelMs: 60,
      pageHeight: 900,
    })).toBe(false);
  });

  it('checks scroll boundaries cleanly and computes refresh-rate-independent easing steps', () => {
    expect(canScrollInDirection({ scrollTop: 0, scrollHeight: 2000, clientHeight: 800 }, 100)).toBe(true);
    expect(canScrollInDirection({ scrollTop: 0, scrollHeight: 2000, clientHeight: 800 }, -100)).toBe(false);
    expect(canScrollInDirection({ scrollTop: 1200, scrollHeight: 2000, clientHeight: 800 }, 100)).toBe(false);

    const step = computeSmoothScrollStep(0, 100, 1 / 60);
    expect(step.settled).toBe(false);
    expect(step.next).toBeGreaterThan(15);
    expect(step.next).toBeLessThan(25);

    const nearEnd = computeSmoothScrollStep(99.8, 100, 1 / 60);
    expect(nearEnd.settled).toBe(true);
    expect(nearEnd.next).toBe(100);
  });
});
