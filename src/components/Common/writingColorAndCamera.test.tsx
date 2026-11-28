import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  STANDARD_WRITING_COLORS,
  STANDARD_HIGHLIGHT_COLORS,
  STRATEGY_COLORS,
  normalizeColorToHex,
} from '@/lib/utils/colors';
import { WritingColorControls } from './WritingColorControls';
import { CameraCaptureModal } from './CameraCaptureModal';
import { SafeRichText } from './SafeRichText';
import { VisualRichEditor } from '@/components/Note/VisualRichEditor';

describe('Visible Writing Color Controls', () => {
  it('provides 8 recognizable standard colors clearly distinguishable from cream and sage UI', () => {
    const labels = STANDARD_WRITING_COLORS.map(c => c.label);
    expect(labels).toEqual([
      'Red',
      'Orange',
      'Yellow',
      'Green',
      'Blue',
      'Purple',
      'Black',
      'White',
    ]);

    for (const color of STANDARD_WRITING_COLORS) {
      expect(color.hex).toMatch(/^#[0-9A-F]{6}$/);
      expect(color.borderColor).toBeTruthy();
      expect(color.checkColor).toBeTruthy();
      expect(color.ring).toBeTruthy();
      expect(color.hex).not.toBe('#F8F6F0');
      expect(color.hex).not.toBe('#E4ECE2');
    }

    expect(STANDARD_HIGHLIGHT_COLORS.length).toBeGreaterThanOrEqual(6);
    expect(STRATEGY_COLORS.map(c => c.darkHex)).toEqual(
      STANDARD_WRITING_COLORS.map(c => c.hex)
    );
  });

  it('normalizes hex, rgb, rgba, and transparent values consistently', () => {
    expect(normalizeColorToHex('rgb(220, 38, 38)')).toBe('#DC2626');
    expect(normalizeColorToHex('#dc2626')).toBe('#DC2626');
    expect(normalizeColorToHex('#abc')).toBe('#AABBCC');
    expect(normalizeColorToHex('transparent')).toBe('');
    expect(normalizeColorToHex('rgba(0, 0, 0, 0)')).toBe('');
  });

  it('renders all standard swatches with borders and clear selected-state indicators', () => {
    const html = renderToStaticMarkup(
      <WritingColorControls
        selectedColor="#DC2626"
        onSelectColor={() => {}}
        selectedHighlight="#FEF08A"
        onSelectHighlight={() => {}}
      />
    );

    for (const color of STANDARD_WRITING_COLORS) {
      expect(html).toContain(`aria-label="Text color: ${color.label}"`);
      expect(html).toContain(`title="${color.label}"`);
    }
    expect(html).toContain('aria-label="Reset text color to default"');
    expect(html).toContain('aria-label="Clear highlight color"');
    expect(html).toContain('writing-color-swatch is-selected');
    expect(html).toContain('aria-pressed="true"');
  });

  it('renders always-visible WritingColorControls directly inside VisualRichEditor toolbar', () => {
    const html = renderToStaticMarkup(
      <VisualRichEditor
        id="diary-entry-text"
        value="Hello world"
        onChange={() => {}}
        disabled={false}
      />
    );

    expect(html).toContain('id="diary-entry-text"');
    expect(html).toContain('aria-label="Text color: Red"');
    expect(html).toContain('aria-label="Text color: Orange"');
    expect(html).toContain('aria-label="Text color: Yellow"');
    expect(html).toContain('aria-label="Text color: Green"');
    expect(html).toContain('aria-label="Text color: Black"');
    expect(html).toContain('aria-label="Text color: White"');
    expect(html).toContain('aria-label="Highlight: Yellow Highlight"');
  });

  it('keeps swatch hover and coarse-pointer circular rules in globals.css', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');
    expect(css).toContain('.writing-color-swatch:hover');
    expect(css).toContain('button.writing-color-swatch');
  });
});

describe('SafeRichText Formatting Support', () => {
  it('safely renders span color, font color, background-color, and mark elements without raw HTML injection', () => {
    const html = renderToStaticMarkup(
      <SafeRichText
        text={
          '<span style="color:#DC2626">Red Note</span> ' +
          '<font color="#16A34A">Green Font</font> ' +
          '<mark>Marked</mark> ' +
          '<span style="background-color:#FEF08A">Highlight</span>' +
          '<script>alert("xss")</script>'
        }
      />
    );

    expect(html).toMatch(/color:\s*#DC2626/i);
    expect(html).toContain('Red Note');
    expect(html).toMatch(/color:\s*#16A34A/i);
    expect(html).toContain('Green Font');
    expect(html).toContain('Marked');
    expect(html).toMatch(/background-color:\s*#FEF08A/i);
    expect(html).toContain('Highlight');
    expect(html).not.toContain('<script');
  });
});

describe('Webcam Capture Modal & Multi-Flow Integration', () => {
  it('renders nothing when closed and displays live preview controls when opened', () => {
    const closedHtml = renderToStaticMarkup(
      <CameraCaptureModal isOpen={false} onClose={() => {}} onCapture={() => {}} />
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      <CameraCaptureModal
        isOpen={true}
        onClose={() => {}}
        onCapture={() => {}}
        title="Take Diary Photo"
        confirmLabel="Add to Diary"
      />
    );

    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('Take Diary Photo');
    expect(openHtml).toContain('<video');
    expect(openHtml).toContain('Switch Camera');
    expect(openHtml).toContain('Take Photo');
  });

  it('exposes Use Camera alongside file upload in all photo request components', () => {
    const targets = [
      'src/components/Diary/DiaryScreen.tsx',
      'src/components/Modals/TaskFormModal.tsx',
      'src/components/Chat/AIChatPanel.tsx',
      'src/components/FreeLLM/TelegramQuickSend.tsx',
      'src/components/FreeLLM/FreeLLMAssistant.tsx',
    ];

    for (const relPath of targets) {
      const source = fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
      expect(source).toContain('CameraCaptureModal');
      expect(source).toContain('Use Camera');
      expect(source).toContain('type="file"');
    }
  });
});
