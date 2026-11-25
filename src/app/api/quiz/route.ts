import { NextResponse } from 'next/server';
import { findBookAssignmentById, updateBookAssignment } from '@/lib/server/bookAssignments';
import { getBook, listBookPages } from '@/lib/server/books';
import {
  getQuizSession,
  getActiveQuizSessionForAssignment,
  saveQuizSession,
  generateBookQuizQuestions,
  type BookQuizSession,
} from '@/lib/server/books/bookQuiz';
import {
  generateAdaptiveQuiz,
  resolvePreviousReadingContext,
} from '@/lib/server/books/learningContent';
import { generateReadingQuiz } from '@/lib/server/sources/enrichment';
import {
  isChoiceQuestion,
  normalizeQuizQuestion,
} from '@/lib/books/questionStrategy';
import type { QuizQuestionItem } from '@/lib/books/types';
import { getSessionUser } from '@/lib/server/auth';

function filterValidStoredQuizQuestions(items: QuizQuestionItem[]): QuizQuestionItem[] {
  return items
    .map((q, idx) => normalizeQuizQuestion(q, idx))
    .filter(q => {
      if (!q.question.trim()) return false;
      if (q.options.length > 0) {
        return q.options.length === 4 && new Set(q.options).size === 4 && q.correctOptionIndex >= 0 && q.correctOptionIndex < 4;
      }
      return true;
    });
}

