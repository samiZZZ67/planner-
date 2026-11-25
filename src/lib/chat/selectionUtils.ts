export interface RectLike {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

/**
 * Inserts the selected text into the existing chat composer verbatim as context,
 * preserving existing draft text and positioning a blank line ready for instructions.
 */
export function formatSelectedTextForComposer(existingInput: string, selectedText: string): string {
  const exactText = selectedText.replace(/^\s+|\s+$/g, '');
  if (!exactText) return existingInput;

  const contextBlock = `Context:\n${exactText}\n\n`;
  const trimmedDraft = existingInput.replace(/\s+$/g, '');
  if (!trimmedDraft) {
    return contextBlock;
  }
  return `${trimmedDraft}\n\n${contextBlock}`;
}

/**
 * Computes non-overlapping viewport coordinates beside a selected/hovered text range.
 * On coarse/touch pointers, defaults below the selection to avoid native mobile Copy toolbars.
 */
export function computeSelectionButtonPosition(
  targetRect: RectLike,
  viewport: ViewportSize,
  options?: { isTouch?: boolean; buttonSize?: number; edgePad?: number; gap?: number },
): { top: number; left: number } {
  const isTouch = Boolean(options?.isTouch);
  const size = options?.buttonSize ?? (isTouch ? 28 : 24);
  const pad = options?.edgePad ?? 8;
  const gap = options?.gap ?? (isTouch ? 10 : 6);

  const clampX = (x: number) => Math.max(pad, Math.min(viewport.width - size - pad, x));
  const clampY = (y: number) => Math.max(pad, Math.min(viewport.height - size - pad, y));

  if (isTouch) {
    const preferredTop = targetRect.bottom + gap;
    const fitsBelow = preferredTop + size <= viewport.height - pad;
    const top = fitsBelow
      ? preferredTop
      : clampY(targetRect.top - size - gap);
    const left = clampX(targetRect.right - size * 0.5);
    return { top, left };
  }

  // Desktop: place cleanly beside the top-right end without overlapping text glyphs.
  const canPlaceRightOutside = targetRect.right + gap + size <= viewport.width - pad;
  if (canPlaceRightOutside) {
    const alignedTop = clampY(targetRect.top - 4);
    return {
      top: alignedTop,
      left: targetRect.right + gap,
    };
  }

  // Fallback when text spans right to viewport edge: place completely above or below the line.
  const fitsAbove = targetRect.top - size - gap >= pad;
  const top = fitsAbove ? targetRect.top - size - gap : clampY(targetRect.bottom + gap);
  const left = clampX(targetRect.right - size);
  return { top, left };
}
