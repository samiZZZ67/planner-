/**
 * Tests for useKeyboardShortcuts helpers and createKeydownHandler.
 *
 * We test the pure handler factory (createKeydownHandler) and the helper
 * functions directly — no React, no jsdom, no @testing-library required.
 * The handler factory is fully decoupled from the React hook lifecycle.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isEditableTarget,
  hasTextSelection,
  createKeydownHandler,
  type KeyboardShortcutsOptions,
  type UndoRedoStacks,
} from './useKeyboardShortcuts';

// ---------------------------------------------------------------------------
// Minimal synthetic KeyboardEvent compatible with Node / vitest
// ---------------------------------------------------------------------------

function makeEvent(
  key: string,
  opts: {
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    repeat?: boolean;
    target?: object;
  } = {},
): KeyboardEvent {
  return {
    key,
    ctrlKey:  opts.ctrlKey  ?? false,
    metaKey:  false,
    shiftKey: opts.shiftKey ?? false,
    altKey:   opts.altKey   ?? false,
    repeat:   opts.repeat   ?? false,
    target:   opts.target   ?? null,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
}

/** Fake element that looks like a given tag. */
function fakeEl(tag: string, contentEditable = 'false'): Element {
  return { tagName: tag, isContentEditable: contentEditable === 'true' } as unknown as Element;
}

// ---------------------------------------------------------------------------
// Helper: build a minimal opts object
// ---------------------------------------------------------------------------

function makeOpts(overrides: Partial<KeyboardShortcutsOptions> = {}): KeyboardShortcutsOptions {
  return {
    isAuthenticated:    true,
    isLoginOpen:        false,
    isPC:               true,
    currentTab:         'todo',
    setCurrentTab:      vi.fn(),
    isAIChatOpen:       false,
    setIsAIChatOpen:    vi.fn(),
    isChatMaximized:    false,
    setIsChatMaximized: vi.fn(),
    isTimerRunning:     false,
    activeTimer:        null,
    pauseTimer:         vi.fn(),
    resumeTimer:        vi.fn(),
    ...overrides,
  };
}

function makeStacks(): UndoRedoStacks {
  return { undo: [], redo: [] };
}

// ---------------------------------------------------------------------------
// isEditableTarget
// ---------------------------------------------------------------------------

