import type { Section } from '@/types';

/**
 * Pick the default category when creating a task without an explicit selection.
 * Prefers "Deep Work" (or another focus category) instead of falling back to "Entertainment".
 */
export function pickDefaultSection(sections: Section[]): Section | undefined {
  const active = sections
    .filter(s => !s.deleted)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  if (active.length === 0) return undefined;

  const deepWork = active.find(s => s.name.trim().toLowerCase() === 'deep work')
    || active.find(s => s.name.trim().toLowerCase().includes('deep work'));
  if (deepWork) return deepWork;

  const nonEntertainment = active.find(s => s.name.trim().toLowerCase() !== 'entertainment');
  return nonEntertainment || active[0];
}

export interface SectionLookupQuery {
  sectionId?: string | null;
  section?: string | null;
  category?: string | null;
  sectionName?: string | null;
}

/**
 * Resolve a section reliably by ID, exact case-insensitive name, or substring match.
 * Never falls back blindly when no candidates match.
 */
export function resolveSectionFromList(
  sections: Section[],
  query?: SectionLookupQuery | null
): Section | undefined {
  if (!query) return undefined;
  const active = sections.filter(s => !s.deleted);
  if (active.length === 0) return undefined;

  const candidates = [
    query.sectionId,
    query.section,
    query.category,
    query.sectionName,
  ]
    .map(v => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);

  for (const candidate of candidates) {
    const byId = active.find(s => s.id === candidate);
    if (byId) return byId;
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const byExactName = active.find(s => s.name.trim().toLowerCase() === lower);
    if (byExactName) return byExactName;
  }

  for (const candidate of candidates) {
    const normalized = candidate
      .toLowerCase()
      .replace(/\s+(?:category|section|tab)$/i, '')
      .trim();
    if (!normalized || normalized === 'default' || normalized === 'general') continue;

    const byNormalized = active.find(s => s.name.trim().toLowerCase() === normalized);
    if (byNormalized) return byNormalized;

    const bySubstring = active.find(s => {
      const nameLower = s.name.trim().toLowerCase();
      return nameLower.includes(normalized) || normalized.includes(nameLower);
    });
    if (bySubstring) return bySubstring;
  }

  return undefined;
}

/** Parse "HH:MM" into minutes since midnight. Returns null if invalid or empty. */
export function parseClockMinutes(time?: string | null): number | null {
  if (!time || typeof time !== 'string') return null;
  const trimmed = time.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Calculate time slot length in minutes from start/end times.
 * Supports overnight/cross-midnight ranges (e.g. 22:00 -> 01:20 = 200 minutes).
 */
export function calculateTimeSlotMinutes(
  startTime?: string | null,
  endTime?: string | null
): number {
  const start = parseClockMinutes(startTime);
  const end = parseClockMinutes(endTime);
  if (start === null || end === null) return 0;
  const diff = end - start;
  if (diff === 0) return 0;
  return diff > 0 ? diff : diff + 24 * 60;
}

export interface ResolveDurationInput {
  startTime?: string | null;
  endTime?: string | null;
  explicitMinutes?: string | number | null;
  existingMinutes?: number | null;
  fallbackMinutes?: number;
}

/**
 * Resolve final task duration without silently overwriting user-entered values (e.g. 200 -> 25).
 */
export function resolveTaskDurationMinutes({
  startTime,
  endTime,
  explicitMinutes,
  existingMinutes,
  fallbackMinutes = 25,
}: ResolveDurationInput): number {
  const explicitNum =
    typeof explicitMinutes === 'number'
      ? explicitMinutes
      : typeof explicitMinutes === 'string' && explicitMinutes.trim() !== ''
      ? Number(explicitMinutes.trim())
      : NaN;

  if (Number.isFinite(explicitNum) && explicitNum > 0) {
    return Math.round(explicitNum);
  }

  const slotMinutes = calculateTimeSlotMinutes(startTime, endTime);
  if (slotMinutes > 0) {
    return slotMinutes;
  }

  if (typeof existingMinutes === 'number' && Number.isFinite(existingMinutes) && existingMinutes > 0) {
    return Math.round(existingMinutes);
  }

  return fallbackMinutes;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

/**
 * Parse natural language durations such as "200 minutes", "3 hours 20 minutes",
 * "2.5 hours", "two hours", or "half hour".
 */
export function parseNaturalDurationMinutes(text: string): number | null {
  if (!text) return null;
  const lower = text.toLowerCase();

  if (/\bhalf\s+(?:an\s+)?hour\b/.test(lower)) {
    return 30;
  }

  let total = 0;
  let matched = false;

  const hourMatch = /\b(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:hours?|hrs?|h)\b/i.exec(lower);
  if (hourMatch) {
    const raw = hourMatch[1].toLowerCase();
    const hrs = WORD_NUMBERS[raw] ?? Number(raw);
    if (Number.isFinite(hrs) && hrs > 0) {
      total += Math.round(hrs * 60);
      matched = true;
    }
  }

  const minMatch = /\b(\d+)\s*(?:minutes?|mins?|m)\b/i.exec(lower);
  if (minMatch) {
    const mins = Number(minMatch[1]);
    if (Number.isFinite(mins) && mins > 0) {
      total += Math.round(mins);
      matched = true;
    }
  }

  return matched && total > 0 ? total : null;
}
