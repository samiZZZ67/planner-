import { describe, it, expect } from 'vitest';
import {
  computeSelectionButtonPosition,
  formatSelectedTextForComposer,
} from './selectionUtils';

describe('AI Text Selection Integration Helpers', () => {
  describe('formatSelectedTextForComposer', () => {
    it('inserts selected text verbatim as context ready for user instructions without altering wording', () => {
      const selected = 'Deep work requires deliberate, distraction-free blocks of time.\nEven 90 minutes compounds.';
      const result = formatSelectedTextForComposer('', selected);

      expect(result).toBe(`Context:\n${selected}\n\n`);
      expect(result).toContain(selected);
    });

    it('preserves existing draft text and appends the new selected context block cleanly', () => {
      const existing = 'Please help me study these notes:';
      const selected = 'Habits are the compound interest of self-improvement.';
      const result = formatSelectedTextForComposer(existing, selected);

      expect(result).toBe(`${existing}\n\nContext:\n${selected}\n\n`);
    });

    it('handles single difficult words cleanly when selected', () => {
      const result = formatSelectedTextForComposer('', '  epistemology  ');
      expect(result).toBe('Context:\nepistemology\n\n');
    });

    it('returns existing input unchanged if selection is empty or whitespace only', () => {
      expect(formatSelectedTextForComposer('My question', '   \n  ')).toBe('My question');
    });
  });

  describe('computeSelectionButtonPosition', () => {
    const desktopViewport = { width: 1280, height: 800 };
    const mobileViewport = { width: 390, height: 844 };

    it('places tiny desktop button beside the right end of selected text without overlapping the selection rect', () => {
      const selectionRect = { top: 200, left: 100, right: 360, bottom: 222, width: 260, height: 22 };
      const pos = computeSelectionButtonPosition(selectionRect, desktopViewport, { isTouch: false, buttonSize: 24 });

      expect(pos.left).toBeGreaterThanOrEqual(selectionRect.right + 6);
      expect(pos.top).toBeGreaterThanOrEqual(8);
      // Button box should not overlap selection box vertically & horizontally
      const overlaps =
        pos.left < selectionRect.right &&
        pos.left + 24 > selectionRect.left &&
        pos.top < selectionRect.bottom &&
        pos.top + 24 > selectionRect.top;
      expect(overlaps).toBe(false);
    });

    it('places desktop button above/below cleanly without overlapping text when text ends at right viewport edge', () => {
      const nearRightEdge = { top: 150, left: 900, right: 1272, bottom: 174, width: 372, height: 24 };
      const pos = computeSelectionButtonPosition(nearRightEdge, desktopViewport, { isTouch: false, buttonSize: 24 });

      expect(pos.left).toBeLessThanOrEqual(1280 - 24 - 8);
      expect(pos.top + 24).toBeLessThanOrEqual(nearRightEdge.top);
    });

    it('flips desktop button below line when right-edge selection is too close to the top of viewport', () => {
      const topRightEdge = { top: 10, left: 950, right: 1272, bottom: 32, width: 322, height: 22 };
      const pos = computeSelectionButtonPosition(topRightEdge, desktopViewport, { isTouch: false, buttonSize: 24 });

      expect(pos.top).toBeGreaterThanOrEqual(topRightEdge.bottom);
    });

    it('places mobile touch button below the selection to stay clear of text and native top Copy bar', () => {
      const mobileSelection = { top: 260, left: 32, right: 240, bottom: 284, width: 208, height: 24 };
      const pos = computeSelectionButtonPosition(mobileSelection, mobileViewport, { isTouch: true, buttonSize: 28 });

      expect(pos.top).toBeGreaterThanOrEqual(mobileSelection.bottom + 8);
      expect(pos.left).toBeGreaterThanOrEqual(8);
      expect(pos.left + 28).toBeLessThanOrEqual(mobileViewport.width - 8);
    });

    it('flips mobile touch button above selection cleanly when near bottom viewport edge', () => {
      const bottomSelection = { top: 805, left: 40, right: 220, bottom: 830, width: 180, height: 25 };
      const pos = computeSelectionButtonPosition(bottomSelection, mobileViewport, { isTouch: true, buttonSize: 28 });

      expect(pos.top + 28).toBeLessThanOrEqual(bottomSelection.top);
    });
  });
});
