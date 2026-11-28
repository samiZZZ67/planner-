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

// 8 Verified High-Contrast Strategy Text Colors on Off-White (#F8F6F0 / #FDFBF7) & Sage (#E4ECE2)
export interface StrategyColor {
  id: string;
  label: string;
  darkHex: string;
  lightHex: string;
}

export const STRATEGY_COLORS: StrategyColor[] = [
  { id: 'ink', label: 'Forest Ink', darkHex: '#182019', lightHex: '#182019' },
  { id: 'sage-deep', label: 'Deep Sage', darkHex: '#2F472D', lightHex: '#2F472D' },
  { id: 'sage', label: 'Sage Accent', darkHex: '#3E593B', lightHex: '#3E593B' },
  { id: 'tomato', label: 'Tomato Red', darkHex: '#A82815', lightHex: '#A82815' },
  { id: 'slate', label: 'Botanical Slate', darkHex: '#3A463B', lightHex: '#3A463B' },
  { id: 'olive', label: 'Muted Sage', darkHex: '#525E53', lightHex: '#525E53' },
  { id: 'terracotta', label: 'Warm Clay', darkHex: '#9E2614', lightHex: '#9E2614' },
  { id: 'moss', label: 'Moss Stone', darkHex: '#4B5B4A', lightHex: '#4B5B4A' },
];

// Presets for section colors (Sage Green, Forest, and Tomato Red palette)
export const PRESET_SECTION_COLORS = [
  { name: 'Sage Accent', dark: '#3E593B', light: '#3E593B' },
  { name: 'Deep Sage', dark: '#2F472D', light: '#2F472D' },
  { name: 'Soft Sage', dark: '#4F6B4B', light: '#4F6B4B' },
  { name: 'Botanical Slate', dark: '#3A463B', light: '#3A463B' },
  { name: 'Forest Ink', dark: '#182019', light: '#182019' },
  { name: 'Muted Olive', dark: '#525E53', light: '#525E53' },
  { name: 'Tomato Red', dark: '#CC3820', light: '#CC3820' },
  { name: 'Deep Tomato', dark: '#A82815', light: '#A82815' },
];

export const SECTION_COLORS = PRESET_SECTION_COLORS.map(c => c.dark);
