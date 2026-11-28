'use client';

import { useEffect, useRef } from 'react';
import type { TabType } from '@/components/Navigation/PhoneTabBar';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface KeyboardShortcutsOptions {
  /** Whether the user is fully authenticated (shortcuts are disabled otherwise). */
  isAuthenticated: boolean | null;
  /** Whether a login modal is currently open (shortcuts suppressed). */
  isLoginOpen: boolean;
  /** True when running on a PC/desktop device. */
  isPC: boolean;
  /** Current active tab — needed so we can push undo entries. */
  currentTab: TabType;
  /** Navigate to a tab. */
  setCurrentTab: (tab: TabType) => void;
  /** Whether the AI chat panel is open. */
  isAIChatOpen: boolean;
  /** Open / close the AI chat panel. */
  setIsAIChatOpen: (open: boolean) => void;
  /** Whether the AI chat panel is maximized. */
  isChatMaximized: boolean;
  /** Maximize / restore the AI chat panel. */
  setIsChatMaximized: (maximized: boolean) => void;
  /** True when the Pomodoro timer is running. */
  isTimerRunning: boolean;
  /** An active timer object (null when no timer is running). */
  activeTimer: unknown;
  /** Pause the Pomodoro timer. */
  pauseTimer: () => void;
  /** Resume the Pomodoro timer. */
  resumeTimer: () => void;
}

/** Mutable stacks injected into the handler (owned by the hook via useRef). */
export interface UndoRedoStacks {
  undo: Array<() => void>;
  redo: Array<() => void>;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for testing)
// ---------------------------------------------------------------------------

/**
 * Returns true when the event's target is an editable form field or
 * a contenteditable element — shortcuts must not fire inside these.
 */
export function isEditableTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = (el as HTMLElement).tagName;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return true;
  if ((el as HTMLElement).isContentEditable) return true;
  return false;
}

/**
 * Returns true when the browser currently has a non-empty text selection.
 * Kept exported for compatibility/utilities.
 */
export function hasTextSelection(
  getSelection: () => Selection | null = () =>
    typeof window !== 'undefined' ? window.getSelection() : null,
): boolean {
  try {
    return (getSelection()?.toString().trim() ?? '') !== '';
  } catch {
    return false;
  }
}

/**
 * Normalizes a keyboard letter across platforms (including macOS Option+letter,
 * where `e.key` becomes a symbol such as `∫` while `e.code` stays `KeyB`).
 */
export function getNormalizedLetter(e: KeyboardEvent): string {
  const lower = (e.key ?? '').toLowerCase();
  if (/^[a-z]$/.test(lower)) return lower;
  if (typeof e.code === 'string' && /^Key[A-Z]$/.test(e.code)) {
    return e.code.slice(3).toLowerCase();
  }
  return lower;
}

/** Dispatch the shared navigation CustomEvent that other components may listen to. */
export function dispatchNavigateEvent(tab: TabType): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('samsspace:navigate', { detail: { tab } }),
    );
  }
}

// ---------------------------------------------------------------------------
// Lookup tables (Chrome-conflict-free)
// ---------------------------------------------------------------------------

/**
 * Alt+<key> tab navigation map.
 * Carefully excludes Alt+D (Chrome address bar), Alt+E / Alt+F (Chrome menu),
 * and browser Alt+Arrow / Alt+Home navigation shortcuts.
 */
const ALT_TAB_MAP: Partial<Record<string, TabType>> = {
  t: 'todo',     // Alt+T → To-Do list     (replaces Chrome New Tab Ctrl+T)
  b: 'books',    // Alt+B → Book planner   (replaces Bookmarks Ctrl+B)
  j: 'diary',    // Alt+J → Diaries/Journal(replaces Chrome Bookmark Ctrl+D & Omnibox Alt+D)
  s: 'settings', // Alt+S → Settings       (replaces Chrome Save Page Ctrl+S)
  c: 'category', // Alt+C → Coping/Category(replaces System Copy Ctrl+C)
};

