import type { RouteContext } from '@/types';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import { getBook, listBookPages, updateBook } from '@/lib/server/books';
import { listBookAssignments, replaceDraftAssignments } from '@/lib/server/bookAssignments';
import { generateConceptReadingPlan } from '@/lib/server/readingPlan';

export async function GET(request: Request, context: RouteContext<'/api/books/[id]/assignments'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to access reading assignments.' }, { status: 401 });
  const { id } = await context.params;
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });
  return NextResponse.json({ assignments: await listBookAssignments(session.userId, id) });
}

export async function POST(request: Request, context: RouteContext<'/api/books/[id]/assignments'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to generate a reading plan.' }, { status: 401 });
  const { id } = await context.params;
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });
  if (book.extractionStatus !== 'completed' && book.extractionStatus !== 'needs_review') {
    return NextResponse.json({ error: 'Complete Markdown extraction before generating a plan.' }, { status: 409 });
  }

  const body = await request.json().catch(() => ({}));
  const sectionsPerDay = Number.isInteger(body.sectionsPerDay) && body.sectionsPerDay > 0
    ? Number(body.sectionsPerDay)
    : (book.sectionsPerDay || 1);
  const postingTimes = Array.isArray(body.postingTimes) && body.postingTimes.length
    ? body.postingTimes
    : (book.postingTimes || undefined);
  const startDate = typeof body.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.startDate.trim())
    ? body.startDate.trim()
    : book.startDate;
  const durationDays = Number.isInteger(Number(body.durationDays)) && Number(body.durationDays) >= 1 && Number(body.durationDays) <= 1095
    ? Number(body.durationDays)
    : book.durationDays;
  const timezone = typeof body.timezone === 'string' && body.timezone.trim()
    ? body.timezone.trim()
    : book.timezone;
  const effectiveBook = {
    ...book,
    startDate,
    durationDays,
    timezone,
    sectionsPerDay,
    postingTimes,
    postingTime: (postingTimes?.[0]) || book.postingTime,
  };

  const existing = await listBookAssignments(session.userId, id);
  const completedAssignments = existing.filter(a => a.status === 'completed');

  let startPlanningPage = effectiveBook.startPage;
  if (completedAssignments.length > 0) {
    const highestCompletedPage = Math.max(...completedAssignments.map(a => a.endPdfPage));
    startPlanningPage = Math.max(effectiveBook.currentPage, highestCompletedPage + 1);
  } else if (effectiveBook.currentPage > effectiveBook.startPage) {
    startPlanningPage = effectiveBook.currentPage;
  }

  if (startPlanningPage > effectiveBook.endPage) {
    return NextResponse.json({ error: `All pages up to ${effectiveBook.endPage} are already completed and delivered.` }, { status: 400 });
  }

  const preferredProvider = typeof body.preferredProvider === 'string' ? body.preferredProvider.trim() : undefined;

  try {
    const pages = await listBookPages(session.userId, id, effectiveBook.startPage, effectiveBook.endPage);
    const plan = await generateConceptReadingPlan({
      book: effectiveBook,
      pages,
      sectionsPerDay,
      postingTimes,
      preferredProvider,
      startFromPage: startPlanningPage,
      signal: request.signal,
    });

    await replaceDraftAssignments(session.userId, id, plan.assignments);
    await updateBook({ ...effectiveBook, status: 'draft' });
    return NextResponse.json({ assignments: plan.assignments, issues: plan.issues, model: plan.model, provider: plan.provider });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Reading plan generation failed.' }, { status: 422 });
  }
}
