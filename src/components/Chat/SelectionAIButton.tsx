'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { computeSelectionButtonPosition, type RectLike } from '@/lib/chat/selectionUtils';

interface SelectionAIButtonProps {
  avatarUrl: string;
  onAvatarError: () => void;
  onSelectTextForAI: (text: string) => void;
}

interface FloatingTarget {
  text: string;
  rect: RectLike;
  mode: 'selection' | 'hover';
  isTouch: boolean;
}

const INTERACTIVE_OR_IGNORED_SELECTOR = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'label',
  'nav',
  'header',
  '.workspace-sidebar',
  '.mobile-nav-drawer',
  '.phone-nav-shell',
  '.chat-panel-header',
  '.chat-quick-actions',
  '[role="button"]',
  '[role="tab"]',
  '[data-ai-selection-ignore="true"]',
].join(', ');

const READABLE_HOVER_CONTAINER_SELECTOR = [
  'p',
  'li',
  'blockquote',
  'pre',
  'code',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'td',
  'th',
  'dd',
  'dt',
  'figcaption',
  'article',
  '.formatted-message',
  '.v-task-title',
  '.g-task-title',
  '[contenteditable="true"]',
].join(', ');

function isInsideIgnoredControl(node: Node | null): boolean {
  let el: Element | null = node instanceof Element ? node : node?.parentElement ?? null;
  while (el) {
    if (el.matches(INTERACTIVE_OR_IGNORED_SELECTOR)) return true;
    const style = window.getComputedStyle(el);
    if (style.userSelect === 'none' || style.webkitUserSelect === 'none') return true;
    el = el.parentElement;
  }
  return false;
}

function isEditableFormControlFocused(): boolean {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function getLastNonEmptyRect(range: Range): RectLike | null {
  const rects = Array.from(range.getClientRects()).filter(r => r.width > 0.5 && r.height > 0.5);
  const chosen = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
  if (!chosen || (chosen.width <= 0.5 && chosen.height <= 0.5)) return null;
  if (chosen.bottom < 0 || chosen.top > window.innerHeight) return null;
  return {
    top: chosen.top,
    left: chosen.left,
    right: chosen.right,
    bottom: chosen.bottom,
    width: chosen.width,
    height: chosen.height,
  };
}

function resolveCaretTextNode(x: number, y: number): Node | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos?.offsetNode?.nodeType === Node.TEXT_NODE) return pos.offsetNode;
  }
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(x, y);
    if (range?.startContainer?.nodeType === Node.TEXT_NODE) return range.startContainer;
  }
  return null;
}

function findHoverTextTarget(x: number, y: number): FloatingTarget | null {
  const hitElement = document.elementFromPoint(x, y);
  if (!hitElement || isInsideIgnoredControl(hitElement)) return null;

  const textNode = resolveCaretTextNode(x, y);
  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return null;
  const parentEl = textNode.parentElement;
  if (!parentEl || isInsideIgnoredControl(parentEl)) return null;

  const semanticEl = parentEl.closest(READABLE_HOVER_CONTAINER_SELECTOR);
  const candidateEl = (semanticEl && !isInsideIgnoredControl(semanticEl)) ? semanticEl : parentEl;
  if (!(candidateEl instanceof HTMLElement)) return null;
  if (candidateEl.querySelector('button, input, textarea, select')) return null;

  const text = (candidateEl.innerText || candidateEl.textContent || '').trim();
  if (text.length < 12 || text.length > 1500) return null;

  const range = document.createRange();
  range.selectNodeContents(textNode);
  const nodeBox = range.getBoundingClientRect();
  if (
    x < nodeBox.left - 10 ||
    x > nodeBox.right + 16 ||
    y < nodeBox.top - 8 ||
    y > nodeBox.bottom + 8
  ) {
    return null;
  }

  const endRect = getLastNonEmptyRect(range);
  if (!endRect) return null;

  return {
    text,
    rect: endRect,
    mode: 'hover',
    isTouch: false,
  };
}

