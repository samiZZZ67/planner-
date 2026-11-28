/**
 * Tests for useKeyboardShortcuts helpers and createKeydownHandler.
 *
 * Tests the Chrome-conflict-free global shortcut set plus legacy PC shortcuts
 * and guards in a pure Node environment without jsdom or @testing-library/react.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  isEditableTarget,
  hasTextSelection,
  getNormalizedLetter,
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
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    altGraph?: boolean;
    code?: string;
    repeat?: boolean;
    target?: object;
  } = {},
): KeyboardEvent {
  return {
    key,
    code:     opts.code     ?? (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : ''),
    ctrlKey:  opts.ctrlKey  ?? false,
    metaKey:  opts.metaKey  ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey:   opts.altKey   ?? false,
    repeat:   opts.repeat   ?? false,
    target:   opts.target   ?? null,
    preventDefault: vi.fn(),
    getModifierState: (mod: string) => mod === 'AltGraph' && Boolean(opts.altGraph),
  } as unknown as KeyboardEvent;
}

/** Fake element that looks like a given tag. */
function fakeEl(tag: string, contentEditable = 'false'): Element {
  return { tagName: tag, isContentEditable: contentEditable === 'true' } as unknown as Element;
}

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
// isEditableTarget / hasTextSelection / getNormalizedLetter
// ---------------------------------------------------------------------------

describe('isEditableTarget', () => {
  it('returns false for null', () => {
    expect(isEditableTarget(null)).toBe(false);
  });

  it('returns true for INPUT, TEXTAREA, SELECT, contenteditable', () => {
    expect(isEditableTarget(fakeEl('INPUT'))).toBe(true);
    expect(isEditableTarget(fakeEl('TEXTAREA'))).toBe(true);
    expect(isEditableTarget(fakeEl('SELECT'))).toBe(true);
    expect(isEditableTarget(fakeEl('DIV', 'true'))).toBe(true);
  });

  it('returns false for DIV and SPAN', () => {
    expect(isEditableTarget(fakeEl('DIV'))).toBe(false);
    expect(isEditableTarget(fakeEl('SPAN'))).toBe(false);
  });
});

describe('hasTextSelection', () => {
  it('distinguishes empty/whitespace vs real text', () => {
    expect(hasTextSelection(() => ({ toString: () => '' }) as unknown as Selection)).toBe(false);
    expect(hasTextSelection(() => ({ toString: () => '   ' }) as unknown as Selection)).toBe(false);
    expect(hasTextSelection(() => ({ toString: () => 'hello' }) as unknown as Selection)).toBe(true);
    expect(hasTextSelection(() => null)).toBe(false);
  });
});

describe('getNormalizedLetter', () => {
  it('uses lowercase e.key for ASCII letters', () => {
    expect(getNormalizedLetter(makeEvent('T', { altKey: true }))).toBe('t');
  });

  it('falls back to e.code when macOS Option+letter remaps e.key to a symbol', () => {
    expect(getNormalizedLetter(makeEvent('†', { altKey: true, code: 'KeyT' }))).toBe('t');
    expect(getNormalizedLetter(makeEvent('∫', { altKey: true, code: 'KeyB' }))).toBe('b');
    expect(getNormalizedLetter(makeEvent('µ', { altKey: true, code: 'KeyM' }))).toBe('m');
  });
});

// ---------------------------------------------------------------------------
// Global guards
// ---------------------------------------------------------------------------

