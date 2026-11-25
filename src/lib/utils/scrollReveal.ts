export interface RectMetrics {
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export const SCROLL_REVEAL_QUERY = [
  '[data-scroll-reveal="true"]',
  '.v-card',
  '.g-card',
  '.card',
  'section',
  'article',
  'blockquote',
  'figure',
  'img',
  'h1',
  'h2',
  'h3',
  'h4',
  '.quiz-page main > div',
  '.quiz-page main section',
].join(', ');

const EXCLUDED_ANCESTORS = [
  '[data-scroll-reveal="off"]',
  '[hidden]',
  '.app-header',
  '.workspace-sidebar',
  '.workspace-sidebar-slot',
  '.mobile-nav-drawer',
  '.phone-nav-shell',
  '.chat-sidebar',
  '.chat-sidebar-slot',
  '.chat-panel-header',
  '.chat-quick-actions',
  '.selection-ai-button',
  'button',
  '[role="button"]',
].join(', ');

/**
 * Determine whether a DOM node is a valid candidate for scroll-triggered entrance animation.
 */
export function isScrollRevealCandidate(el: HTMLElement): boolean {
  if (!el || el.nodeType !== 1) return false;
  if (el.getAttribute('data-scroll-reveal') === 'off' || el.hasAttribute('data-reveal-container')) {
    return false;
  }
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }

  // Must reside inside application content areas rather than persistent app chrome
  const inAppContent = Boolean(
    el.closest('#screen-content, #main-content, .quiz-page, .v-modal-backdrop, .v-modal-dialog, [data-reveal-root="true"]')
  );
  if (!inAppContent) return false;

  // Exclude navigation chrome, headers, buttons, and explicit opt-outs
  if (el.closest(EXCLUDED_ANCESTORS)) {
    return false;
  }

  // Do not animate tiny inline decorative icons/avatars
  if (el.tagName === 'IMG' && !el.hasAttribute('data-scroll-reveal')) {
    const w = el.getAttribute('width');
    const h = el.getAttribute('height');
    if ((w && Number(w) <= 44) || (h && Number(h) <= 44)) {
      return false;
    }
    const styleWidth = Number.parseFloat(el.style.width || '');
    const styleHeight = Number.parseFloat(el.style.height || '');
    if ((Number.isFinite(styleWidth) && styleWidth <= 44) || (Number.isFinite(styleHeight) && styleHeight <= 44)) {
      return false;
    }
  }

  // Never hide structural multi-card wrapper sections unless explicitly tagged for reveal
  if (
    !el.hasAttribute('data-scroll-reveal') &&
    !el.classList.contains('v-card') &&
    !el.classList.contains('g-card') &&
    (el.tagName === 'SECTION' || el.tagName === 'DIV') &&
    el.querySelector('.v-card, .g-card, section, article') !== null
  ) {
    return false;
  }

  return true;
}

/**
 * Compute subtle staggered delay (in ms), capped per viewport batch so long pages never lag.
 */
export function computeRevealStaggerDelayMs(batchIndex: number, stepMs = 45, maxDelayMs = 225): number {
  if (!Number.isFinite(batchIndex) || batchIndex <= 0) return 0;
  return Math.min(Math.round(batchIndex * stepMs), maxDelayMs);
}

/**
 * Decide whether an element should animate immediately (inside or above current viewport)
 * or if an oversized wrapper should skip hiding altogether.
 */
export function classifyRevealPosition(
  rect: RectMetrics,
  viewportHeight: number
): 'reveal-now' | 'reveal-already-passed' | 'wait' {
  if (rect.height === 0 && rect.width === 0) return 'wait';

  // Already scrolled completely above the top of the viewport: mark done/visible with 0ms delay
  if (rect.bottom <= 0) {
    return 'reveal-already-passed';
  }

  // Inside current viewport (with 24px buffer before bottom edge)
  if (rect.top < Math.max(200, viewportHeight - 16)) {
    return 'reveal-now';
  }

  return 'wait';
}
