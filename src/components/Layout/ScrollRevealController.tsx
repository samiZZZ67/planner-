'use client';

import { useEffect } from 'react';
import {
  SCROLL_REVEAL_QUERY,
  classifyRevealPosition,
  computeRevealStaggerDelayMs,
  isScrollRevealCandidate,
} from '@/lib/utils/scrollReveal';

/**
 * Global scroll-triggered entrance animation controller across all pages, tabs,
 * dynamically loaded content blocks, long books, and scrollable reading modals.
 */
export function ScrollRevealController() {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const rootEl = document.documentElement;
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const managedElements = new Set<HTMLElement>();
    const pendingElements = new Set<HTMLElement>();
    const doneTimers = new WeakMap<HTMLElement, number>();

    let intersectionObserver: IntersectionObserver | null = null;
    let mutationObserver: MutationObserver | null = null;
    let scanRafId: number | null = null;
    let sweepRafId: number | null = null;
    let batchCounter = 0;
    let batchResetTimer: number | null = null;

    const clearDoneTimer = (el: HTMLElement) => {
      const existing = doneTimers.get(el);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        doneTimers.delete(el);
      }
    };

    const scheduleDoneCleanup = (el: HTMLElement, delayMs: number) => {
      clearDoneTimer(el);
      const timerId = window.setTimeout(() => {
        if (el.getAttribute('data-reveal-state') === 'visible') {
          el.setAttribute('data-reveal-state', 'done');
          el.style.removeProperty('--reveal-delay');
        }
        doneTimers.delete(el);
      }, 480 + delayMs);
      doneTimers.set(el, timerId);
    };

    const revealElement = (el: HTMLElement, immediate = false) => {
      if (!el.isConnected) {
        pendingElements.delete(el);
        managedElements.delete(el);
        return;
      }

      const currentState = el.getAttribute('data-reveal-state');
      if (currentState === 'visible' || currentState === 'done') return;

      pendingElements.delete(el);
      intersectionObserver?.unobserve(el);

      if (immediate || motionQuery.matches) {
        el.style.removeProperty('--reveal-delay');
        el.setAttribute('data-reveal-state', 'done');
        return;
      }

      const delayMs = computeRevealStaggerDelayMs(batchCounter);
      batchCounter += 1;
      if (batchResetTimer !== null) window.clearTimeout(batchResetTimer);
      batchResetTimer = window.setTimeout(() => {
        batchCounter = 0;
        batchResetTimer = null;
      }, 90);

      el.style.setProperty('--reveal-delay', `${delayMs}ms`);
      el.setAttribute('data-reveal-state', 'visible');

      const handleAnimEnd = () => {
        if (el.getAttribute('data-reveal-state') === 'visible') {
          el.setAttribute('data-reveal-state', 'done');
          el.style.removeProperty('--reveal-delay');
        }
        clearDoneTimer(el);
      };
      el.addEventListener('animationend', handleAnimEnd, { once: true });
      scheduleDoneCleanup(el, delayMs);
    };

    const registerCandidate = (el: HTMLElement) => {
      if (managedElements.has(el)) return;
      if (!isScrollRevealCandidate(el)) return;

      managedElements.add(el);

      if (motionQuery.matches) {
        el.setAttribute('data-reveal-state', 'done');
        return;
      }

      const rect = el.getBoundingClientRect();
      // Skip hiding tiny/hidden elements or overly tall outer wrappers
      if ((rect.width === 0 && rect.height === 0) || rect.height > window.innerHeight * 1.45 && !el.hasAttribute('data-scroll-reveal')) {
        el.setAttribute('data-reveal-state', 'done');
        return;
      }

      const pos = classifyRevealPosition(rect, window.innerHeight);
      if (pos === 'reveal-already-passed') {
        revealElement(el, true);
        return;
      }
      if (pos === 'reveal-now') {
        el.setAttribute('data-reveal-state', 'pending');
        // Next frame triggers visible so initial CSS keyframes play smoothly
        window.requestAnimationFrame(() => revealElement(el, false));
        return;
      }

      el.setAttribute('data-reveal-state', 'pending');
      pendingElements.add(el);
      intersectionObserver?.observe(el);
    };

    const scanSubtree = (root: ParentNode) => {
      if (root instanceof HTMLElement && root.matches(SCROLL_REVEAL_QUERY)) {
        registerCandidate(root);
      }
      const matches = root.querySelectorAll<HTMLElement>(SCROLL_REVEAL_QUERY);
      for (const el of matches) {
        registerCandidate(el);
      }
    };

    const sweepVisiblePending = () => {
      sweepRafId = null;
      if (motionQuery.matches) return;
      const vh = window.innerHeight;
      for (const el of Array.from(pendingElements)) {
        if (!el.isConnected) {
          pendingElements.delete(el);
          managedElements.delete(el);
          continue;
        }
        const rect = el.getBoundingClientRect();
        const pos = classifyRevealPosition(rect, vh);
        if (pos === 'reveal-already-passed') {
          revealElement(el, true);
        } else if (pos === 'reveal-now') {
          revealElement(el, false);
        }
      }
    };

    const scheduleSweep = () => {
      if (sweepRafId !== null) return;
      sweepRafId = window.requestAnimationFrame(sweepVisiblePending);
    };

    const queuedRoots = new Set<HTMLElement>();
    const scheduleScan = (node: HTMLElement) => {
      queuedRoots.add(node);
      if (scanRafId !== null) return;
      scanRafId = window.requestAnimationFrame(() => {
        scanRafId = null;
        for (const candidateRoot of queuedRoots) {
          if (candidateRoot.isConnected) {
            scanSubtree(candidateRoot);
          }
        }
        queuedRoots.clear();
      });
    };

    const enableAnimations = () => {
      if (motionQuery.matches) {
        rootEl.removeAttribute('data-scroll-reveal-active');
        for (const el of managedElements) {
          el.setAttribute('data-reveal-state', 'done');
          el.style.removeProperty('--reveal-delay');
        }
        return;
      }

      rootEl.setAttribute('data-scroll-reveal-active', 'true');

      if (!intersectionObserver && typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver(
          entries => {
            for (const entry of entries) {
              const target = entry.target as HTMLElement;
              if (entry.isIntersecting) {
                revealElement(target, false);
              } else if (entry.boundingClientRect.bottom <= 0) {
                revealElement(target, true);
              }
            }
          },
          {
            root: null,
            rootMargin: '0px 0px -24px 0px',
            threshold: 0.01,
          }
        );
      }

      scanSubtree(document.body);
    };

    enableAnimations();

    mutationObserver = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const added of mutation.addedNodes) {
          if (added instanceof HTMLElement) {
            scheduleScan(added);
          }
        }
      }
    });
    mutationObserver.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('scroll', scheduleSweep, { capture: true, passive: true });
    window.addEventListener('resize', scheduleSweep, { passive: true });
    motionQuery.addEventListener?.('change', enableAnimations);

    return () => {
      rootEl.removeAttribute('data-scroll-reveal-active');
      if (scanRafId !== null) window.cancelAnimationFrame(scanRafId);
      if (sweepRafId !== null) window.cancelAnimationFrame(sweepRafId);
      if (batchResetTimer !== null) window.clearTimeout(batchResetTimer);
      intersectionObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('scroll', scheduleSweep, { capture: true });
      window.removeEventListener('resize', scheduleSweep);
      motionQuery.removeEventListener?.('change', enableAnimations);
      for (const el of managedElements) {
        clearDoneTimer(el);
      }
    };
  }, []);

  return null;
}
