export interface WheelClassificationInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  timeSinceLastWheelMs: number;
  pageHeight: number;
}

export interface ScrollableMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Convert line/page wheel deltas cleanly into CSS pixels across browsers.
 */
export function normalizeWheelDeltaY(
  deltaY: number,
  deltaMode: number,
  pageHeight: number
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  if (deltaMode === 1) {
    // DOM_DELTA_LINE: match standard OS ~3-line step (~100px per notch)
    return deltaY * 34;
  }
  if (deltaMode === 2) {
    // DOM_DELTA_PAGE
    return deltaY * Math.max(240, pageHeight * 0.85);
  }
  return deltaY;
}

/**
 * Distinguish discrete hardware mouse-wheel clicks from native precision touchpad/trackpad
 * pixel streams and browser zoom gestures so trackpads retain native OS 1:1 physics.
 */
export function isSteppedMouseWheelEvent(input: WheelClassificationInput): boolean {
  if (input.ctrlKey || input.metaKey || input.altKey) return false;
  if (input.deltaY === 0) return false;

  // Ignore predominantly horizontal wheel/trackpad gestures
  if (Math.abs(input.deltaX) > Math.abs(input.deltaY)) return false;

  // Line and page wheel modes always originate from stepped mice / discrete wheels
  if (input.deltaMode === 1 || input.deltaMode === 2) return true;

  // Pixel mode: precision touchpads produce non-zero deltaX, fractional subpixel values,
  // or tightly spaced small deltas (< 40px). Discrete mouse wheels emit clean integer steps (>= 48px)
  // with deltaX === 0.
  if (input.deltaX !== 0) return false;
  const absY = Math.abs(input.deltaY);
  if (!Number.isInteger(input.deltaY)) return false;

  // Exact standard mouse notch multiples (e.g. 100, 120) or large integer notches after idle gap
  if (absY >= 48 && (absY >= 96 || absY % 40 === 0 || input.timeSinceLastWheelMs >= 28)) {
    return true;
  }

  return false;
}

/**
 * Check whether a scrollable element has remaining room to scroll in deltaY's direction.
 */
export function canScrollInDirection(metrics: ScrollableMetrics, deltaY: number): boolean {
  const maxScrollTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  if (maxScrollTop <= 1) return false;
  if (deltaY < 0) return metrics.scrollTop > 0.5;
  if (deltaY > 0) return metrics.scrollTop < maxScrollTop - 0.5;
  return false;
}

/**
 * Frame-rate independent exponential smoothing step for 60Hz–240Hz displays.
 */
export function computeSmoothScrollStep(
  current: number,
  target: number,
  dtSeconds: number,
  dampingRate = 12
): { next: number; settled: boolean } {
  const diff = target - current;
  if (Math.abs(diff) <= 0.35) {
    return { next: target, settled: true };
  }
  const safeDt = Math.min(Math.max(dtSeconds, 0.001), 0.05);
  const alpha = 1 - Math.exp(-dampingRate * safeDt);
  return { next: current + diff * alpha, settled: false };
}
