'use client';

import React from 'react';
import { Check, RotateCcw } from 'lucide-react';
import {
  STANDARD_WRITING_COLORS,
  STANDARD_HIGHLIGHT_COLORS,
  normalizeColorToHex,
  type WritingColorOption,
} from '@/lib/utils/colors';

interface WritingColorControlsProps {
  selectedColor?: string;
  onSelectColor: (hex: string | 'inherit') => void;
  selectedHighlight?: string;
  onSelectHighlight?: (hex: string | 'transparent') => void;
  showReset?: boolean;
  showHighlights?: boolean;
  compact?: boolean;
  preserveFocus?: boolean;
}

function ColorSwatchButton({
  option,
  isSelected,
  onSelect,
  size,
  rounded,
  preserveFocus,
  prefix,
}: {
  option: WritingColorOption;
  isSelected: boolean;
  onSelect: () => void;
  size: number;
  rounded: string | number;
  preserveFocus: boolean;
  prefix: string;
}) {
  return (
    <button
      type="button"
      onMouseDown={e => {
        if (preserveFocus) {
          e.preventDefault();
        }
      }}
      onClick={onSelect}
      aria-label={`${prefix}: ${option.label}`}
      aria-pressed={isSelected}
      title={option.label}
      className={`writing-color-swatch${isSelected ? ' is-selected' : ''}`}
      style={{
        width: size,
        height: size,
        minWidth: size,
        minHeight: size,
        borderRadius: rounded,
        backgroundColor: option.hex,
        border: `1.5px solid ${isSelected ? '#182019' : option.borderColor}`,
        color: option.checkColor,
        boxShadow: isSelected
          ? '0 0 0 2px var(--surface), 0 0 0 4px var(--sage-accent)'
          : 'inset 0 0 0 1px rgba(24, 32, 25, 0.08)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {isSelected && <Check size={Math.max(11, Math.round(size * 0.48))} strokeWidth={3} />}
    </button>
  );
}

/**
 * Always-visible, accessible standard color swatches (Red, Orange, Yellow, Green,
 * Blue, Purple, Black, White) and optional highlights for all writing interfaces.
 */
export function WritingColorControls({
  selectedColor = '',
  onSelectColor,
  selectedHighlight = '',
  onSelectHighlight,
  showReset = true,
  showHighlights = true,
  compact = false,
  preserveFocus = true,
}: WritingColorControlsProps) {
  const normalizedSelectedColor = normalizeColorToHex(selectedColor);
  const normalizedSelectedHighlight = normalizeColorToHex(selectedHighlight);
  const swatchSize = compact ? 24 : 26;

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: compact ? 6 : 8,
        padding: compact ? '4px 6px' : '6px 8px',
        borderRadius: 10,
        background: 'var(--surface)',
        border: '1px solid var(--surface-border-bright)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: compact ? 5 : 6, flexWrap: 'wrap' }}>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 700,
            color: 'var(--text-secondary)',
            letterSpacing: '0.03em',
            marginRight: 2,
          }}
        >
          Color:
        </span>

        {STANDARD_WRITING_COLORS.map(option => {
          const isSelected = normalizedSelectedColor !== '' && normalizedSelectedColor === normalizeColorToHex(option.hex);
          return (
            <ColorSwatchButton
              key={option.id}
              option={option}
              isSelected={isSelected}
              onSelect={() => onSelectColor(option.hex)}
              size={swatchSize}
              rounded="50%"
              preserveFocus={preserveFocus}
              prefix="Text color"
            />
          );
        })}

        {showReset && (
          <button
            type="button"
            onMouseDown={e => {
              if (preserveFocus) {
                e.preventDefault();
              }
            }}
            onClick={() => onSelectColor('inherit')}
            aria-label="Reset text color to default"
            aria-pressed={normalizedSelectedColor === '' || selectedColor === 'inherit'}
            title="Default text color"
            className="writing-color-swatch"
            style={{
              height: swatchSize,
              padding: '0 7px',
              borderRadius: 999,
              border: '1.5px solid var(--surface-border-bright)',
              background:
                normalizedSelectedColor === '' || selectedColor === 'inherit'
                  ? 'var(--sage-surface)'
                  : 'var(--surface-elevated)',
              color: 'var(--text-primary)',
              fontSize: 10.5,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <RotateCcw size={10} />
            <span>Auto</span>
          </button>
        )}
      </div>

      {showHighlights && onSelectHighlight && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: compact ? 5 : 6,
            flexWrap: 'wrap',
            paddingLeft: compact ? 0 : 6,
            borderLeft: compact ? 'none' : '1px solid var(--surface-border)',
          }}
        >
          <span
            style={{
              fontSize: 10.5,
              fontWeight: 700,
              color: 'var(--text-secondary)',
              letterSpacing: '0.03em',
              marginRight: 2,
            }}
          >
            Highlight:
          </span>

          {STANDARD_HIGHLIGHT_COLORS.map(option => {
            const isSelected =
              normalizedSelectedHighlight !== '' &&
              normalizedSelectedHighlight === normalizeColorToHex(option.hex);
            return (
              <ColorSwatchButton
                key={option.id}
                option={option}
                isSelected={isSelected}
                onSelect={() => onSelectHighlight(option.hex)}
                size={swatchSize - 2}
                rounded={6}
                preserveFocus={preserveFocus}
                prefix="Highlight"
              />
            );
          })}

          <button
            type="button"
            onMouseDown={e => {
              if (preserveFocus) {
                e.preventDefault();
              }
            }}
            onClick={() => onSelectHighlight('transparent')}
            aria-label="Clear highlight color"
            title="Clear highlight"
            className="writing-color-swatch"
            style={{
              width: swatchSize - 2,
              height: swatchSize - 2,
              minWidth: swatchSize - 2,
              minHeight: swatchSize - 2,
              borderRadius: 6,
              border: '1.5px dashed var(--surface-border-bright)',
              background: 'var(--surface-elevated)',
              color: 'var(--text-secondary)',
              fontSize: 10,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
