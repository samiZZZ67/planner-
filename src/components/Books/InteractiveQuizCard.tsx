'use client';

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  ArrowRight,
  ArrowLeft,
  RotateCcw,
  Award,
  Sparkles,
  BookOpen,
  KeyRound,
  Brain,
} from 'lucide-react';
import type { QuizQuestionItem } from '@/lib/books/types';
import {
  QUIZ_DIFFICULTY_LABELS,
  QUIZ_FORMAT_LABELS,
  getQuizCategoryMeta,
  groupQuestionsByCategory,
  isChoiceQuestion,
  normalizeQuizCategory,
  normalizeQuizDifficulty,
  normalizeQuizFormat,
} from '@/lib/books/questionStrategy';

interface InteractiveQuizCardProps {
  questions: QuizQuestionItem[];
  bookTitle: string;
  assignmentTitle: string;
  onFinish?: (score: number, total: number, answers: Record<string, number>) => void;
  onRegenerateQuiz?: () => Promise<void>;
  isRegenerating?: boolean;
}

export function InteractiveQuizCard({
  questions,
  bookTitle,
  assignmentTitle,
  onFinish,
  onRegenerateQuiz,
  isRegenerating = false,
}: InteractiveQuizCardProps) {
  const orderedGroups = useMemo(() => groupQuestionsByCategory(questions), [questions]);
  const orderedQuestions = useMemo(
    () => orderedGroups.flatMap(g => g.items.map(i => i.question)),
    [orderedGroups],
  );

  const [currentIndex, setCurrentIndex] = useState(0);
  const [responses, setResponses] = useState<Record<string, number | string>>({});
  // Separate answer key & explanations remain strictly hidden until finished
  const [isCompleted, setIsCompleted] = useState(false);

  const currentQuestion = orderedQuestions[currentIndex];
  const totalQuestions = orderedQuestions.length;

  if (!questions || totalQuestions === 0 || !currentQuestion) {
    return (
      <div
        className="v-card"
        style={{
          padding: 24,
          borderRadius: 16,
          border: '1px solid var(--v-glass-border)',
          background: 'var(--v-glass-bg-subtle)',
          textAlign: 'center',
          color: 'var(--text-secondary)',
        }}
      >
        <Brain size={36} style={{ margin: '0 auto 12px auto', opacity: 0.5, color: 'var(--text-secondary)' }} />
        <h4 style={{ margin: '0 0 8px 0', color: 'var(--text-primary)' }}>No Quiz Questions Available</h4>
        <p style={{ margin: '0 0 16px 0', fontSize: 13 }}>
          Quiz questions for this reading section have not been generated yet or pages were empty.
        </p>
        {onRegenerateQuiz && (
          <button
            type="button"
            className="v-pill-btn v-pill-btn-accent"
            onClick={onRegenerateQuiz}
            disabled={isRegenerating}
            style={{ padding: '8px 18px', fontSize: 12, fontWeight: 600 }}
          >
            {isRegenerating ? 'Generating Question Set…' : 'Generate Multi-Format Questions'}
          </button>
        )}
      </div>
    );
  }

  const isQuestionAnswered = (q: QuizQuestionItem) => {
    const val = responses[q.id];
    if (isChoiceQuestion(q)) return typeof val === 'number';
    return typeof val === 'string' && val.trim().length > 0;
  };

  const answeredCount = orderedQuestions.filter(isQuestionAnswered).length;
  const objectiveQuestions = orderedQuestions.filter(isChoiceQuestion);
  const correctObjectiveCount = objectiveQuestions.filter(
    q => responses[q.id] === q.correctOptionIndex,
  ).length;
  const writtenCompletedCount = orderedQuestions.filter(
    q => !isChoiceQuestion(q) && isQuestionAnswered(q),
  ).length;
  const scorePercent = objectiveQuestions.length > 0
    ? Math.round((correctObjectiveCount / objectiveQuestions.length) * 100)
    : Math.round((answeredCount / totalQuestions) * 100);

  const handleFinishQuiz = () => {
    setIsCompleted(true);
    const simpleAnswers: Record<string, number> = {};
    objectiveQuestions.forEach(q => {
      const val = responses[q.id];
      if (typeof val === 'number') simpleAnswers[q.id] = val;
    });
    onFinish?.(
      objectiveQuestions.length > 0 ? correctObjectiveCount : writtenCompletedCount,
      objectiveQuestions.length > 0 ? objectiveQuestions.length : totalQuestions,
      simpleAnswers,
    );
  };

  const handleNext = () => {
    if (currentIndex < totalQuestions - 1) {
      setCurrentIndex(prev => prev + 1);
    } else {
      handleFinishQuiz();
    }
  };

  const handlePrevious = () => {
    if (currentIndex > 0) {
      setCurrentIndex(prev => prev - 1);
    }
  };

  const handleRetry = () => {
    setResponses({});
    setCurrentIndex(0);
    setIsCompleted(false);
  };

  // --- Separate Answer Key & Results Screen (Visible ONLY after completion) ---
  if (isCompleted) {
    return (
      <div
        className="v-card"
        style={{
          padding: 24,
          borderRadius: 16,
          border: '1px solid var(--v-glass-border)',
          background: 'var(--v-glass-bg-subtle)',
          display: 'grid',
          gap: 18,
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: '50%',
              margin: '0 auto 10px auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--accent-glow)',
              border: '1px solid var(--surface-border-bright)',
              color: 'var(--text-primary)',
            }}
          >
            <Award size={28} />
          </div>
          <h3 style={{ margin: '0 0 6px 0', color: 'var(--text-primary)' }}>
            Question Set Completed — Answer Key Unlocked
          </h3>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>
            {bookTitle} · {assignmentTitle}
          </p>
        </div>

        <div
          style={{
            padding: 16,
            borderRadius: 12,
            background: 'var(--surface-elevated)',
            border: '1px solid var(--surface-border-bright)',
            display: 'flex',
            justifyContent: 'space-around',
            alignItems: 'center',
            textAlign: 'center',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          {objectiveQuestions.length > 0 && (
            <div>
              <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' }}>
                {correctObjectiveCount} / {objectiveQuestions.length}
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Choice Accuracy</div>
            </div>
          )}
          <div>
            <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' }}>
              {answeredCount} / {totalQuestions}
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Responses Completed</div>
          </div>
          <div>
            <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-primary)' }}>
              {scorePercent}%
            </div>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Mastery Score</div>
          </div>
        </div>

        {/* Separate Answer Key Organized by Category */}
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-primary)', fontWeight: 700, fontSize: 14 }}>
            <KeyRound size={16} />
            <span>Separate Answer Key &amp; Explanations</span>
          </div>

          {orderedGroups.map(({ meta, items }) => (
            <div key={meta.id} style={{ display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {meta.order}. {meta.label}
              </div>

              {items.map(({ question: q, displayNumber }) => {
                const userVal = responses[q.id];
                const choiceBacked = isChoiceQuestion(q);
                const diffKey = normalizeQuizDifficulty(q.difficulty, displayNumber - 1);
                const formatKey = normalizeQuizFormat(q.format, choiceBacked);
                const isRight = choiceBacked ? userVal === q.correctOptionIndex : Boolean(String(userVal || '').trim());

                return (
                  <div
                    key={q.id}
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: 'var(--surface)',
                      border: '1px solid var(--surface-border)',
                      display: 'grid',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
                          Q{displayNumber}
                        </span>
                        <span style={{ fontSize: 10.5, padding: '2px 7px', borderRadius: 5, background: 'var(--surface-elevated)', border: '1px solid var(--surface-border)', color: 'var(--text-secondary)' }}>
                          {QUIZ_DIFFICULTY_LABELS[diffKey]} · {QUIZ_FORMAT_LABELS[formatKey]}
                        </span>
                      </div>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {choiceBacked && (isRight ? <CheckCircle2 size={14} /> : <XCircle size={14} />)}
                        PDF p. {q.sourcePdfPages.join(', ')}
                      </span>
                    </div>

                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>
                      {q.question}
                    </div>

                    {choiceBacked ? (
                      <div style={{ fontSize: 12.5, padding: '8px 10px', borderRadius: 8, background: 'var(--accent-glow)', border: '1px solid var(--surface-border-bright)', color: 'var(--text-primary)' }}>
                        <strong>Correct Answer: </strong>
                        {String.fromCharCode(65 + q.correctOptionIndex)}: {q.options[q.correctOptionIndex]}
                        {typeof userVal === 'number' && userVal !== q.correctOptionIndex && (
                          <div style={{ marginTop: 4, color: 'var(--text-muted)', fontSize: 11.5 }}>
                            Your selection: {String.fromCharCode(65 + userVal)}: {q.options[userVal]}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {typeof userVal === 'string' && userVal.trim() && (
                          <div style={{ fontSize: 12, padding: '8px 10px', borderRadius: 8, background: 'var(--surface-elevated)', border: '1px solid var(--surface-border)', color: 'var(--text-secondary)' }}>
                            <strong style={{ color: 'var(--text-primary)' }}>Your Response: </strong>
                            {userVal}
                          </div>
                        )}
                        {q.sampleAnswer && (
                          <div style={{ fontSize: 12.5, padding: '8px 10px', borderRadius: 8, background: 'var(--accent-glow)', border: '1px solid var(--surface-border-bright)', color: 'var(--text-primary)' }}>
                            <strong>Model Answer: </strong>
                            {q.sampleAnswer}
                          </div>
                        )}
                      </>
                    )}

                    {q.authorPrinciple && (
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        <strong style={{ color: 'var(--text-primary)' }}>Author&apos;s Principle: </strong>
                        {q.authorPrinciple}
                      </div>
                    )}

                    {q.interpretation && (
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        <strong style={{ color: 'var(--text-primary)' }}>Interpretation: </strong>
                        {q.interpretation}
                      </div>
                    )}

                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                      <strong style={{ color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Sparkles size={12} /> Explanation:{' '}
                      </strong>
                      {q.explanation}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <button
            type="button"
            className="v-pill-btn"
            onClick={handleRetry}
            style={{ padding: '8px 18px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <RotateCcw size={14} />
            <span>Retry Question Set</span>
          </button>

          {onRegenerateQuiz && (
            <button
              type="button"
              className="v-pill-btn v-pill-btn-accent"
              onClick={async () => {
                setResponses({});
                setCurrentIndex(0);
                setIsCompleted(false);
                await onRegenerateQuiz();
              }}
              disabled={isRegenerating}
              style={{ padding: '8px 18px', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <BookOpen size={14} />
              <span>{isRegenerating ? 'Regenerating…' : 'Generate Fresh Set'}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  // --- Active Question Screen (Answer Key stays hidden until finished) ---
  const categoryMeta = getQuizCategoryMeta(normalizeQuizCategory(currentQuestion.category, currentIndex));
  const choiceBacked = isChoiceQuestion(currentQuestion);
  const diffKey = normalizeQuizDifficulty(currentQuestion.difficulty, currentIndex);
  const formatKey = normalizeQuizFormat(currentQuestion.format, choiceBacked);
  const currentResponse = responses[currentQuestion.id];
  const optionLetters = ['A', 'B', 'C', 'D'];

  return (
    <div
      className="v-card"
      style={{
        padding: 22,
        borderRadius: 16,
        border: '1px solid var(--v-glass-border)',
        background: 'var(--v-glass-bg-subtle)',
        display: 'grid',
        gap: 16,
      }}
    >
      {/* Top Metadata Badges */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
            Question {currentIndex + 1} of {totalQuestions}
          </span>
          <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 6, background: 'var(--accent-glow)', border: '1px solid var(--surface-border-bright)', color: 'var(--text-primary)' }}>
            {categoryMeta.order}. {categoryMeta.label}
          </span>
          <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 6, background: 'var(--surface-hover)', color: 'var(--text-secondary)' }}>
            {QUIZ_DIFFICULTY_LABELS[diffKey]}
          </span>
          <span style={{ fontSize: 11, fontWeight: 500, padding: '2px 8px', borderRadius: 6, background: 'var(--surface-elevated)', border: '1px solid var(--surface-border)', color: 'var(--text-secondary)' }}>
            {QUIZ_FORMAT_LABELS[formatKey]}
          </span>
          {currentQuestion.sourcePdfPages?.length > 0 && (
            <span style={{ fontSize: 11, color: 'var(--text-muted)', background: 'var(--v-glass-bg-subtle)', border: '1px solid var(--surface-border)', padding: '2px 8px', borderRadius: 6 }}>
              PDF p. {currentQuestion.sourcePdfPages.join(', ')}
            </span>
          )}
        </div>

        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
          {answeredCount}/{totalQuestions} answered · Answer key hidden until finish
        </div>
      </div>

      {/* Progress Bar */}
      <div
        style={{
          width: '100%',
          height: 6,
          background: 'var(--surface-elevated)',
          border: '1px solid var(--surface-border)',
          borderRadius: 3,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${((currentIndex + 1) / totalQuestions) * 100}%`,
            background: 'var(--accent)',
            transition: 'width 0.25s ease',
          }}
        />
      </div>

      {/* Question Prompt */}
      <div
        style={{
          fontSize: 15,
          fontWeight: 600,
          color: 'var(--text-primary)',
          lineHeight: 1.5,
          padding: '4px 0',
        }}
      >
        {currentQuestion.question}
      </div>

      {/* Answer Input: Choice buttons OR Written Reflection/Analysis Textarea */}
      {choiceBacked ? (
        <div style={{ display: 'grid', gap: 10 }}>
          {currentQuestion.options.map((option, optIdx) => {
            const letter = optionLetters[optIdx] || `#${optIdx + 1}`;
            const isSelected = currentResponse === optIdx;

            return (
              <button
                key={optIdx}
                type="button"
                onClick={() => setResponses(prev => ({ ...prev, [currentQuestion.id]: optIdx }))}
                style={{
                  padding: '12px 16px',
                  borderRadius: 12,
                  border: `1px solid ${isSelected ? 'var(--accent)' : 'var(--v-glass-border)'}`,
                  background: isSelected ? 'var(--accent-glow)' : 'var(--v-glass-bg-subtle)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  textAlign: 'left',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                  fontSize: 13,
                  lineHeight: 1.4,
                }}
              >
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 700,
                    fontSize: 11,
                    background: isSelected ? 'var(--accent)' : 'var(--surface-elevated)',
                    color: isSelected ? 'var(--ink)' : 'var(--text-secondary)',
                    border: '1px solid var(--surface-border)',
                    flexShrink: 0,
                  }}
                >
                  {letter}
                </span>
                <span>{option}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <textarea
          rows={4}
          value={typeof currentResponse === 'string' ? currentResponse : ''}
          onChange={e => setResponses(prev => ({ ...prev, [currentQuestion.id]: e.target.value }))}
          placeholder="Write your response based on the reading..."
          className="v-input font-system"
          style={{
            width: '100%',
            padding: '12px 14px',
            fontSize: 13,
            lineHeight: 1.5,
            minHeight: 108,
            resize: 'vertical',
          }}
        />
      )}

      {/* Navigation Controls */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 4,
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <button
          type="button"
          className="v-pill-btn"
          disabled={currentIndex === 0}
          onClick={handlePrevious}
          style={{
            padding: '7px 14px',
            fontSize: 12,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <ArrowLeft size={14} />
          <span>Previous</span>
        </button>

        <div style={{ display: 'flex', gap: 10 }}>
          {currentIndex < totalQuestions - 1 && (
            <button
              type="button"
              className="v-pill-btn"
              onClick={handleFinishQuiz}
              style={{ padding: '7px 14px', fontSize: 12, fontWeight: 600 }}
            >
              Finish &amp; Reveal Key
            </button>
          )}
          <button
            type="button"
            className="v-pill-btn v-pill-btn-accent"
            onClick={handleNext}
            style={{
              padding: '8px 20px',
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span>{currentIndex === totalQuestions - 1 ? 'Finish & Reveal Answer Key' : 'Next Question'}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
