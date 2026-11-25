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
 * Used to let Ctrl+C copy normally when the user has highlighted text.
 *
 * Accepts an optional override for testing environments without a real
 * `window.getSelection`.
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

/** Dispatch the shared navigation CustomEvent that other components may listen to. */
export function dispatchNavigateEvent(tab: TabType): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('samsspace:navigate', { detail: { tab } }),
    );
  }
}

// ---------------------------------------------------------------------------
// Handler factory (exported for testing without React)
// ---------------------------------------------------------------------------

/**
 * Creates the keydown event handler used by the hook.
 *
 * Separated from the hook so it can be tested in a pure Node environment
 * without jsdom or @testing-library/react.
 *
 * @param getOpts  Accessor for the latest options (avoids stale closures).
 * @param stacks   Mutable undo/redo stacks shared with the hook.
 * @param _getSelection  Injectable selection reader (for tests).
 */
export function createKeydownHandler(
  getOpts: () => KeyboardShortcutsOptions,
  stacks: UndoRedoStacks,
  _getSelection?: () => Selection | null,
): (e: KeyboardEvent) => void {
  /** Navigate to a tab, optionally pushing an undo entry. */
  function navigateTo(tab: TabType, pushUndo = true): void {
    const o = getOpts();
    if (pushUndo) {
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

    const target = e.target as Element | null;
    const inEditable = isEditableTarget(target);
    const isCtrl = e.ctrlKey || e.metaKey;

    // ── Ctrl shortcuts ──────────────────────────────────────────────────────
    if (isCtrl) {
      const key = e.key.toLowerCase();

      // Ctrl+I — Open AI chat
      if (key === 'i' && !e.shiftKey && !e.altKey) {
        if (inEditable || e.repeat) return;
        e.preventDefault();
        o.setIsAIChatOpen(true);
        return;
      }

      // Ctrl+E — Toggle chat expansion
      if (key === 'e' && !e.shiftKey && !e.altKey) {
        if (inEditable || e.repeat) return;
        e.preventDefault();
        if (!o.isAIChatOpen) {
          o.setIsAIChatOpen(true);
        } else if (!o.isChatMaximized) {
          o.setIsChatMaximized(true);
        } else {
          o.setIsChatMaximized(false);
        }
        return;
      }

      // Ctrl+T — To-Do
      if (key === 't' && !e.shiftKey && !e.altKey) {
        if (inEditable || e.repeat) return;
        e.preventDefault();
        navigateTo('todo');
        return;
      }

      // Ctrl+B — Books
      if (key === 'b' && !e.shiftKey && !e.altKey) {
        if (inEditable || e.repeat) return;
        e.preventDefault();
        navigateTo('books');
        return;
      }

      // Ctrl+D — Diary
      if (key === 'd' && !e.shiftKey && !e.altKey) {
        if (inEditable || e.repeat) return;
        e.preventDefault();
        navigateTo('diary');
        return;
      }

      // Ctrl+S — Settings
      if (key === 's' && !e.shiftKey && !e.altKey) {
        if (inEditable || e.repeat) return;
        e.preventDefault();
        navigateTo('settings');
        return;
      }

      // Ctrl+C — Category (only when no text is selected)
      if (key === 'c' && !e.shiftKey && !e.altKey) {
        // Always allow native copy when text is selected or inside an editable
        if (inEditable || hasTextSelection(_getSelection)) return;
        if (e.repeat) return;
        e.preventDefault();
        navigateTo('category');
        return;
      }

      // Ctrl+Z — Undo
      if (key === 'z' && !e.shiftKey && !e.altKey) {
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

      // Ctrl+Shift+Z — Redo
      if (key === 'z' && e.shiftKey && !e.altKey) {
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

      // Let all other Ctrl combos through
      return;
    }

    // ── Legacy PC digit shortcuts (no Ctrl) ─────────────────────────────────
    if (!o.isPC) return;
    if (inEditable) return;

    const legacyMap: Partial<Record<string, TabType>> = {
      '1': 'todo', '2': 'plan', '3': 'weekly', '4': 'monthly',
      '5': 'add_task', '6': 'note', 'd': 'diary', '7': 'category',
      '9': 'books', '8': 'analytics', '0': 'settings',
    };
    const legacyTab = legacyMap[e.key.toLowerCase()];
    if (legacyTab) {
      e.preventDefault();
      navigateTo(legacyTab);
      return;
    }

    // Space — Pomodoro pause / resume
    if (e.key === ' ' && o.activeTimer) {
      e.preventDefault();
      o.isTimerRunning ? o.pauseTimer() : o.resumeTimer();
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
 * every global shortcut in one place, replacing the ad-hoc block previously
 * scattered through `page.tsx`.
 *
 * Shortcuts:
 *   Ctrl+I           → Open AI chat
 *   Ctrl+E           → Toggle chat expansion (open → maximise → restore)
 *   Ctrl+T           → To-Do list
 *   Ctrl+B           → Book planner
 *   Ctrl+D           → Diary
 *   Ctrl+S           → Settings
 *   Ctrl+C           → Category (only when no text is selected)
 *   Ctrl+Z           → Undo last navigation
 *   Ctrl+Shift+Z     → Redo last undone navigation
 *
 * Legacy PC shortcuts (preserved):
 *   1-9, 0           → Tab navigation by index
 *   d                → Diary
 *   Space            → Pomodoro pause / resume
 */
export function useKeyboardShortcuts(opts: KeyboardShortcutsOptions): void {
  // Store opts in a ref so the event handler is never stale without
  // needing to be re-registered every time a prop changes.
  const optsRef = useRef(opts);
  optsRef.current = opts;

  // Undo / redo stacks hold callbacks that reverse a navigation action.
  const stacksRef = useRef<UndoRedoStacks>({ undo: [], redo: [] });

  useEffect(() => {
    const handler = createKeydownHandler(
      () => optsRef.current,
      stacksRef.current,
    );

    // Capture phase: intercept before components that may stopPropagation
    window.addEventListener('keydown', handler, { capture: true });
    return () => window.removeEventListener('keydown', handler, { capture: true });

    // opts values are read via optsRef.current, so this effect runs once only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