/** Legacy single-key PC shortcuts preserved for backward compatibility. */
const LEGACY_TAB_MAP: Partial<Record<string, TabType>> = {
  '1': 'todo',
  '2': 'plan',
  '3': 'weekly',
  '4': 'monthly',
  '5': 'add_task',
  '6': 'note',
  d: 'diary',
  '7': 'category',
  '9': 'books',
  '8': 'analytics',
  '0': 'settings',
};

// ---------------------------------------------------------------------------
// Handler factory (exported for testing without React)
// ---------------------------------------------------------------------------

/**
 * Creates the keydown event handler used by the hook.
 *
 * Separated from the hook so it can be tested in a pure Node environment
 * without jsdom or @testing-library/react.
 *
 * @param getOpts              Accessor for the latest options (avoids stale closures).
 * @param stacks               Mutable undo/redo stacks shared with the hook.
 * @param onAltShortcutHandled Optional hook invoked when an Alt shortcut matches
 *                             (used to suppress Windows Alt-keyup menu focus).
 */
export function createKeydownHandler(
  getOpts: () => KeyboardShortcutsOptions,
  stacks: UndoRedoStacks,
  onAltShortcutHandled?: () => void,
): (e: KeyboardEvent) => void {
  /** Navigate to a tab, pushing an undo entry only when actually switching tabs. */
  function navigateTo(tab: TabType, pushUndo = true): void {
    const o = getOpts();
    if (pushUndo && o.currentTab !== tab) {
      const previousTab = o.currentTab;
      stacks.undo.push(() => navigateTo(previousTab, false));
      stacks.redo = [];
    }
    o.setCurrentTab(tab);
    dispatchNavigateEvent(tab);
  }

  return function handler(e: KeyboardEvent): void {
    const o = getOpts();

    // Global guards
    if (!o.isAuthenticated) return;
    if (o.isLoginOpen) return;
    if (e.getModifierState?.('AltGraph')) return;

    const target = e.target as Element | null;
    const inEditable = isEditableTarget(target);
    const isCtrl = e.ctrlKey || e.metaKey;
    const letter = getNormalizedLetter(e);

    // ── Ctrl shortcuts (only Chrome-safe combos) ─────────────────────────────
    if (isCtrl && !e.altKey) {
      // Ctrl+Z — Undo last navigation (safe outside editable inputs)
      if (letter === 'z' && !e.shiftKey) {
        if (inEditable || e.repeat) return;
        const fn = stacks.undo.pop();
        if (fn) {
          e.preventDefault();
          const currentTab = getOpts().currentTab;
          stacks.redo.push(() => navigateTo(currentTab, false));
          fn();
        }
        return;
      }

      // Ctrl+Shift+Z — Redo last undone navigation (safe outside editable inputs)
      if (letter === 'z' && e.shiftKey) {
        if (inEditable || e.repeat) return;
        const fn = stacks.redo.pop();
        if (fn) {
          e.preventDefault();
          const currentTab = getOpts().currentTab;
          stacks.undo.push(() => navigateTo(currentTab, false));
          fn();
        }
        return;
      }

      // Let all native Chrome/OS Ctrl shortcuts (Ctrl+T, Ctrl+D, Ctrl+S, Ctrl+C, Ctrl+E, ...) work naturally
      return;
    }

    // ── Alt shortcuts (Chrome-conflict-free replacements) ────────────────────
    if (e.altKey && !isCtrl && !e.shiftKey) {
      if (inEditable) return;

      // Alt+M — Toggle AI Chat expansion (open → maximise → restore)
      // Replaces Ctrl+E (Chrome omnibox search) and avoids Alt+E (Chrome menu).
      if (letter === 'm') {
        if (e.repeat) return;
        e.preventDefault();
        onAltShortcutHandled?.();
        if (!o.isAIChatOpen) {
          o.setIsAIChatOpen(true);
        } else if (!o.isChatMaximized) {
          o.setIsChatMaximized(true);
        } else {
          o.setIsChatMaximized(false);
        }
        return;
      }

      // Alt+T / Alt+B / Alt+J / Alt+S / Alt+C — Tab navigation
      const altTab = ALT_TAB_MAP[letter];
      if (altTab) {
        if (e.repeat) return;
        e.preventDefault();
        onAltShortcutHandled?.();
        navigateTo(altTab);
        return;
      }

      return;
    }

    // ── Legacy PC shortcuts (no Ctrl, no Alt) ────────────────────────────────
    if (!o.isPC) return;
    if (inEditable) return;
    if (e.altKey || isCtrl) return;

    const legacyKey = (e.key ?? '').toLowerCase();

    // A — Toggle AI Chat (open ↔ close) outside editable inputs on PC
    if (legacyKey === 'a') {
      if (e.repeat) return;
      e.preventDefault();
      if (o.isAIChatOpen) {
        o.setIsAIChatOpen(false);
        if (o.isChatMaximized) {
          o.setIsChatMaximized(false);
        }
      } else {
        o.setIsAIChatOpen(true);
      }
      return;
    }

    const legacyTab = LEGACY_TAB_MAP[legacyKey];
    if (legacyTab) {
      if (e.repeat) return;
      e.preventDefault();
      navigateTo(legacyTab);
      return;
    }

    // Space — Pomodoro pause / resume
    if (e.key === ' ' && o.activeTimer) {
      if (e.repeat) return;
      e.preventDefault();
      if (o.isTimerRunning) {
        o.pauseTimer();
      } else {
        o.resumeTimer();
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * Centralised keyboard-shortcut manager for Sam'Space.
 *
 * Mounts a single `keydown` listener (capture phase) on `window` and handles
 * every global shortcut in one place without conflicting with Chrome shortcuts.
 *
 * ┌──────────────────┬──────────────────────────────────────────────────────┐
 * │ Shortcut         │ Action                                               │
 * ├──────────────────┼──────────────────────────────────────────────────────┤
 * │ A                │ Toggle AI Chat (open ↔ close)                        │
 * │ Alt+M            │ Toggle AI Chat expansion (open → maximise → restore) │
 * │ Alt+T            │ Open To-Do list          (replaces Chrome Ctrl+T)    │
 * │ Alt+B            │ Open Book planner        (replaces Ctrl+B)           │
 * │ Alt+J            │ Open Diaries (Journal)   (replaces Chrome Ctrl+D)    │
 * │ Alt+S            │ Open Settings            (replaces Chrome Ctrl+S)    │
 * │ Alt+C            │ Open Coping / Categories (replaces OS Copy Ctrl+C)   │
 * │ Ctrl+Z           │ Undo last navigation                                 │
 * │ Ctrl+Shift+Z     │ Redo last undone navigation                          │
 * ├──────────────────┼──────────────────────────────────────────────────────┤
 * │ 1–9, 0, d        │ Legacy PC tab switching (unchanged)                  │
 * │ Space            │ Pomodoro pause / resume  (unchanged)                 │
 * └──────────────────┴──────────────────────────────────────────────────────┘
 */
export function useKeyboardShortcuts(opts: KeyboardShortcutsOptions): void {
  const optsRef = useRef(opts);
  const stacksRef = useRef<UndoRedoStacks>({ undo: [], redo: [] });
  const altShortcutHandledRef = useRef(false);

  // Sync latest options outside render so the capture listener stays stable
  useEffect(() => {
    optsRef.current = opts;
  });

  useEffect(() => {
    const handler = createKeydownHandler(
      () => optsRef.current,
      stacksRef.current,
      () => {
        altShortcutHandledRef.current = true;
      },
    );

    // Suppress Windows/Chrome Alt-keyup menu focus when one of our Alt combos ran
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt' && altShortcutHandledRef.current) {
        altShortcutHandledRef.current = false;
        e.preventDefault();
      }
    };

    const handleBlur = () => {
      altShortcutHandledRef.current = false;
    };

    window.addEventListener('keydown', handler, { capture: true });
    window.addEventListener('keyup', handleKeyUp, { capture: true });
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handler, { capture: true });
      window.removeEventListener('keyup', handleKeyUp, { capture: true });
      window.removeEventListener('blur', handleBlur);
    };
    // opts values are read via optsRef.current, so this effect runs once only.
  }, []);
}