describe('isEditableTarget', () => {
  it('returns false for null', () => {
    expect(isEditableTarget(null)).toBe(false);
  });

  it('returns true for INPUT', () => {
    expect(isEditableTarget(fakeEl('INPUT'))).toBe(true);
  });

  it('returns true for TEXTAREA', () => {
    expect(isEditableTarget(fakeEl('TEXTAREA'))).toBe(true);
  });

  it('returns true for SELECT', () => {
    expect(isEditableTarget(fakeEl('SELECT'))).toBe(true);
  });

  it('returns true for a contenteditable element', () => {
    expect(isEditableTarget(fakeEl('DIV', 'true'))).toBe(true);
  });

  it('returns false for a plain div', () => {
    expect(isEditableTarget(fakeEl('DIV'))).toBe(false);
  });

  it('returns false for a SPAN', () => {
    expect(isEditableTarget(fakeEl('SPAN'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// hasTextSelection
// ---------------------------------------------------------------------------

describe('hasTextSelection', () => {
  it('returns false when selection is empty', () => {
    expect(hasTextSelection(() => ({ toString: () => '' }) as unknown as Selection)).toBe(false);
  });

  it('returns false when selection is whitespace only', () => {
    expect(hasTextSelection(() => ({ toString: () => '   ' }) as unknown as Selection)).toBe(false);
  });

  it('returns true when selection has text', () => {
    expect(hasTextSelection(() => ({ toString: () => 'hello' }) as unknown as Selection)).toBe(true);
  });

  it('returns false when getSelection returns null', () => {
    expect(hasTextSelection(() => null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — guard conditions
// ---------------------------------------------------------------------------

describe('createKeydownHandler — global guards', () => {
  it('ignores all events when isAuthenticated is false', () => {
    const opts = makeOpts({ isAuthenticated: false });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);
    const e = makeEvent('t', { ctrlKey: true });
    handler(e);
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it('ignores all events when isAuthenticated is null', () => {
    const opts = makeOpts({ isAuthenticated: null });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);
    handler(makeEvent('t', { ctrlKey: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it('ignores all events when login modal is open', () => {
    const opts = makeOpts({ isLoginOpen: true });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);
    handler(makeEvent('t', { ctrlKey: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — Ctrl+I
// ---------------------------------------------------------------------------

describe('Ctrl+I', () => {
  it('opens the AI chat', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('i', { ctrlKey: true }));
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(true);
  });

  it('is blocked inside INPUT', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('i', { ctrlKey: true, target: fakeEl('INPUT') }));
    expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
  });

  it('is blocked when event.repeat is true', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('i', { ctrlKey: true, repeat: true }));
    expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — Ctrl+E
// ---------------------------------------------------------------------------

describe('Ctrl+E', () => {
  it('opens chat when chat is closed', () => {
    const opts = makeOpts({ isAIChatOpen: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('e', { ctrlKey: true }));
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(true);
  });

  it('maximises when chat is open but not maximised', () => {
    const opts = makeOpts({ isAIChatOpen: true, isChatMaximized: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('e', { ctrlKey: true }));
    expect(opts.setIsChatMaximized).toHaveBeenCalledWith(true);
  });

  it('restores when chat is open and maximised', () => {
    const opts = makeOpts({ isAIChatOpen: true, isChatMaximized: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('e', { ctrlKey: true }));
    expect(opts.setIsChatMaximized).toHaveBeenCalledWith(false);
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — Tab shortcuts (Ctrl+T/B/D/S)
// ---------------------------------------------------------------------------

describe('Ctrl tab shortcuts', () => {
  it.each([
    ['t', 'todo'],
    ['b', 'books'],
    ['d', 'diary'],
    ['s', 'settings'],
  ] as [string, string][])(
    'Ctrl+%s navigates to %s',
    (key, expectedTab) => {
      const opts = makeOpts();
      const handler = createKeydownHandler(() => opts, makeStacks());
      handler(makeEvent(key, { ctrlKey: true }));
      expect(opts.setCurrentTab).toHaveBeenCalledWith(expectedTab);
    },
  );

  it.each(['t', 'b', 'd', 's'])('Ctrl+%s is blocked inside TEXTAREA', (key) => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(key, { ctrlKey: true, target: fakeEl('TEXTAREA') }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it.each(['t', 'b', 'd', 's'])('Ctrl+%s is blocked when event.repeat is true', (key) => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(key, { ctrlKey: true, repeat: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — Ctrl+C
// ---------------------------------------------------------------------------

describe('Ctrl+C', () => {
  it('navigates to category when no text is selected', () => {
    const opts = makeOpts();
    const noSelection = () => ({ toString: () => '' }) as unknown as Selection;
    const handler = createKeydownHandler(() => opts, makeStacks(), noSelection);
    handler(makeEvent('c', { ctrlKey: true }));
    expect(opts.setCurrentTab).toHaveBeenCalledWith('category');
  });

  it('does NOT navigate when text is selected (native copy preserved)', () => {
    const opts = makeOpts();
    const hasSelection = () => ({ toString: () => 'some text' }) as unknown as Selection;
    const handler = createKeydownHandler(() => opts, makeStacks(), hasSelection);
    handler(makeEvent('c', { ctrlKey: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it('does NOT navigate when inside a TEXTAREA even with no selection', () => {
    const opts = makeOpts();
    const noSelection = () => ({ toString: () => '' }) as unknown as Selection;
    const handler = createKeydownHandler(() => opts, makeStacks(), noSelection);
    handler(makeEvent('c', { ctrlKey: true, target: fakeEl('TEXTAREA') }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — Undo / Redo
// ---------------------------------------------------------------------------

describe('Ctrl+Z undo / Ctrl+Shift+Z redo', () => {
  it('Ctrl+Z undoes last navigation', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    // Navigate to books (pushes undo entry for 'todo')
    handler(makeEvent('b', { ctrlKey: true }));
    expect(opts.setCurrentTab).toHaveBeenCalledWith('books');

    // Update reflected tab
    opts.currentTab = 'books';

    // Undo — should restore 'todo'
    handler(makeEvent('z', { ctrlKey: true }));
    expect(opts.setCurrentTab).toHaveBeenLastCalledWith('todo');
  });

  it('Ctrl+Shift+Z redoes after undo', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    // Navigate to books
    handler(makeEvent('b', { ctrlKey: true }));
    opts.currentTab = 'books';

    // Undo back to todo
    handler(makeEvent('z', { ctrlKey: true }));
    opts.currentTab = 'todo';

    // Redo — back to books
    handler(makeEvent('z', { ctrlKey: true, shiftKey: true }));
    expect(opts.setCurrentTab).toHaveBeenLastCalledWith('books');
  });

  it('Ctrl+Z with empty undo stack does nothing', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    const e = makeEvent('z', { ctrlKey: true });
    handler(e);
    // No navigation, no crash
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
    // preventDefault not called (no entry to undo)
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('new navigation clears redo stack', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    // Navigate to books
    handler(makeEvent('b', { ctrlKey: true }));
    opts.currentTab = 'books';

    // Undo
    handler(makeEvent('z', { ctrlKey: true }));
    opts.currentTab = 'todo';
    expect(stacks.redo.length).toBe(1); // redo entry exists

    // New navigation — clears redo
    handler(makeEvent('s', { ctrlKey: true }));
    expect(stacks.redo.length).toBe(0);
  });

  it('Ctrl+Z is blocked inside contenteditable', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);
    // Seed the undo stack
    handler(makeEvent('b', { ctrlKey: true }));
    opts.currentTab = 'books';

    handler(makeEvent('z', { ctrlKey: true, target: fakeEl('DIV', 'true') }));
    // Last call was still 'books', not an undo
    expect(opts.setCurrentTab).toHaveBeenLastCalledWith('books');
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — event.repeat prevention
// ---------------------------------------------------------------------------

describe('event.repeat guard', () => {
  it('repeated keydown events do not fire navigation more than once', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('t', { ctrlKey: true, repeat: false }));
    handler(makeEvent('t', { ctrlKey: true, repeat: true }));
    handler(makeEvent('t', { ctrlKey: true, repeat: true }));
    expect(opts.setCurrentTab).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — legacy PC digit shortcuts
// ---------------------------------------------------------------------------

describe('legacy PC digit shortcuts', () => {
  it.each([
    ['1', 'todo'],
    ['2', 'plan'],
    ['3', 'weekly'],
    ['4', 'monthly'],
    ['5', 'add_task'],
    ['6', 'note'],
    ['d', 'diary'],
    ['7', 'category'],
    ['9', 'books'],
    ['8', 'analytics'],
    ['0', 'settings'],
  ] as [string, string][])(
    'key "%s" navigates to %s on PC',
    (key, expectedTab) => {
      const opts = makeOpts({ isPC: true });
      const handler = createKeydownHandler(() => opts, makeStacks());
      handler(makeEvent(key));
      expect(opts.setCurrentTab).toHaveBeenCalledWith(expectedTab);
    },
  );

  it('digit "1" does nothing on non-PC', () => {
    const opts = makeOpts({ isPC: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('1'));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it('digit "1" is blocked inside INPUT', () => {
    const opts = makeOpts({ isPC: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('1', { target: fakeEl('INPUT') }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// createKeydownHandler — Space → Pomodoro
// ---------------------------------------------------------------------------

describe('Space — Pomodoro', () => {
  it('pauses timer when running', () => {
    const opts = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(' '));
    expect(opts.pauseTimer).toHaveBeenCalled();
    expect(opts.resumeTimer).not.toHaveBeenCalled();
  });

  it('resumes timer when paused', () => {
    const opts = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(' '));
    expect(opts.resumeTimer).toHaveBeenCalled();
    expect(opts.pauseTimer).not.toHaveBeenCalled();
  });

  it('does nothing when no active timer', () => {
    const opts = makeOpts({ isPC: true, activeTimer: null });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(' '));
    expect(opts.pauseTimer).not.toHaveBeenCalled();
    expect(opts.resumeTimer).not.toHaveBeenCalled();
  });

  it('Space is blocked inside INPUT', () => {
    const opts = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(' ', { target: fakeEl('INPUT') }));
    expect(opts.pauseTimer).not.toHaveBeenCalled();
  });
});
