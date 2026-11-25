import { describe, it, expect } from 'vitest';
import {
  QUIZ_CATEGORIES,
  groupQuestionsByCategory,
  isChoiceQuestion,
  normalizeQuizCategory,
  normalizeQuizDifficulty,
  normalizeQuizFormat,
  normalizeQuizQuestion,
} from './questionStrategy';
import type { QuizQuestionItem } from './types';

describe('Self-Improvement Question Strategy & Categorization', () => {
  it('defines all 8 required cognitive categories in canonical order', () => {
    expect(QUIZ_CATEGORIES).toHaveLength(8);
    expect(QUIZ_CATEGORIES.map(c => c.id)).toEqual([
      'knowledge_recall',
      'conceptual_understanding',
      'root_cause_analysis',
      'personal_reflection',
      'practical_application',
      'situational_scenarios',
      'critical_thinking',
      'integration',
    ]);
  });

  it('normalizes natural-language category, format, and difficulty labels cleanly', () => {
    expect(normalizeQuizCategory('Root Cause & Analysis')).toBe('root_cause_analysis');
    expect(normalizeQuizCategory('Critical Thinking')).toBe('critical_thinking');
    expect(normalizeQuizCategory('Previous Integration')).toBe('integration');

    expect(normalizeQuizFormat('case-study', false)).toBe('case_study');
    expect(normalizeQuizFormat('decision making', false)).toBe('decision_making');
    expect(normalizeQuizFormat('reflection', false)).toBe('reflection');
    expect(normalizeQuizFormat('comparison', false)).toBe('comparison');

    expect(normalizeQuizDifficulty('Intermediate')).toBe('medium');
    expect(normalizeQuizDifficulty('Advanced')).toBe('hard');
    expect(normalizeQuizDifficulty('Beginner')).toBe('easy');
  });

  it('distinguishes choice-backed questions from written open-ended formats (even when answer key is hidden on GET)', () => {
    expect(isChoiceQuestion({ options: ['A', 'B', 'C', 'D'] })).toBe(true);
    expect(isChoiceQuestion({ options: ['A', 'B', 'C', 'D'], correctOptionIndex: 2 })).toBe(true);
    expect(isChoiceQuestion({ options: [] })).toBe(false);
    expect(isChoiceQuestion({ options: [], correctOptionIndex: -1 })).toBe(false);
  });

  it('groups mixed-format questions cleanly under ordered categories with sequential numbering', () => {
    const unsorted: QuizQuestionItem[] = [
      normalizeQuizQuestion({
        id: 'q_int',
        category: 'integration',
        format: 'comparison',
        question: 'Connect today with yesterday.',
        options: [],
        correctOptionIndex: -1,
        explanation: 'Connection explanation.',
        difficulty: 'hard',
        sourcePdfPages: [5],
      }, 0),
      normalizeQuizQuestion({
        id: 'q_rec',
        category: 'knowledge_recall',
        format: 'multiple_choice',
        question: 'Core idea recall.',
        options: ['A', 'B', 'C', 'D'],
        correctOptionIndex: 0,
        explanation: 'Recall explanation.',
        difficulty: 'easy',
        sourcePdfPages: [2],
      }, 1),
    ];

    const grouped = groupQuestionsByCategory(unsorted);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].meta.id).toBe('knowledge_recall');
    expect(grouped[0].items[0].displayNumber).toBe(1);
    expect(grouped[1].meta.id).toBe('integration');
    expect(grouped[1].items[0].displayNumber).toBe(2);
  });
});
