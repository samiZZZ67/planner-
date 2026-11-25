'use client';

import React, { useState, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  BookOpen,
  CheckCircle2,
  XCircle,
  Award,
  RotateCcw,
  ArrowLeft,
  ChevronRight,
  AlertCircle,
  Loader2,
  BookMarked,
  FileText,
  Sparkles,
  KeyRound,
  RefreshCw,
  X,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { apiFetch } from '@/lib/api/apiClient';
import type {
  QuizQuestionCategory,
  QuizQuestionFormat,
  QuizQuestionItem,
  PreviousStudyUnitConnection,
} from '@/lib/books/types';
import {
  QUIZ_DIFFICULTY_LABELS,
  QUIZ_FORMAT_LABELS,
  groupQuestionsByCategory,
  isChoiceQuestion,
  normalizeQuizCategory,
  normalizeQuizDifficulty,
  normalizeQuizFormat,
} from '@/lib/books/questionStrategy';

interface QuizBook {
  id: string;
  title: string;
  author: string;
}

interface QuizAssignment {
  id: string;
  dayNumber: number;
  startPdfPage: number;
  endPdfPage: number;
  scheduledDate: string;
  concepts?: Array<{ title: string; concept?: string }>;
}

interface SubmissionResultItem {
  questionId: string;
  question: string;
  category?: QuizQuestionCategory;
  format?: QuizQuestionFormat;
  difficulty?: 'easy' | 'medium' | 'hard';
  conceptTested?: string;
  isWritten?: boolean;
  options: string[];
  selectedOptionIndex: number;
  correctOptionIndex: number;
  isCorrect: boolean;
  userResponse?: string;
  sampleAnswer?: string;
  authorPrinciple?: string;
  interpretation?: string;
  explanation: string;
  sourcePdfPages: number[];
}

interface SubmissionResult {
  score: number;
  totalQuestions: number;
  correctCount: number;
  objectiveTotal?: number;
  writtenTotal?: number;
  writtenCompletedCount?: number;
  passed: boolean;
  results: SubmissionResultItem[];
}

function QuizContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const assignmentId = searchParams.get('assignmentId') || searchParams.get('quiz') || '';
  const sessionId = searchParams.get('sessionId') || '';

  const [loading, setLoading] = useState(true);
  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [book, setBook] = useState<QuizBook | null>(null);
  const [assignment, setAssignment] = useState<QuizAssignment | null>(null);
  const [previousConnection, setPreviousConnection] = useState<PreviousStudyUnitConnection | null>(null);
  const [questions, setQuestions] = useState<QuizQuestionItem[]>([]);

  // Answers: questionId -> optionIndex (number) or written text (string)
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number | string>>({});
  // Separate Answer Key stays strictly hidden until finished/submitted
  const [submitted, setSubmitted] = useState(false);
  const [submissionResult, setSubmissionResult] = useState<SubmissionResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const storageKey = assignmentId ? `np_quiz_${assignmentId}` : sessionId ? `np_quiz_sess_${sessionId}` : '';

  const applyLoadedPayload = (data: {
    book: QuizBook;
    assignment: QuizAssignment;
    previousUnitConnection?: PreviousStudyUnitConnection | null;
    questions?: QuizQuestionItem[];
  }) => {
    setBook(data.book);
    setAssignment(data.assignment);
    setPreviousConnection(data.previousUnitConnection || null);
    setQuestions(data.questions || []);
  };

  useEffect(() => {
    if (!assignmentId && !sessionId) {
      setError('No assignment or quiz ID provided in the link. Please check your Telegram message or reading plan.');
      setLoading(false);
      return;
    }

    let isCancelled = false;

    async function loadQuiz() {
      setLoading(true);
      setError(null);
      try {
        const query = assignmentId ? `assignmentId=${encodeURIComponent(assignmentId)}` : `sessionId=${encodeURIComponent(sessionId)}`;
        const res = await apiFetch(`/api/quiz?${query}`);
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `Failed to load quiz (HTTP ${res.status})`);
        }
        const data = await res.json();
        if (isCancelled) return;

        applyLoadedPayload(data);

        if (storageKey && typeof window !== 'undefined') {
          try {
            const savedState = localStorage.getItem(storageKey);
            if (savedState) {
              const parsed = JSON.parse(savedState);
              if (parsed.answers) setSelectedAnswers(parsed.answers);
              if (parsed.submissionResult) {
                setSubmissionResult(parsed.submissionResult);
                setSubmitted(true);
              }
            }
          } catch {}
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          setError(err instanceof Error ? err.message : 'Could not load quiz questions.');
        }
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    }

    loadQuiz();

    return () => {
      isCancelled = true;
    };
  }, [assignmentId, sessionId, storageKey]);

  useEffect(() => {
    if (storageKey && typeof window !== 'undefined' && !loading && questions.length > 0) {
      try {
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            answers: selectedAnswers,
            submissionResult,
            submitted,
            updatedAt: Date.now(),
          })
        );
      } catch {}
    }
  }, [selectedAnswers, submitted, submissionResult, storageKey, loading, questions.length]);

  const handleSelectOption = (questionId: string, optionIndex: number) => {
    if (submitted) return;
    setSelectedAnswers(prev => ({
      ...prev,
      [questionId]: optionIndex,
    }));
  };

  const handleWrittenChange = (questionId: string, value: string) => {
    if (submitted) return;
    setSelectedAnswers(prev => ({
      ...prev,
      [questionId]: value,
    }));
  };

  const isQuestionAnswered = (q: QuizQuestionItem) => {
    const val = selectedAnswers[q.id];
    if (isChoiceQuestion(q)) return typeof val === 'number';
    return typeof val === 'string' && val.trim().length > 0;
  };

  const answeredCount = questions.filter(isQuestionAnswered).length;
  const totalCount = questions.length;
  const progressPercent = totalCount > 0 ? Math.round((answeredCount / totalCount) * 100) : 0;

  const handleSubmit = async () => {
    if (questions.length === 0 || submitting) return;

    if (answeredCount < totalCount) {
      const confirmSubmit = window.confirm(
        `You have answered ${answeredCount} of ${totalCount} questions. Submit and reveal the Answer Key anyway?`
      );
      if (!confirmSubmit) return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch('/api/quiz', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignmentId: assignment?.id || assignmentId,
          answers: selectedAnswers,
        }),
      });

      if (!res.ok) {
        throw new Error('Failed to submit quiz.');
      }

      const result: SubmissionResult = await res.json();
      setSubmissionResult(result);
      setSubmitted(true);

      if (result.score >= 80) {
        try {
          confetti({
            particleCount: 100,
            spread: 70,
            origin: { y: 0.6 },
          });
        } catch {}
      }

      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Error submitting quiz answers.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegenerateQuestions = async () => {
    if ((!assignment?.id && !assignmentId) || regenerating) return;
    if (answeredCount > 0 && !submitted) {
      const ok = window.confirm('Generate a fresh 8-dimension question set? Current unsaved answers will be cleared.');
      if (!ok) return;
    }
    setRegenerating(true);
    try {
      const idToLoad = assignment?.id || assignmentId;
      const res = await apiFetch(`/api/quiz?assignmentId=${encodeURIComponent(idToLoad)}&regenerate=1`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to regenerate quiz questions.');
      }
      const data = await res.json();
      setSelectedAnswers({});
      setSubmitted(false);
      setSubmissionResult(null);
      if (storageKey && typeof window !== 'undefined') {
        try { localStorage.removeItem(storageKey); } catch {}
      }
      applyLoadedPayload(data);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Could not regenerate questions.');
    } finally {
      setRegenerating(false);
    }
  };

  const handleRetake = () => {
    const confirmRetake = window.confirm('Are you sure you want to retake this quiz? Your previous answers will be cleared.');
    if (!confirmRetake) return;

    setSelectedAnswers({});
    setSubmitted(false);
    setSubmissionResult(null);
    if (storageKey && typeof window !== 'undefined') {
      try {
        localStorage.removeItem(storageKey);
      } catch {}
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleExitQuiz = () => {
    const requestedReturn = searchParams.get('returnTo');
    const safeReturn = requestedReturn?.startsWith('/') && !requestedReturn.startsWith('//')
      ? requestedReturn
      : '/?tab=books';
    router.replace(safeReturn);
  };

  if (loading) {
    return (
      <div className="quiz-page min-h-screen bg-black text-white flex flex-col items-center justify-center p-6">
        <div className="w-16 h-16 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center mb-4 animate-pulse">
          <BookOpen className="w-8 h-8 text-white" />
        </div>
        <h2 className="text-xl font-bold mb-2">Preparing Question Set...</h2>
        <p className="text-sm text-gray-400 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-white" />
          Building multi-format questions across all 8 dimensions
        </p>
      </div>
    );
  }

  if (error || !book || !assignment || questions.length === 0) {
    return (
      <div className="quiz-page min-h-screen bg-black text-white flex flex-col items-center justify-center p-6">
        <div className="max-w-md w-full bg-neutral-900 border border-neutral-700 rounded-2xl p-6 text-center shadow-xl">
          <div className="w-14 h-14 rounded-full bg-white/10 border border-white/20 flex items-center justify-center mx-auto mb-4">
            <AlertCircle className="w-7 h-7 text-neutral-300" />
          </div>
          <h2 className="text-lg font-bold text-white mb-2">Quiz Unavailable</h2>
          <p className="text-sm text-gray-300 mb-6">
            {error || 'No practice questions are available for this section yet.'}
          </p>
          <div className="flex flex-col gap-3">
            <button
              onClick={() => window.location.reload()}
              className="w-full py-2.5 px-4 bg-white hover:bg-neutral-200 text-black rounded-xl font-medium transition"
            >
              Try Reloading
            </button>
            <button
              type="button"
              onClick={handleExitQuiz}
              className="w-full py-2.5 px-4 bg-neutral-800 hover:bg-neutral-700 text-gray-300 rounded-xl font-medium transition text-center"
            >
              Back to Book Planner
            </button>
          </div>
        </div>
      </div>
    );
  }

  const categoryGroups = groupQuestionsByCategory(questions);
  const resultByQuestionId = new Map((submissionResult?.results || []).map(r => [r.questionId, r]));

  return (
    <div className="quiz-page min-h-screen bg-black text-gray-100 selection:bg-white selection:text-black pb-28">
      {/* Top Header */}
      <header className="sticky top-0 z-40 bg-neutral-900/90 backdrop-blur-md border-b border-neutral-800 px-4 py-3">
        <div className="max-w-3xl mx-auto flex items-center justify-between">
          <button
            type="button"
            onClick={handleExitQuiz}
            className="flex items-center gap-2 text-xs font-semibold text-gray-400 hover:text-white transition py-1 px-2 rounded-lg hover:bg-neutral-800/60"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Sam&apos;Space</span>
          </button>

          <div className="flex items-center gap-2">
            <span className="text-xs px-2.5 py-1 rounded-full bg-white/10 border border-white/20 text-neutral-200 font-medium">
              Day {assignment.dayNumber} Practice
            </span>
            <span className="text-xs px-2.5 py-1 rounded-full bg-white/10 border border-white/20 text-neutral-200 font-medium">
              PDF pp. {assignment.startPdfPage}–{assignment.endPdfPage}
            </span>
            <button
              type="button"
              onClick={handleRegenerateQuestions}
              disabled={regenerating || submitting}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-neutral-800/80 hover:bg-neutral-700 text-gray-300 hover:text-white text-xs font-medium transition"
              title="Generate a fresh question set"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{regenerating ? 'Generating...' : 'Refresh Set'}</span>
            </button>
            <button
              type="button"
              onClick={handleExitQuiz}
              className="flex items-center justify-center w-8 h-8 rounded-lg bg-neutral-800/80 hover:bg-neutral-700 text-gray-400 hover:text-white transition ml-1"
              title="Close Quiz (X)"
              aria-label="Close Quiz"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="max-w-3xl mx-auto px-4 pt-6">
        {/* Book & Assignment Overview Card */}
        <div className="bg-gradient-to-br from-neutral-900 to-neutral-950 border border-white/15 rounded-2xl p-5 mb-6 shadow-xl">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-neutral-300 mb-1">
                <BookMarked className="w-3.5 h-3.5" />
                <span>Self-Improvement Reading Comprehension</span>
                <span className="text-gray-500">·</span>
                <span>{assignment.scheduledDate}</span>
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight leading-snug">
                {book.title}
              </h1>
              {book.author && (
                <p className="text-sm text-gray-400 mt-0.5">by {book.author}</p>
              )}
            </div>
          </div>

          {assignment.concepts && assignment.concepts.length > 0 && (
            <div className="mt-4 pt-4 border-t border-neutral-800 flex flex-wrap gap-2">
              <span className="text-xs font-semibold text-gray-400 self-center mr-1">Focus Areas:</span>
              {assignment.concepts.map((c, i) => (
                <span
                  key={i}
                  className="text-xs px-2.5 py-1 rounded-md bg-neutral-800 border border-neutral-700 text-gray-200"
                >
                  {c.title}
                </span>
              ))}
            </div>
          )}

          {previousConnection?.previousTitle && (
            <div className="mt-3 pt-3 border-t border-neutral-800 text-xs text-gray-300">
              <span className="font-semibold text-white">Prior Lesson Context:</span>{' '}
              {previousConnection.previousTitle}
            </div>
          )}
        </div>

        {/* Score Hero Banner (when submitted) */}
        {submitted && submissionResult && (
          <div className="bg-gradient-to-br from-neutral-900 via-neutral-900 to-neutral-950 border-2 border-white/30 rounded-2xl p-6 mb-8 shadow-2xl text-center">
            <div className="w-16 h-16 rounded-full bg-white/10 border-2 border-white flex items-center justify-center mx-auto mb-3 shadow-inner">
              <Award className="w-8 h-8 text-white" />
            </div>

            <div className="text-4xl sm:text-5xl font-black text-white tracking-tight mb-1">
              {submissionResult.score}%
            </div>
            <p className="text-sm font-medium text-neutral-300 mb-2">
              {(submissionResult.objectiveTotal ?? 0) > 0
                ? `${submissionResult.correctCount} of ${submissionResult.objectiveTotal} Choice Questions Correct`
                : `${submissionResult.writtenCompletedCount ?? 0} of ${submissionResult.totalQuestions} Prompts Completed`}
              {(submissionResult.writtenTotal ?? 0) > 0 && (submissionResult.objectiveTotal ?? 0) > 0
                ? ` · ${submissionResult.writtenCompletedCount ?? 0}/${submissionResult.writtenTotal} Written Responses Submitted`
                : ''}
            </p>

            <div className="inline-block px-3 py-1 rounded-full text-xs font-semibold mb-4 bg-white/10 border border-white/20 text-white">
              {submissionResult.score >= 80
                ? 'Strong Mastery — Review the Separate Answer Key Below'
                : submissionResult.score >= 60
                ? 'Solid Progress — Compare Your Responses Against the Answer Key'
                : 'Revisit the Key Principles in the Separate Answer Key Below'}
            </div>

            <div className="flex items-center justify-center gap-3 mt-2 flex-wrap">
              <a
                href="#separate-answer-key"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-sm font-medium text-gray-200 transition"
              >
                <KeyRound className="w-4 h-4 text-white" />
                <span>Jump to Answer Key</span>
              </a>
              <button
                onClick={handleRetake}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-sm font-medium text-gray-200 transition"
              >
                <RotateCcw className="w-4 h-4 text-white" />
                <span>Retake</span>
              </button>
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-neutral-200 text-sm font-semibold text-black transition shadow-lg shadow-black/50"
              >
                <span>Done</span>
                <ChevronRight className="w-4 h-4" />
              </Link>
            </div>
          </div>
        )}

        {/* Progress Tracker (when not submitted) */}
        {!submitted && (
          <div className="bg-neutral-900/80 border border-neutral-800 rounded-xl p-4 mb-6">
            <div className="flex items-center justify-between text-xs font-medium text-gray-400 mb-2">
              <span>Progress Across {categoryGroups.length} Categories · Answer Key Hidden Until Finished</span>
              <span>
                {answeredCount} of {totalCount} Answered ({progressPercent}%)
              </span>
            </div>
            <div className="w-full bg-neutral-800 rounded-full h-2.5 overflow-hidden">
              <div
                className="bg-gradient-to-r from-neutral-400 to-white h-full rounded-full transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {/* Questions Organized by Category */}
        <div className="space-y-8">
          {categoryGroups.map(({ meta, items }) => (
            <section key={meta.id} aria-labelledby={`cat-${meta.id}`} className="space-y-4">
              <div className="flex items-baseline justify-between gap-2 border-b border-neutral-800 pb-2">
                <div>
                  <h2 id={`cat-${meta.id}`} className="text-base font-bold text-white">
                    {meta.order}. {meta.label}
                  </h2>
                  <p className="text-xs text-gray-400 mt-0.5">{meta.description}</p>
                </div>
                <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-gray-300 shrink-0">
                  {items.length} {items.length === 1 ? 'Question' : 'Questions'}
                </span>
              </div>

              <div className="space-y-5">
                {items.map(({ question: q, displayNumber }) => {
                  const isAnswered = isQuestionAnswered(q);
                  const currentVal = selectedAnswers[q.id];
                  const choiceBacked = isChoiceQuestion(q);
                  const formatKey = normalizeQuizFormat(q.format, choiceBacked);
                  const diffKey = normalizeQuizDifficulty(q.difficulty, displayNumber - 1);
                  const resultItem = resultByQuestionId.get(q.id);

                  return (
                    <div
                      key={q.id}
                      className={`bg-neutral-900/80 rounded-2xl p-5 sm:p-6 border transition-all ${
                        submitted && !resultItem?.isWritten
                          ? resultItem?.isCorrect
                            ? 'border-white/40 bg-white/5'
                            : 'border-neutral-700 bg-neutral-900/60'
                          : isAnswered
                          ? 'border-white/30 bg-neutral-900'
                          : 'border-neutral-800 hover:border-neutral-700'
                      }`}
                    >
                      {/* Labels: Number, Difficulty, Format, PDF Page */}
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold px-2.5 py-0.5 rounded-md bg-neutral-800 text-gray-200">
                            Q{displayNumber}
                          </span>
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-white/10 text-neutral-200 border border-white/20">
                            {QUIZ_DIFFICULTY_LABELS[diffKey]}
                          </span>
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-neutral-800 text-gray-300 border border-neutral-700">
                            {QUIZ_FORMAT_LABELS[formatKey]}
                          </span>
                        </div>

                        {q.sourcePdfPages && q.sourcePdfPages.length > 0 && (
                          <span className="text-[11px] font-medium text-gray-400 flex items-center gap-1 bg-neutral-800 px-2 py-0.5 rounded border border-neutral-700">
                            <FileText className="w-3 h-3 text-white" />
                            <span>PDF p. {q.sourcePdfPages.join(', ')}</span>
                          </span>
                        )}
                      </div>

                      {/* Question Stem */}
                      <h3 className="text-base sm:text-lg font-semibold text-white mb-4 leading-relaxed">
                        {q.question}
                      </h3>

                      {/* Choice-Backed Options OR Written Response Composer */}
                      {choiceBacked ? (
                        <div className="space-y-2.5">
                          {q.options.map((opt, optIndex) => {
                            const isSelected = currentVal === optIndex;
                            const letter = String.fromCharCode(65 + optIndex);
                            const revealedCorrectIdx = submitted ? resultItem?.correctOptionIndex : undefined;
                            const isCorrectChoice = submitted && revealedCorrectIdx === optIndex;

                            let optionBorder = 'border-neutral-800 hover:border-neutral-700 bg-neutral-800/40';
                            let badgeClass = 'bg-neutral-800 text-gray-400 border-neutral-700';

                            if (submitted) {
                              if (isCorrectChoice) {
                                optionBorder = 'border-white bg-white/15 text-white';
                                badgeClass = 'bg-white text-black border-white';
                              } else if (isSelected && !isCorrectChoice) {
                                optionBorder = 'border-neutral-600 bg-neutral-900/40 text-neutral-400';
                                badgeClass = 'bg-neutral-700 text-white border-neutral-600';
                              } else {
                                optionBorder = 'border-neutral-800/60 opacity-60 bg-neutral-900/30';
                              }
                            } else if (isSelected) {
                              optionBorder = 'border-white bg-white/10 text-white shadow-md shadow-black/50';
                              badgeClass = 'bg-white text-black border-white';
                            }

                            return (
                              <button
                                key={optIndex}
                                type="button"
                                disabled={submitted}
                                onClick={() => handleSelectOption(q.id, optIndex)}
                                className={`w-full text-left p-3.5 rounded-xl border flex items-start gap-3 transition-all ${optionBorder}`}
                              >
                                <span
                                  className={`w-6 h-6 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 border mt-0.5 transition ${badgeClass}`}
                                >
                                  {letter}
                                </span>
                                <span className="text-sm font-medium leading-snug grow self-center">
                                  {opt}
                                </span>
                                {submitted && isCorrectChoice && (
                                  <CheckCircle2 className="w-5 h-5 text-white shrink-0 self-center" />
                                )}
                                {submitted && isSelected && !isCorrectChoice && (
                                  <XCircle className="w-5 h-5 text-neutral-400 shrink-0 self-center" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <div>
                          <label htmlFor={`written-${q.id}`} className="sr-only">
                            Your written response for question {displayNumber}
                          </label>
                          <textarea
                            id={`written-${q.id}`}
                            rows={4}
                            disabled={submitted}
                            value={typeof currentVal === 'string' ? currentVal : ''}
                            onChange={(e) => handleWrittenChange(q.id, e.target.value)}
                            placeholder="Write your reasoning, reflection, or decision based strictly on the reading..."
                            className="w-full rounded-xl bg-neutral-800/60 border border-neutral-700 p-3.5 text-sm text-white placeholder:text-neutral-400 focus:outline-none focus:border-white/50 resize-y min-h-[104px]"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>

        {/* Separate Answer Key & Explanations (STRICTLY HIDDEN until submitted) */}
        {submitted && submissionResult && (
          <section
            id="separate-answer-key"
            aria-label="Separate Answer Key and Explanations"
            className="mt-10 pt-8 border-t border-neutral-800 space-y-6"
          >
            <div className="bg-neutral-900 border border-white/20 rounded-2xl p-5">
              <div className="flex items-center gap-2 text-base font-bold text-white mb-1">
                <KeyRound className="w-5 h-5" />
                <h2>Separate Answer Key &amp; Explanations</h2>
              </div>
              <p className="text-xs text-gray-400">
                Each entry separates the author&apos;s text-grounded principles from coaching interpretations and includes exact source page citations.
              </p>
            </div>

            {categoryGroups.map(({ meta, items }) => (
              <div key={`key-${meta.id}`} className="space-y-4">
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-300">
                  {meta.order}. {meta.label}
                </h3>

                {items.map(({ question: q, displayNumber }) => {
                  const resItem = resultByQuestionId.get(q.id);
                  if (!resItem) return null;
                  const diffKey = normalizeQuizDifficulty(resItem.difficulty || q.difficulty, displayNumber - 1);
                  const formatKey = normalizeQuizFormat(resItem.format || q.format, resItem.options.length > 0);
                  const catKey = normalizeQuizCategory(resItem.category || q.category, displayNumber - 1);
                  const correctLetter =
                    !resItem.isWritten && resItem.correctOptionIndex >= 0
                      ? `${String.fromCharCode(65 + resItem.correctOptionIndex)}: ${resItem.options[resItem.correctOptionIndex]}`
                      : null;

                  return (
                    <div
                      key={`answer-key-${q.id}`}
                      className="bg-neutral-900/90 border border-neutral-800 rounded-2xl p-5 space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-bold text-white">Q{displayNumber} Answer Key</span>
                          <span className="px-2 py-0.5 rounded bg-neutral-800 border border-neutral-700 text-gray-300">
                            {QUIZ_DIFFICULTY_LABELS[diffKey]} · {QUIZ_FORMAT_LABELS[formatKey]}
                          </span>
                          <span className="text-gray-400">({QUIZ_CATEGORIES_LABEL(catKey)})</span>
                        </div>
                        {resItem.sourcePdfPages.length > 0 && (
                          <span className="text-[11px] text-gray-400">
                            PDF p. {resItem.sourcePdfPages.join(', ')}
                          </span>
                        )}
                      </div>

                      {correctLetter ? (
                        <div className="text-sm text-white bg-white/10 border border-white/20 rounded-xl p-3">
                          <span className="font-semibold">Correct Answer: </span>
                          <span>Option {correctLetter}</span>
                        </div>
                      ) : (
                        <>
                          {resItem.userResponse && (
                            <div className="text-xs text-gray-300 bg-neutral-800/60 border border-neutral-700 rounded-xl p-3">
                              <span className="font-semibold text-white">Your Response: </span>
                              <span>{resItem.userResponse}</span>
                            </div>
                          )}
                          {resItem.sampleAnswer && (
                            <div className="text-sm text-white bg-white/10 border border-white/20 rounded-xl p-3">
                              <span className="font-semibold">Model Answer Key: </span>
                              <span>{resItem.sampleAnswer}</span>
                            </div>
                          )}
                        </>
                      )}

                      {resItem.authorPrinciple && (
                        <div className="text-xs text-gray-200 bg-neutral-800/50 border border-neutral-700/70 rounded-xl p-3">
                          <span className="font-semibold text-white">Author&apos;s Principle (From Reading): </span>
                          <span>{resItem.authorPrinciple}</span>
                        </div>
                      )}

                      {resItem.interpretation && (
                        <div className="text-xs text-gray-300 bg-neutral-800/40 border border-neutral-700/60 rounded-xl p-3">
                          <span className="font-semibold text-white">Interpretation &amp; Application: </span>
                          <span>{resItem.interpretation}</span>
                        </div>
                      )}

                      <div className="text-sm text-gray-300 leading-relaxed">
                        <span className="font-semibold text-white inline-flex items-center gap-1.5 mr-1">
                          <Sparkles className="w-3.5 h-3.5" /> Explanation:
                        </span>
                        {resItem.explanation}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </section>
        )}

        {/* Submit Action Bar */}
        {!submitted && (
          <div className="sticky bottom-4 mt-8 bg-neutral-900/95 backdrop-blur-md border border-white/20 rounded-2xl p-4 shadow-2xl flex items-center justify-between gap-4">
            <div className="text-xs text-gray-400">
              <span className="font-semibold text-white">{answeredCount}</span> of {totalCount} completed · Answer key unlocks on submit
            </div>

            <button
              onClick={handleSubmit}
              disabled={submitting}
              className="py-2.5 px-6 rounded-xl bg-white hover:bg-neutral-200 disabled:bg-neutral-800 text-black font-semibold text-sm transition shadow-lg shadow-black/50 flex items-center gap-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-black" />
                  <span>Submitting...</span>
                </>
              ) : (
                <>
                  <span>Submit &amp; Reveal Answer Key</span>
                  <ChevronRight className="w-4 h-4 text-black" />
                </>
              )}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}

function QUIZ_CATEGORIES_LABEL(category: QuizQuestionCategory): string {
  switch (category) {
    case 'knowledge_recall': return 'Knowledge & Recall';
    case 'conceptual_understanding': return 'Conceptual Understanding';
    case 'root_cause_analysis': return 'Root Cause & Analysis';
    case 'personal_reflection': return 'Personal Reflection';
    case 'practical_application': return 'Practical Application';
    case 'situational_scenarios': return 'Situational Scenarios';
    case 'critical_thinking': return 'Critical Thinking';
    case 'integration': return 'Integration';
  }
}

export default function DedicatedQuizPage() {
  return (
    <Suspense
      fallback={
        <div className="quiz-page min-h-screen bg-black text-white flex items-center justify-center p-6">
          <div className="flex items-center gap-3 text-sm text-neutral-400">
            <Loader2 className="w-5 h-5 animate-spin text-white" />
            <span>Loading quiz interface...</span>
          </div>
        </div>
      }
    >
      <QuizContent />
    </Suspense>
  );
}
