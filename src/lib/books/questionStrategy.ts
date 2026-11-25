import type {
  QuizQuestionCategory,
  QuizQuestionFormat,
  QuizQuestionItem,
} from './types';

export interface QuizCategoryMeta {
  id: QuizQuestionCategory;
  order: number;
  label: string;
  description: string;
}

export const QUIZ_CATEGORIES: readonly QuizCategoryMeta[] = [
  {
    id: 'knowledge_recall',
    order: 1,
    label: 'Knowledge & Recall',
    description: 'Remember key ideas and core principles from the reading.',
  },
  {
    id: 'conceptual_understanding',
    order: 2,
    label: 'Conceptual Understanding',
    description: 'Explain the concepts in your own words without vague summary.',
  },
  {
    id: 'root_cause_analysis',
    order: 3,
    label: 'Root Cause & Analysis',
    description: 'Identify the underlying causes driving behaviors and problems.',
  },
  {
    id: 'personal_reflection',
    order: 4,
    label: 'Personal Reflection',
    description: 'Recognize how these patterns appear in your own daily life.',
  },
  {
    id: 'practical_application',
    order: 5,
    label: 'Practical Application',
    description: 'Turn reading lessons into realistic, actionable behaviors.',
  },
  {
    id: 'situational_scenarios',
    order: 6,
    label: 'Situational Scenarios',
    description: 'Solve challenging, realistic situations using the author’s principles.',
  },
  {
    id: 'critical_thinking',
    order: 7,
    label: 'Critical Thinking',
    description: 'Evaluate arguments, assumptions, evidence, and limitations.',
  },
  {
    id: 'integration',
    order: 8,
    label: 'Integration',
    description: 'Connect today’s lessons with previous readings and broader patterns.',
  },
] as const;

export const QUIZ_FORMAT_LABELS: Record<QuizQuestionFormat, string> = {
  multiple_choice: 'Multiple Choice',
  open_ended: 'Open-Ended',
  scenario_based: 'Scenario-Based',
  comparison: 'Comparison',
  case_study: 'Case Study',
  decision_making: 'Decision-Making',
  reflection: 'Reflection',
};

export const QUIZ_DIFFICULTY_LABELS: Record<'easy' | 'medium' | 'hard', string> = {
  easy: 'Easy',
  medium: 'Intermediate',
  hard: 'Advanced',
};

const CATEGORY_SET = new Set<QuizQuestionCategory>(QUIZ_CATEGORIES.map(c => c.id));
const FORMAT_SET = new Set<QuizQuestionFormat>(Object.keys(QUIZ_FORMAT_LABELS) as QuizQuestionFormat[]);

export function normalizeQuizCategory(raw: unknown, fallbackIndex = 0): QuizQuestionCategory {
  const value = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/&/g, '')
    .replace(/[\s-]+/g, '_');

  if (CATEGORY_SET.has(value as QuizQuestionCategory)) {
    return value as QuizQuestionCategory;
  }
  if (/recall|knowledge|fact|memory/.test(value)) return 'knowledge_recall';
  if (/concept|explain|understand/.test(value)) return 'conceptual_understanding';
  if (/root|cause|analy/.test(value)) return 'root_cause_analysis';
  if (/personal|reflect|habit|life/.test(value)) return 'personal_reflection';
  if (/practical|action|apply|application/.test(value)) return 'practical_application';
  if (/scenario|situation|problem/.test(value)) return 'situational_scenarios';
  if (/critical|evaluat|limit|assum/.test(value)) return 'critical_thinking';
  if (/integrat|connect|previous|prior/.test(value)) return 'integration';

  return QUIZ_CATEGORIES[fallbackIndex % QUIZ_CATEGORIES.length].id;
}

export function normalizeQuizFormat(raw: unknown, hasFourOptions = false): QuizQuestionFormat {
  const value = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (FORMAT_SET.has(value as QuizQuestionFormat)) {
    return value as QuizQuestionFormat;
  }
  if (/multi|mcq|choice/.test(value)) return 'multiple_choice';
  if (/scenario/.test(value)) return 'scenario_based';
  if (/compar|contrast/.test(value)) return 'comparison';
  if (/case/.test(value)) return 'case_study';
  if (/decis|tradeoff|dilemma/.test(value)) return 'decision_making';
  if (/reflect/.test(value)) return 'reflection';
  if (/open|written|short|essay/.test(value)) return 'open_ended';

  return hasFourOptions ? 'multiple_choice' : 'open_ended';
}

export function normalizeQuizDifficulty(raw: unknown, fallbackIndex = 0): 'easy' | 'medium' | 'hard' {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'hard' || value === 'advanced' || value === 'challenging') return 'hard';
  if (value === 'medium' || value === 'intermediate' || value === 'moderate') return 'medium';
  if (value === 'easy' || value === 'beginner' || value === 'basic') return 'easy';
  return fallbackIndex % 3 === 0 ? 'easy' : fallbackIndex % 3 === 1 ? 'medium' : 'hard';
}

export function isChoiceQuestion(question: Pick<QuizQuestionItem, 'options'> & { correctOptionIndex?: number }): boolean {
  return (
    Array.isArray(question.options)
    && question.options.length >= 2
    && (question.correctOptionIndex === undefined
      || (question.correctOptionIndex >= 0 && question.correctOptionIndex < question.options.length))
  );
}

export function getQuizCategoryMeta(category?: QuizQuestionCategory): QuizCategoryMeta {
  return QUIZ_CATEGORIES.find(c => c.id === category) || QUIZ_CATEGORIES[0];
}

export function normalizeQuizQuestion(item: QuizQuestionItem, index: number): QuizQuestionItem {
  const options = Array.isArray(item.options) ? item.options.map(o => String(o).trim()).filter(Boolean) : [];
  const hasChoices = options.length >= 2 && item.correctOptionIndex >= 0 && item.correctOptionIndex < options.length;
  const category = normalizeQuizCategory(item.category, index);
  const format = normalizeQuizFormat(item.format, hasChoices);

  return {
    ...item,
    id: item.id || `q_${index}`,
    category,
    format: hasChoices && !item.format ? 'multiple_choice' : format,
    options: hasChoices ? options : [],
    correctOptionIndex: hasChoices ? item.correctOptionIndex : -1,
    difficulty: normalizeQuizDifficulty(item.difficulty, index),
    sourcePdfPages: Array.isArray(item.sourcePdfPages) && item.sourcePdfPages.length ? item.sourcePdfPages : [1],
    authorPrinciple: item.authorPrinciple?.trim() || undefined,
    interpretation: item.interpretation?.trim() || undefined,
    sampleAnswer: item.sampleAnswer?.trim() || (hasChoices ? options[item.correctOptionIndex] : undefined),
  };
}

export function groupQuestionsByCategory<T extends QuizQuestionItem>(
  questions: T[],
): Array<{ meta: QuizCategoryMeta; items: Array<{ question: T; displayNumber: number }> }> {
  const normalized = questions.map((q, idx) => ({
    raw: q,
    category: normalizeQuizCategory(q.category, idx),
  }));

  const groups: Array<{ meta: QuizCategoryMeta; items: Array<{ question: T; displayNumber: number }> }> = [];
  let runningNumber = 1;

  for (const catMeta of QUIZ_CATEGORIES) {
    const matching = normalized.filter(entry => entry.category === catMeta.id);
    if (!matching.length) continue;

    groups.push({
      meta: catMeta,
      items: matching.map(entry => ({
        question: entry.raw,
        displayNumber: runningNumber++,
      })),
    });
  }

  return groups;
}