describe('createKeydownHandler — global guards', () => {
  it('ignores all shortcuts when isAuthenticated is false or null', () => {
    for (const auth of [false, null]) {
      const opts = makeOpts({ isAuthenticated: auth });
      const handler = createKeydownHandler(() => opts, makeStacks());
      handler(makeEvent('t', { altKey: true }));
      handler(makeEvent('a'));
      expect(opts.setCurrentTab).not.toHaveBeenCalled();
      expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
    }
  });

  it('ignores all shortcuts when login modal is open', () => {
    const opts = makeOpts({ isLoginOpen: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('t', { altKey: true }));
    handler(makeEvent('a'));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
    expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
  });

  it('ignores AltGr combinations so international typing is unaffected', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('c', { altKey: true, altGraph: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it('ignores Ctrl+Alt combinations', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('t', { ctrlKey: true, altKey: true }));
    handler(makeEvent('a', { ctrlKey: true, altKey: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
    expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Old Chrome-conflicting Ctrl shortcuts must NOT be hijacked
// ---------------------------------------------------------------------------

describe('Chrome shortcut isolation', () => {
  it.each(['a', 'e', 'i', 't', 'b', 'd', 's', 'c'])(
    'Ctrl+%s is left untouched for Chrome/OS native behavior',
    (key) => {
      const opts = makeOpts();
      const handler = createKeydownHandler(() => opts, makeStacks());
      const e = makeEvent(key, { ctrlKey: true });
      handler(e);
      expect(opts.setCurrentTab).not.toHaveBeenCalled();
      expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
      expect(opts.setIsChatMaximized).not.toHaveBeenCalled();
      expect(e.preventDefault).not.toHaveBeenCalled();
    },
  );

  it.each(['a', 'e', 'd'])(
    'Alt+%s and Ctrl+Shift+%s are NOT bound (avoid reserved/unbound combos)',
    (key) => {
      const opts = makeOpts();
      const handler = createKeydownHandler(() => opts, makeStacks());
      const altEv = makeEvent(key, { altKey: true });
      const ctrlShiftEv = makeEvent(key, { ctrlKey: true, shiftKey: true });
      handler(altEv);
      handler(ctrlShiftEv);
      expect(opts.setCurrentTab).not.toHaveBeenCalled();
      expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
      expect(opts.setIsChatMaximized).not.toHaveBeenCalled();
      expect(altEv.preventDefault).not.toHaveBeenCalled();
      expect(ctrlShiftEv.preventDefault).not.toHaveBeenCalled();
    },
  );
});

// ---------------------------------------------------------------------------
// A — Toggle AI Chat (open ↔ close)
// ---------------------------------------------------------------------------

describe('A — Toggle AI Chat (open ↔ close)', () => {
  it('opens the AI chat when closed', () => {
    const opts = makeOpts({ isAIChatOpen: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    const e = makeEvent('a');
    handler(e);
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(true);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it('closes/collapses the AI chat when already open', () => {
    const opts = makeOpts({ isAIChatOpen: true, isChatMaximized: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    const e = makeEvent('a');
    handler(e);
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(false);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it('also clears maximized state when closing a maximized AI chat', () => {
    const opts = makeOpts({ isAIChatOpen: true, isChatMaximized: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    const e = makeEvent('A', { shiftKey: true });
    handler(e);
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(false);
    expect(opts.setIsChatMaximized).toHaveBeenCalledWith(false);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it('is blocked inside INPUT, TEXTAREA, contenteditable, on repeat, and on non-PC', () => {
    const nonPc = makeOpts({ isPC: false });
    createKeydownHandler(() => nonPc, makeStacks())(makeEvent('a'));
    expect(nonPc.setIsAIChatOpen).not.toHaveBeenCalled();

    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('a', { target: fakeEl('INPUT') }));
    handler(makeEvent('a', { target: fakeEl('TEXTAREA') }));
    handler(makeEvent('a', { target: fakeEl('DIV', 'true') }));
    handler(makeEvent('a', { repeat: true }));
    expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Alt+M — Toggle AI Chat expansion
// ---------------------------------------------------------------------------

describe('Alt+M — Toggle AI Chat expansion', () => {
  it('opens chat when closed', () => {
    const opts = makeOpts({ isAIChatOpen: false });
    const onAlt = vi.fn();
    const handler = createKeydownHandler(() => opts, makeStacks(), onAlt);
    handler(makeEvent('m', { altKey: true }));
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(true);
    expect(onAlt).toHaveBeenCalledTimes(1);
  });

  it('maximises when chat is open but not maximised', () => {
    const opts = makeOpts({ isAIChatOpen: true, isChatMaximized: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('m', { altKey: true }));
    expect(opts.setIsChatMaximized).toHaveBeenCalledWith(true);
  });

  it('restores when chat is open and maximised', () => {
    const opts = makeOpts({ isAIChatOpen: true, isChatMaximized: true });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('m', { altKey: true }));
    expect(opts.setIsChatMaximized).toHaveBeenCalledWith(false);
  });

  it('supports macOS Option+M symbol mapping via e.code', () => {
    const opts = makeOpts({ isAIChatOpen: false });
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('µ', { altKey: true, code: 'KeyM' }));
    expect(opts.setIsAIChatOpen).toHaveBeenCalledWith(true);
  });

  it('is blocked inside editable elements and on repeat', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('m', { altKey: true, target: fakeEl('TEXTAREA') }));
    handler(makeEvent('m', { altKey: true, repeat: true }));
    expect(opts.setIsAIChatOpen).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Alt+<key> — Tab navigation (Alt+T / Alt+B / Alt+J / Alt+S / Alt+C)
// ---------------------------------------------------------------------------

describe('Alt tab shortcuts', () => {
  it.each([
    ['t', 'todo'],
    ['b', 'books'],
    ['j', 'diary'],
    ['s', 'settings'],
    ['c', 'category'],
  ] as [string, string][])(
    'Alt+%s navigates to %s and fires onAltShortcutHandled',
    (key, expectedTab) => {
      const opts = makeOpts();
      const onAlt = vi.fn();
      const handler = createKeydownHandler(() => opts, makeStacks(), onAlt);
      const e = makeEvent(key, { altKey: true });
      handler(e);
      expect(opts.setCurrentTab).toHaveBeenCalledWith(expectedTab);
      expect(e.preventDefault).toHaveBeenCalled();
      expect(onAlt).toHaveBeenCalledTimes(1);
    },
  );

  it('supports macOS Option+letter symbols via e.code', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent('ç', { altKey: true, code: 'KeyC' }));
    expect(opts.setCurrentTab).toHaveBeenCalledWith('category');
  });

  it.each(['t', 'b', 'j', 's', 'c'])('Alt+%s is blocked inside TEXTAREA', (key) => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(key, { altKey: true, target: fakeEl('TEXTAREA') }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });

  it.each(['t', 'b', 'j', 's', 'c'])('Alt+%s is blocked when event.repeat is true', (key) => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    handler(makeEvent(key, { altKey: true, repeat: true }));
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Undo / Redo (Ctrl+Z / Ctrl+Shift+Z)
// ---------------------------------------------------------------------------

describe('Ctrl+Z undo / Ctrl+Shift+Z redo', () => {
  it('Ctrl+Z undoes last navigation', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    handler(makeEvent('b', { altKey: true }));
    expect(opts.setCurrentTab).toHaveBeenCalledWith('books');
    opts.currentTab = 'books';

    handler(makeEvent('z', { ctrlKey: true }));
    expect(opts.setCurrentTab).toHaveBeenLastCalledWith('todo');
  });

  it('Ctrl+Shift+Z redoes after undo', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    handler(makeEvent('b', { altKey: true }));
    opts.currentTab = 'books';

    handler(makeEvent('z', { ctrlKey: true }));
    opts.currentTab = 'todo';

    handler(makeEvent('z', { ctrlKey: true, shiftKey: true }));
    expect(opts.setCurrentTab).toHaveBeenLastCalledWith('books');
  });

  it('does not push redundant undo entries when pressing shortcut for current tab', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    handler(makeEvent('t', { altKey: true }));
    expect(stacks.undo.length).toBe(0);
  });

  it('Ctrl+Z with empty undo stack does nothing', () => {
    const opts = makeOpts();
    const handler = createKeydownHandler(() => opts, makeStacks());
    const e = makeEvent('z', { ctrlKey: true });
    handler(e);
    expect(opts.setCurrentTab).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it('new navigation clears redo stack', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    handler(makeEvent('b', { altKey: true }));
    opts.currentTab = 'books';

    handler(makeEvent('z', { ctrlKey: true }));
    opts.currentTab = 'todo';
    expect(stacks.redo.length).toBe(1);

    handler(makeEvent('s', { altKey: true }));
    expect(stacks.redo.length).toBe(0);
  });

  it('Ctrl+Z is blocked inside contenteditable', () => {
    const opts = makeOpts({ currentTab: 'todo' });
    const stacks = makeStacks();
    const handler = createKeydownHandler(() => opts, stacks);

    handler(makeEvent('b', { altKey: true }));
    opts.currentTab = 'books';

    handler(makeEvent('z', { ctrlKey: true, target: fakeEl('DIV', 'true') }));
    expect(opts.setCurrentTab).toHaveBeenLastCalledWith('books');
  });
});

// ---------------------------------------------------------------------------
// Legacy PC digit shortcuts + Space Pomodoro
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

  it('digit "1" does nothing on non-PC or inside INPUT', () => {
    const nonPc = makeOpts({ isPC: false });
    createKeydownHandler(() => nonPc, makeStacks())(makeEvent('1'));
    expect(nonPc.setCurrentTab).not.toHaveBeenCalled();

    const pc = makeOpts({ isPC: true });
    createKeydownHandler(() => pc, makeStacks())(makeEvent('1', { target: fakeEl('INPUT') }));
    expect(pc.setCurrentTab).not.toHaveBeenCalled();
  });
});

describe('Space — Pomodoro', () => {
  it('pauses running timer, resumes paused timer, ignores no timer, blocks INPUT & repeat', () => {
    const running = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: true });
    createKeydownHandler(() => running, makeStacks())(makeEvent(' '));
    expect(running.pauseTimer).toHaveBeenCalledTimes(1);

    const paused = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: false });
    createKeydownHandler(() => paused, makeStacks())(makeEvent(' '));
    expect(paused.resumeTimer).toHaveBeenCalledTimes(1);

    const none = makeOpts({ isPC: true, activeTimer: null });
    createKeydownHandler(() => none, makeStacks())(makeEvent(' '));
    expect(none.pauseTimer).not.toHaveBeenCalled();
    expect(none.resumeTimer).not.toHaveBeenCalled();

    const repeatEv = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: true });
    createKeydownHandler(() => repeatEv, makeStacks())(makeEvent(' ', { repeat: true }));
    expect(repeatEv.pauseTimer).not.toHaveBeenCalled();

    const inInput = makeOpts({ isPC: true, activeTimer: { id: '1' }, isTimerRunning: true });
    createKeydownHandler(() => inInput, makeStacks())(makeEvent(' ', { target: fakeEl('INPUT') }));
    expect(inInput.pauseTimer).not.toHaveBeenCalled();
  });
});