export function SelectionAIButton({
  avatarUrl,
  onAvatarError,
  onSelectTextForAI,
}: SelectionAIButtonProps) {
  const [target, setTarget] = useState<FloatingTarget | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const isMouseDraggingRef = useRef(false);
  const isActivatingButtonRef = useRef(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const hoverTimerRef = useRef<number | null>(null);
  const selectionRafRef = useRef<number | null>(null);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const syncFromWindowSelection = useCallback(() => {
    if (isActivatingButtonRef.current) return false;
    if (isEditableFormControlFocused()) {
      setTarget(prev => (prev?.mode === 'selection' ? null : prev));
      return false;
    }

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setTarget(prev => (prev?.mode === 'selection' ? null : prev));
      return false;
    }

    const exactText = sel.toString().replace(/^\s+|\s+$/g, '');
    if (!exactText) {
      setTarget(prev => (prev?.mode === 'selection' ? null : prev));
      return false;
    }

    const range = sel.getRangeAt(0);
    if (isInsideIgnoredControl(range.commonAncestorContainer)) {
      return false;
    }

    const rect = getLastNonEmptyRect(range);
    if (!rect) {
      setTarget(prev => (prev?.mode === 'selection' ? null : prev));
      return false;
    }

    clearHoverTimer();
    const isTouch =
      lastPointerTypeRef.current === 'touch' ||
      (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches);

    setTarget({
      text: exactText,
      rect,
      mode: 'selection',
      isTouch,
    });
    return true;
  }, [clearHoverTimer]);

  useEffect(() => {
    const scheduleSelectionSync = () => {
      if (isActivatingButtonRef.current) return;
      if (selectionRafRef.current !== null) {
        window.cancelAnimationFrame(selectionRafRef.current);
      }
      selectionRafRef.current = window.requestAnimationFrame(() => {
        selectionRafRef.current = null;
        if (isActivatingButtonRef.current) return;
        if (isMouseDraggingRef.current && lastPointerTypeRef.current === 'mouse') return;
        syncFromWindowSelection();
      });
    };

    const handlePointerDown = (e: PointerEvent) => {
      lastPointerTypeRef.current = e.pointerType || 'mouse';
      if (buttonRef.current?.contains(e.target as Node)) {
        isActivatingButtonRef.current = true;
        return;
      }

      isActivatingButtonRef.current = false;
      clearHoverTimer();
      setTarget(null);

      if (e.pointerType === 'mouse' && e.button === 0) {
        isMouseDraggingRef.current = true;
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      lastPointerTypeRef.current = e.pointerType || 'mouse';
      isMouseDraggingRef.current = false;
      if (isActivatingButtonRef.current) {
        window.setTimeout(() => {
          isActivatingButtonRef.current = false;
        }, 120);
        return;
      }
      window.setTimeout(() => {
        syncFromWindowSelection();
      }, e.pointerType === 'touch' ? 40 : 0);
    };

    const handlePointerCancel = () => {
      isMouseDraggingRef.current = false;
      isActivatingButtonRef.current = false;
      clearHoverTimer();
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      lastPointerTypeRef.current = 'mouse';

      if (e.buttons === 0) {
        isMouseDraggingRef.current = false;
      }
      if (e.buttons !== 0 || isMouseDraggingRef.current) {
        clearHoverTimer();
        return;
      }

      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) {
        clearHoverTimer();
        return;
      }

      if (buttonRef.current?.contains(e.target as Node)) {
        clearHoverTimer();
        return;
      }

      const clientX = e.clientX;
      const clientY = e.clientY;
      clearHoverTimer();
      hoverTimerRef.current = window.setTimeout(() => {
        const hoverTarget = findHoverTextTarget(clientX, clientY);
        setTarget(prev => {
          const hasSelectionNow = (() => {
            const current = window.getSelection();
            return Boolean(current && !current.isCollapsed && current.toString().trim());
          })();
          if (hasSelectionNow) return prev;
          return hoverTarget;
        });
      }, 140);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearHoverTimer();
        setTarget(null);
        return;
      }
      if (e.shiftKey || e.key === 'Control' || e.key === 'Meta' || e.key.startsWith('Arrow')) {
        scheduleSelectionSync();
      }
    };

    const handleScroll = () => {
      clearHoverTimer();
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) {
        scheduleSelectionSync();
      } else {
        setTarget(null);
      }
    };

    const handleWindowBlur = () => {
      isMouseDraggingRef.current = false;
      isActivatingButtonRef.current = false;
      clearHoverTimer();
    };

    document.addEventListener('selectionchange', scheduleSelectionSync);
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('pointerup', handlePointerUp, true);
    document.addEventListener('pointercancel', handlePointerCancel, true);
    document.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('keyup', handleKeyUp);
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleScroll, { passive: true });
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      clearHoverTimer();
      if (selectionRafRef.current !== null) {
        window.cancelAnimationFrame(selectionRafRef.current);
      }
      document.removeEventListener('selectionchange', scheduleSelectionSync);
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('pointerup', handlePointerUp, true);
      document.removeEventListener('pointercancel', handlePointerCancel, true);
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleScroll);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [clearHoverTimer, syncFromWindowSelection]);

  if (!target || typeof window === 'undefined') return null;

  const buttonSize = target.isTouch ? 28 : 24;
  const coords = computeSelectionButtonPosition(
    target.rect,
    { width: window.innerWidth, height: window.innerHeight },
    { isTouch: target.isTouch, buttonSize },
  );

  const isDefaultIcon = avatarUrl === '/icons/icon-192.png';

  const handleActivate = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    isActivatingButtonRef.current = false;
    const capturedText = target.text;
    setTarget(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // Ignore selection clear error on detached ranges
    }
    onSelectTextForAI(capturedText);
  };

  return (
    <button
      ref={buttonRef}
      type="button"
      data-ai-selection-ignore="true"
      className={`selection-ai-button${target.isTouch ? ' is-touch' : ''}`}
      style={{
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: `${buttonSize}px`,
        height: `${buttonSize}px`,
      }}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        isActivatingButtonRef.current = true;
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        isActivatingButtonRef.current = true;
      }}
      onClick={handleActivate}
      title="Send to Sam's AI"
      aria-label="Send selected text to Sam's AI"
    >
      <img
        src={avatarUrl}
        alt=""
        aria-hidden="true"
        onError={onAvatarError}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          objectPosition: isDefaultIcon ? 'center 42%' : 'center',
          transform: isDefaultIcon ? 'scale(1.34)' : 'scale(1.08)',
          display: 'block',
          pointerEvents: 'none',
        }}
      />
    </button>
  );
}
