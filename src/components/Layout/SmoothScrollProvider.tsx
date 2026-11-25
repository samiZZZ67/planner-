'use client';

import { useEffect } from 'react';
import {
  canScrollInDirection,
  computeSmoothScrollStep,
  isSteppedMouseWheelEvent,
  normalizeWheelDeltaY,
} from '@/lib/utils/smoothScroll';

const NATIVE_INPUT_TAGS = new Set(['TEXTAREA', 'SELECT', 'OPTION', 'INPUT']);

type ScrollTarget = HTMLElement | null; // null represents root document viewport

function isEditableInput(start: EventTarget | null, deltaY: number): boolean {
  let node = start instanceof HTMLElement ? start : null;
  while (node && node !== document.body) {
    if (NATIVE_INPUT_TAGS.has(node.tagName)) {
      if (canScrollInDirection({
        scrollTop: node.scrollTop,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      }, deltaY)) {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

function getScrollableAncestor(start: EventTarget | null, deltaY: number): ScrollTarget {
  let node = start instanceof HTMLElement ? start : null;
  const docEl = document.scrollingElement || document.documentElement;

  while (node && node !== document.body && node !== docEl) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      const canScroll = canScrollInDirection({
        scrollTop: node.scrollTop,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
      }, deltaY);
      if (canScroll) {
        return node;
      }
      if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') {
        return node;
      }
    }
    node = node.parentElement;
  }

  return null;
}

function getTargetMetrics(target: ScrollTarget) {
  if (!target) {
    const root = document.scrollingElement || document.documentElement;
    return {
      scrollTop: window.scrollY,
      scrollHeight: root.scrollHeight,
      clientHeight: window.innerHeight,
    };
  }
  return {
    scrollTop: target.scrollTop,
    scrollHeight: target.scrollHeight,
    clientHeight: target.clientHeight,
  };
}

function applyScrollTop(target: ScrollTarget, top: number) {
  if (!target) {
    window.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  } else {
    target.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  }
}

/**
 * Provides fluid, frame-rate independent mouse-wheel interpolation globally across
 * the document and scrollable panels while preserving native touchpad, touch, and keyboard scrolling.
 */
export function SmoothScrollProvider() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    let rafId: number | null = null;
    let activeTarget: ScrollTarget = null;
    let lastWheelEventAt = 0;
    let lastFrameAt = 0;
    let currentY = window.scrollY;
    let targetY = window.scrollY;
    let lastWrittenY: number | null = null;

    const cancelAnimation = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastFrameAt = 0;
      lastWrittenY = null;
      const metrics = getTargetMetrics(activeTarget);
      currentY = metrics.scrollTop;
      targetY = metrics.scrollTop;
    };

    const tick = (now: number) => {
      const metrics = getTargetMetrics(activeTarget);
      // Abort cleanly if an external action (scrollbar drag, keyboard, tab switch) moved scroll position
      if (lastWrittenY !== null && Math.abs(metrics.scrollTop - lastWrittenY) > 2.5) {
        cancelAnimation();
        return;
      }

      const dtSeconds = lastFrameAt ? (now - lastFrameAt) / 1000 : 1 / 60;
      lastFrameAt = now;

      const { next, settled } = computeSmoothScrollStep(currentY, targetY, dtSeconds);
      currentY = next;
      lastWrittenY = currentY;

      applyScrollTop(activeTarget, currentY);

      if (settled) {
        rafId = null;
        lastFrameAt = 0;
        lastWrittenY = null;
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented || motionQuery.matches) return;

      const normalizedDeltaY = normalizeWheelDeltaY(e.deltaY, e.deltaMode, window.innerHeight);
      if (normalizedDeltaY === 0) return;

      const now = performance.now();
      const timeSinceLast = now - lastWheelEventAt;
      lastWheelEventAt = now;

      if (isEditableInput(e.target, normalizedDeltaY)) {
        return;
      }

      const nextTarget = getScrollableAncestor(e.target, normalizedDeltaY);
      const isMouseWheel = isSteppedMouseWheelEvent({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        timeSinceLastWheelMs: timeSinceLast,
        pageHeight: window.innerHeight,
      });

      if (!isMouseWheel) {
        // Yield cleanly to precision touchpads and pinch-zoom gestures
        if (rafId !== null) cancelAnimation();
        return;
      }

      const metrics = getTargetMetrics(nextTarget);
      if (!nextTarget) {
        const docStyle = window.getComputedStyle(document.documentElement);
        const bodyStyle = window.getComputedStyle(document.body);
        if (docStyle.overflowY === 'hidden' || bodyStyle.overflowY === 'hidden') {
          return;
        }
      }
      const maxTop = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
      if (maxTop <= 1 || (!canScrollInDirection(metrics, normalizedDeltaY) && (rafId === null || activeTarget !== nextTarget))) {
        return;
      }

      e.preventDefault();

      if (rafId === null || activeTarget !== nextTarget) {
        cancelAnimation();
        activeTarget = nextTarget;
        currentY = metrics.scrollTop;
        targetY = metrics.scrollTop;
      }

      targetY = Math.min(Math.max(0, targetY + normalizedDeltaY), maxTop);

      if (rafId === null) {
        lastFrameAt = 0;
        lastWrittenY = currentY;
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End' || e.key === ' ') {
        if (rafId !== null) cancelAnimation();
      }
    };

    const onExternalInterrupt = () => {
      if (rafId !== null) cancelAnimation();
    };

    const onMotionChange = () => {
      if (motionQuery.matches) cancelAnimation();
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('touchstart', onExternalInterrupt, { passive: true });
    window.addEventListener('pointerdown', onExternalInterrupt, { passive: true });
    window.addEventListener('keydown', onKeyDown, { passive: true });
    window.addEventListener('resize', onExternalInterrupt, { passive: true });
    motionQuery.addEventListener?.('change', onMotionChange);

    return () => {
      cancelAnimation();
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onExternalInterrupt);
      window.removeEventListener('pointerdown', onExternalInterrupt);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onExternalInterrupt);
      motionQuery.removeEventListener?.('change', onMotionChange);
    };
  }, []);

  return null;
}
