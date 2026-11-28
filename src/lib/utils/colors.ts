/**
 * WCAG 2.1 Color Contrast Utilities
 */

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const cleanHex = hex.replace('#', '');
  if (cleanHex.length === 3) {
    return {
      r: parseInt(cleanHex[0] + cleanHex[0], 16),
      g: parseInt(cleanHex[1] + cleanHex[1], 16),
      b: parseInt(cleanHex[2] + cleanHex[2], 16),
    };
  }
  if (cleanHex.length === 6) {
    return {
      r: parseInt(cleanHex.substring(0, 2), 16),
      g: parseInt(cleanHex.substring(2, 4), 16),
      b: parseInt(cleanHex.substring(4, 6), 16),
    };
  }
  return null;
}

function getChannelLuminance(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function getRelativeLuminance(hexColor: string): number {
  const rgb = hexToRgb(hexColor);
  if (!rgb) return 0;
  const r = getChannelLuminance(rgb.r);
  const g = getChannelLuminance(rgb.g);
  const b = getChannelLuminance(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function getContrastRatio(colorA: string, colorB: string): number {
  const lumA = getRelativeLuminance(colorA);
  const lumB = getRelativeLuminance(colorB);
  const brightest = Math.max(lumA, lumB);
  const darkest = Math.min(lumA, lumB);
  return (brightest + 0.05) / (darkest + 0.05);
}

export function passesContrastRatio(foreground: string, background: string, minimum = 4.5): boolean {
  return getContrastRatio(foreground, background) >= minimum;
}

// 8 Standard Recognizable Writing Colors with Strong Contrast Swatch Borders
export interface StrategyColor {
  id: string;
  label: string;
  darkHex: string;
  lightHex: string;
}

export interface WritingColorOption {
  id: string;
  label: string;
  hex: string;
  checkColor: string;
  borderColor: string;
  ring: string;
}

export const STANDARD_WRITING_COLORS: WritingColorOption[] = [
  { id: 'red', label: 'Red', hex: '#DC2626', checkColor: '#FFFFFF', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(220, 38, 38, 0.32)' },
  { id: 'orange', label: 'Orange', hex: '#EA580C', checkColor: '#FFFFFF', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(234, 88, 12, 0.32)' },
  { id: 'yellow', label: 'Yellow', hex: '#EAB308', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.48)', ring: 'rgba(234, 179, 8, 0.35)' },
  { id: 'green', label: 'Green', hex: '#16A34A', checkColor: '#FFFFFF', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(22, 163, 74, 0.32)' },
  { id: 'blue', label: 'Blue', hex: '#2563EB', checkColor: '#FFFFFF', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(37, 99, 235, 0.32)' },
  { id: 'purple', label: 'Purple', hex: '#9333EA', checkColor: '#FFFFFF', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(147, 51, 234, 0.32)' },
  { id: 'black', label: 'Black', hex: '#000000', checkColor: '#FFFFFF', borderColor: 'rgba(24, 32, 25, 0.5)', ring: 'rgba(17, 24, 39, 0.28)' },
  { id: 'white', label: 'White', hex: '#FFFFFF', checkColor: '#182019', borderColor: '#4B5563', ring: 'rgba(75, 85, 99, 0.32)' },
];

export const STANDARD_HIGHLIGHT_COLORS: WritingColorOption[] = [
  { id: 'yellow', label: 'Yellow Highlight', hex: '#FEF08A', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.4)', ring: 'rgba(234, 179, 8, 0.35)' },
  { id: 'red', label: 'Red Highlight', hex: '#FECACA', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(220, 38, 38, 0.28)' },
  { id: 'orange', label: 'Orange Highlight', hex: '#FED7AA', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(234, 88, 12, 0.28)' },
  { id: 'green', label: 'Green Highlight', hex: '#BBF7D0', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(22, 163, 74, 0.28)' },
  { id: 'blue', label: 'Blue Highlight', hex: '#BFDBFE', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(37, 99, 235, 0.28)' },
  { id: 'purple', label: 'Purple Highlight', hex: '#E9D5FF', checkColor: '#182019', borderColor: 'rgba(24, 32, 25, 0.38)', ring: 'rgba(147, 51, 234, 0.28)' },
];

export function normalizeColorToHex(value: string | null | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'rgba(0, 0, 0, 0)') return '';
  if (trimmed.startsWith('#')) {
    const clean = trimmed.slice(1).toUpperCase();
    if (clean.length === 3) {
      return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`;
    }
    if (clean.length >= 6) {
      return `#${clean.slice(0, 6)}`;
    }
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(trimmed);
  if (rgbMatch) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0').toUpperCase();
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }
  return trimmed.toUpperCase();
}

export const STRATEGY_COLORS: StrategyColor[] = STANDARD_WRITING_COLORS.map(c => ({
  id: c.id,
  label: c.label,
  darkHex: c.hex,
  lightHex: c.hex,
}));

// Presets for section colors (Sage Green & Forest palette)
export const PRESET_SECTION_COLORS = [
  { name: 'Sage Accent', dark: '#3E593B', light: '#3E593B' },
  { name: 'Deep Sage', dark: '#2F472D', light: '#2F472D' },
  { name: 'Soft Sage', dark: '#4F6B4B', light: '#4F6B4B' },
  { name: 'Botanical Slate', dark: '#3A463B', light: '#3A463B' },
  { name: 'Forest Ink', dark: '#182019', light: '#182019' },
  { name: 'Muted Olive', dark: '#525E53', light: '#525E53' },
  { name: 'Moss Sage', dark: '#64815F', light: '#64815F' },
  { name: 'Forest Moss', dark: '#263B24', light: '#263B24' },
];

export const SECTION_COLORS = PRESET_SECTION_COLORS.map(c => c.dark);