export async function GET(request: Request) {
  const sessionUser = await getSessionUser(request);
  if (!sessionUser) return NextResponse.json({ error: 'Sign in to access this quiz.' }, { status: 401 });
  const url = new URL(request.url);
  const assignmentId = url.searchParams.get('assignmentId') || url.searchParams.get('quiz');
  const sessionId = url.searchParams.get('sessionId');
  const forceRegenerate = url.searchParams.get('regenerate') === '1';

  if (!assignmentId && !sessionId) {
    return NextResponse.json({ error: 'assignmentId or sessionId parameter is required.' }, { status: 400 });
  }

  let assignment = assignmentId ? await findBookAssignmentById(assignmentId) : null;
  let session: BookQuizSession | null = null;

  if (sessionId) {
    session = await getQuizSession(sessionId);
    if (session && !assignment) {
      assignment = await findBookAssignmentById(session.assignmentId);
    }
  }

  if (!assignment && assignmentId) {
    // Check if assignmentId was actually a sessionId
    session = await getQuizSession(assignmentId);
    if (session) {
      assignment = await findBookAssignmentById(session.assignmentId);
    }
  }

  if (!assignment) {
    return NextResponse.json({ error: 'Reading assignment not found. Please verify the link or contact your administrator.' }, { status: 404 });
  }

  if (assignment.userId !== sessionUser.userId) {
    return NextResponse.json({ error: 'Reading assignment not found.' }, { status: 404 });
  }

  const book = await getBook(assignment.userId, assignment.bookId);
  if (!book) {
    return NextResponse.json({ error: 'Book associated with this assignment was not found.' }, { status: 404 });
  }

  // 1. Check existing questions on assignment learningPackage (unless force regenerating)
  let questions: Array<QuizQuestionItem & {
    definition?: { term: string; explanation: string; pdfPage?: number };
    practicalExample?: { kind: 'source' | 'illustrative'; situation: string; lesson: string; sourceDisclosure?: string; pdfPage?: number };
  }> = [];

  if (!forceRegenerate && assignment.learningPackage?.quiz?.length) {
    questions = filterValidStoredQuizQuestions(
      assignment.learningPackage.quiz.map((q, idx) => ({
        ...q,
        id: q.id || `q_${idx}`,
        explanation: q.explanation || `Supported by assigned PDF reading pages ${assignment!.startPdfPage}–${assignment!.endPdfPage}`,
        sourcePdfPages: q.sourcePdfPages?.length ? q.sourcePdfPages : [assignment!.startPdfPage],
      })),
    );
  }

  // 2. Check existing BookQuizSession
  if (!forceRegenerate && questions.length === 0) {
    if (!session) {
      session = await getActiveQuizSessionForAssignment(assignment.userId, assignment.id);
    }
    if (session?.sections?.length) {
      const allQ = session.sections.flatMap(s => s.questions);
      if (allQ.length > 0) {
        questions = allQ.map((q, idx) => ({
          ...normalizeQuizQuestion({
            id: q.id || `q_${idx}`,
            question: q.question,
            options: q.options,
            correctOptionIndex: q.correctOptionId,
            explanation: q.detailedExplanation || q.conciseExplanation || `Supported by PDF page ${q.sourcePdfPages?.[0] || assignment!.startPdfPage}`,
            difficulty: 'medium',
            sourcePdfPages: q.sourcePdfPages || [assignment!.startPdfPage],
          }, idx),
          definition: q.definition,
          practicalExample: q.practicalExample,
        }));
      }
    }
  }

  // 3. Generate strategic 8-category mixed-format AI questions (with grounded fallbacks)
  if (questions.length === 0) {
    const pages = await listBookPages(assignment.userId, assignment.bookId, assignment.startPdfPage, assignment.endPdfPage);
    const previousReading = await resolvePreviousReadingContext(assignment.userId, book, assignment).catch(() => null);
    const keyConcepts = Array.from(
      new Set([
        ...(assignment.learningPackage?.keyConcepts || []),
        ...(assignment.studyNotes?.keyConcepts || []),
        ...assignment.concepts.map(c => c.title),
      ].filter(Boolean)),
    );

    const adaptiveQuestions = await generateAdaptiveQuiz(
      book,
      assignment,
      pages,
      keyConcepts,
      undefined,
      previousReading,
    );

    if (adaptiveQuestions.length > 0) {
      questions = filterValidStoredQuizQuestions(adaptiveQuestions);
    } else {
      const enrichedQuestions = generateReadingQuiz(book, assignment, pages, assignment.studyNotes);
      if (enrichedQuestions.length > 0) {
        questions = enrichedQuestions.map((q, idx) => normalizeQuizQuestion({
          id: `q_${idx}`,
          question: q.question,
          options: q.options,
          correctOptionIndex: q.correctOptionIndex,
          explanation: q.explanation,
          difficulty: q.difficulty,
          sourcePdfPages: q.sourcePdfPages || [assignment!.startPdfPage],
        }, idx));
      } else {
        const generated = await generateBookQuizQuestions({
          book,
          assignment,
          pages,
          startPage: assignment.startPdfPage,
          endPage: assignment.endPdfPage,
          count: Math.min(6, Math.max(2, assignment.endPdfPage - assignment.startPdfPage + 1)),
        });
        questions = generated.map((q, idx) => ({
          ...normalizeQuizQuestion({
            id: q.id || `q_${idx}`,
            question: q.question,
            options: q.options,
            correctOptionIndex: q.correctOptionId,
            explanation: q.detailedExplanation || q.conciseExplanation,
            difficulty: 'medium',
            sourcePdfPages: q.sourcePdfPages || [assignment!.startPdfPage],
          }, idx),
          definition: q.definition,
          practicalExample: q.practicalExample,
        }));
      }
    }

    // Persist generated questions on learningPackage so refreshes remain consistent
    const updatedPkg = {
      ...(assignment.learningPackage || {
        bookId: book.id,
        assignmentId: assignment.id,
        startPdfPage: assignment.startPdfPage,
        endPdfPage: assignment.endPdfPage,
        summary: assignment.studyNotes?.summary || `Reading section for ${book.title}.`,
        keyConcepts: assignment.concepts.map(c => c.title),
        definitions: assignment.studyNotes?.definitions || [],
        realLifeExamples: [],
        status: { summary: 'success' as const, examples: 'success' as const, quiz: 'success' as const },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
      quiz: questions,
      updatedAt: Date.now(),
    };

    try {
      await updateBookAssignment({
        ...assignment,
        learningPackage: updatedPkg,
        updatedAt: Date.now(),
      });
    } catch {}
  }

  const publicQuestions = questions.map(q => ({
    id: q.id,
    question: q.question,
    category: q.category,
    format: q.format,
    options: q.options,
    difficulty: q.difficulty,
    conceptTested: q.conceptTested,
    sourcePdfPages: q.sourcePdfPages,
  }));

  return NextResponse.json({
    ok: true,
    book: {
      id: book.id,
      title: book.title,
      author: book.author || '',
    },
    assignment: {
      id: assignment.id,
      dayNumber: assignment.dayNumber,
      startPdfPage: assignment.startPdfPage,
      endPdfPage: assignment.endPdfPage,
      scheduledDate: assignment.scheduledDate,
      concepts: assignment.concepts || [],
    },
    previousUnitConnection: assignment.learningPackage?.previousUnitConnection || null,
    questions: publicQuestions,
  });
}

export async function POST(request: Request) {
  const sessionUser = await getSessionUser(request);
  if (!sessionUser) return NextResponse.json({ error: 'Sign in to submit this quiz.' }, { status: 401 });
  let body: { assignmentId?: unknown; answers?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const assignmentId = typeof body?.assignmentId === 'string' ? body.assignmentId : '';
  const answers = body?.answers as Record<string, unknown> | unknown[] | undefined;
  if (!assignmentId) {
    return NextResponse.json({ error: 'assignmentId is required.' }, { status: 400 });
  }

  const assignment = await findBookAssignmentById(assignmentId);
  if (!assignment) {
    return NextResponse.json({ error: 'Assignment not found.' }, { status: 404 });
  }
  if (assignment.userId !== sessionUser.userId) {
    return NextResponse.json({ error: 'Assignment not found.' }, { status: 404 });
  }

  const book = await getBook(assignment.userId, assignment.bookId);
  if (!book) {
    return NextResponse.json({ error: 'Book not found.' }, { status: 404 });
  }

  // Load questions from learningPackage, session, or fallback
  let questions: QuizQuestionItem[] = [];

  if (assignment.learningPackage?.quiz?.length) {
    questions = filterValidStoredQuizQuestions(
      assignment.learningPackage.quiz.map((q, idx) => ({
        ...q,
        id: q.id || `q_${idx}`,
      })),
    );
  } else {
    const session = await getActiveQuizSessionForAssignment(assignment.userId, assignment.id);
    if (session?.sections?.length) {
      questions = session.sections.flatMap(s => s.questions).map((q, idx) => normalizeQuizQuestion({
        id: q.id || `q_${idx}`,
        question: q.question,
        options: q.options,
        correctOptionIndex: q.correctOptionId,
        explanation: q.detailedExplanation || q.conciseExplanation,
        difficulty: 'medium',
        sourcePdfPages: q.sourcePdfPages,
      }, idx));
    }
  }

  if (questions.length === 0) {
    const pages = await listBookPages(assignment.userId, assignment.bookId, assignment.startPdfPage, assignment.endPdfPage);
    const enriched = generateReadingQuiz(book, assignment, pages, assignment.studyNotes);
    questions = enriched.map((q, idx) => normalizeQuizQuestion({
      id: `q_${idx}`,
      question: q.question,
      options: q.options,
      correctOptionIndex: q.correctOptionIndex,
      explanation: q.explanation,
      difficulty: q.difficulty,
      sourcePdfPages: q.sourcePdfPages || [assignment.startPdfPage],
    }, idx));
  }

  let correctCount = 0;
  let objectiveTotal = 0;
  let writtenTotal = 0;
  let writtenCompletedCount = 0;

  const results = questions.map((q, idx) => {
    let rawAnswer: unknown;
    if (typeof answers === 'object' && answers !== null && !Array.isArray(answers)) {
      if (answers[q.id] !== undefined) rawAnswer = answers[q.id];
      else if (answers[idx] !== undefined) rawAnswer = answers[idx];
      else if (answers[String(idx)] !== undefined) rawAnswer = answers[String(idx)];
    } else if (Array.isArray(answers) && answers[idx] !== undefined) {
      rawAnswer = answers[idx];
    }

    const choiceBacked = isChoiceQuestion(q);
    if (choiceBacked) {
      objectiveTotal += 1;
      const selectedOptionIndex = typeof rawAnswer === 'number' ? rawAnswer : undefined;
      const isCorrect = selectedOptionIndex === q.correctOptionIndex;
      if (isCorrect) correctCount += 1;

      return {
        questionId: q.id,
        question: q.question,
        category: q.category,
        format: q.format,
        difficulty: q.difficulty,
        conceptTested: q.conceptTested,
        isWritten: false,
        options: q.options,
        selectedOptionIndex: selectedOptionIndex ?? -1,
        correctOptionIndex: q.correctOptionIndex,
        isCorrect,
        userResponse: selectedOptionIndex !== undefined ? (q.options[selectedOptionIndex] || '') : '',
        sampleAnswer: q.sampleAnswer || q.options[q.correctOptionIndex],
        authorPrinciple: q.authorPrinciple,
        interpretation: q.interpretation,
        explanation: q.explanation,
        sourcePdfPages: q.sourcePdfPages || [assignment.startPdfPage],
      };
    }

    writtenTotal += 1;
    const userResponse = typeof rawAnswer === 'string' ? rawAnswer.trim() : '';
    if (userResponse.length >= 3) writtenCompletedCount += 1;

    return {
      questionId: q.id,
      question: q.question,
      category: q.category,
      format: q.format,
      difficulty: q.difficulty,
      conceptTested: q.conceptTested,
      isWritten: true,
      options: [],
      selectedOptionIndex: -1,
      correctOptionIndex: -1,
      isCorrect: userResponse.length >= 3 ? true : false,
      userResponse,
      sampleAnswer: q.sampleAnswer || q.explanation,
      authorPrinciple: q.authorPrinciple,
      interpretation: q.interpretation,
      explanation: q.explanation,
      sourcePdfPages: q.sourcePdfPages || [assignment.startPdfPage],
    };
  });

  const totalQuestions = questions.length;
  const score = objectiveTotal > 0
    ? Math.round((correctCount / objectiveTotal) * 100)
    : totalQuestions > 0
      ? Math.round((writtenCompletedCount / totalQuestions) * 100)
      : 0;
  const passed = score >= 70;

  // If a BookQuizSession exists, update its score and status
  try {
    const session = await getActiveQuizSessionForAssignment(assignment.userId, assignment.id);
    if (session) {
      session.score = score;
      session.status = 'completed';
      session.completedAt = Date.now();
      session.updatedAt = Date.now();
      await saveQuizSession(session);
    }
  } catch {}

  return NextResponse.json({
    ok: true,
    assignmentId,
    totalQuestions,
    correctCount,
    objectiveTotal,
    writtenTotal,
    writtenCompletedCount,
    score,
    passed,
    results,
  });
}
