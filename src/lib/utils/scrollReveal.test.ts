import { describe, expect, it } from 'vitest';
import {
  classifyRevealPosition,
  computeRevealStaggerDelayMs,
  isScrollRevealCandidate,
} from './scrollReveal';

function makeFakeElement(opts: {
  tagName?: string;
  classList?: string[];
  attrs?: Record<string, string>;
  ancestors?: string[];
  hasRevealChild?: boolean;
}) {
  const attrs = opts.attrs || {};
  const classSet = new Set(opts.classList || []);
  const ancestors = opts.ancestors || ['#main-content', '#screen-content'];

  const el = {
    nodeType: 1,
    tagName: (opts.tagName || 'DIV').toUpperCase(),
    style: {},
    classList: {
      contains: (c: string) => classSet.has(c),
    },
    getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
    hasAttribute: (k: string) => k in attrs,
    closest: (selector: string) => {
      const parts = selector.split(',').map(s => s.trim());
      for (const anc of ancestors) {
        if (parts.some(p => p === anc || (p.startsWith('.') && anc === p) || (p.startsWith('[') && anc.includes(p.replace(/[\[\]]/g, ''))))) {
          return { fake: anc };
        }
      }
      return null;
    },
    querySelector: () => (opts.hasRevealChild ? { fake: 'child' } : null),
  };
  return el as unknown as HTMLElement;
}

describe('Global Scroll-Triggered Entrance Reveal Utilities', () => {
  it('selects book cards, chapters, full-book pages, preview images, and cards while excluding nav chrome and small icons', () => {
    const bookCard = makeFakeElement({
      tagName: 'ARTICLE',
      attrs: { 'data-scroll-reveal': 'true' },
      hasRevealChild: true,
    });
    expect(isScrollRevealCandidate(bookCard)).toBe(true);

    const bookImage = makeFakeElement({
      tagName: 'IMG',
      attrs: { 'data-scroll-reveal': 'true' },
    });
    expect(isScrollRevealCandidate(bookImage)).toBe(true);

    const smallAvatarImg = makeFakeElement({
      tagName: 'IMG',
      attrs: { width: '26', height: '26' },
    });
    expect(isScrollRevealCandidate(smallAvatarImg)).toBe(false);

    const wrapperSection = makeFakeElement({
      tagName: 'SECTION',
      hasRevealChild: true,
    });
    expect(isScrollRevealCandidate(wrapperSection)).toBe(false);

    const navItem = makeFakeElement({
      tagName: 'SECTION',
      classList: ['v-card'],
      ancestors: ['#main-content', '.workspace-sidebar'],
    });
    expect(isScrollRevealCandidate(navItem)).toBe(false);
  });

  it('caps stagger delays cleanly for long books so chapters and pages appear promptly without backlog', () => {
    expect(computeRevealStaggerDelayMs(0)).toBe(0);
    expect(computeRevealStaggerDelayMs(1)).toBe(45);
    expect(computeRevealStaggerDelayMs(4)).toBe(180);
    expect(computeRevealStaggerDelayMs(150)).toBe(225);
  });

  it('classifies in-viewport, scrolled-past, and below-fold elements accurately across long scroll views', () => {
    expect(
      classifyRevealPosition({ top: 120, bottom: 320, width: 600, height: 200 }, 900)
    ).toBe('reveal-now');

    // Long tall PDF page entering with top just inside bottom viewport
    expect(
      classifyRevealPosition({ top: 860, bottom: 2500, width: 600, height: 1640 }, 900)
    ).toBe('reveal-now');

    expect(
      classifyRevealPosition({ top: -600, bottom: -20, width: 600, height: 580 }, 900)
    ).toBe('reveal-already-passed');

    expect(
      classifyRevealPosition({ top: 1100, bottom: 1300, width: 600, height: 200 }, 900)
    ).toBe('wait');
  });
});
