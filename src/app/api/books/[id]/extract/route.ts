import type { RouteContext } from '@/types';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import {
  getBook,
  getBookMarkdown,
  getBookPagesStats,
  getBookPdfPath,
  saveBookMarkdownExtraction,
  updateBook,
} from '@/lib/server/books';
import { runMarkdownPdfExtractor } from '@/lib/server/books/markdownExtractor';

export async function GET(request: Request, context: RouteContext<'/api/books/[id]/extract'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to inspect extraction status.' }, { status: 401 });

  const { id } = await context.params;
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });

  const [stats, doc] = await Promise.all([
    getBookPagesStats(session.userId, id, book.startPage, book.endPage),
    getBookMarkdown(session.userId, id),
  ]);

  return NextResponse.json({
    book,
    stats,
    hasMarkdown: Boolean(doc?.markdown),
    assetCount: doc?.assetPaths.length ?? book.extractedAssetCount ?? 0,
  });
}

export async function POST(request: Request, context: RouteContext<'/api/books/[id]/extract'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to extract this book.' }, { status: 401 });

  const { id } = await context.params;
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const force = Boolean(body?.force);

  // Allow resuming stale locks (> 2 minutes without progress) or explicit force re-extraction.
  const isStale = (Date.now() - (book.updatedAt || 0)) > 120_000;
  if (book.extractionStatus === 'processing' && !force && !isStale) {
    return NextResponse.json({
      error: 'Markdown extraction is currently running. Wait for completion or force re-extraction.',
      book,
      canResume: true,
    }, { status: 409 });
  }

  // If Markdown extraction already completed and force is not requested, return existing result.
  if (!force && book.extractionStatus === 'completed') {
    const [existingDoc, currentStats] = await Promise.all([
      getBookMarkdown(session.userId, id),
      getBookPagesStats(session.userId, id, book.startPage, book.endPage),
    ]);
    if (existingDoc?.markdown && currentStats.isComplete) {
      return NextResponse.json({
        book,
        isComplete: true,
        completedPages: currentStats.totalExpected,
        totalPages: currentStats.totalExpected,
        missingCount: 0,
        assetCount: existingDoc.assetPaths.length,
        hasMarkdown: true,
      });
    }
  }

  const pdfPath = await getBookPdfPath(session.userId, id);
  if (!pdfPath) {
    return NextResponse.json({ error: 'The stored PDF is unavailable on this server.' }, { status: 404 });
  }

  const totalExpected = book.endPage - book.startPage + 1;
  const started = await updateBook({
    ...book,
    status: 'processing',
    extractionStatus: 'processing',
    extractionProgress: { completedPages: 0, totalPages: totalExpected },
    extractionMessage: `Extracting PDF pages ${book.startPage}–${book.endPage} into Markdown via extract_order_pdf.py...`,
  });

  try {
    const result = await runMarkdownPdfExtractor({
      bookId: book.id,
      filePath: pdfPath,
      startPage: book.startPage,
      endPage: book.endPage,
      signal: request.signal,
    });

    const savedDoc = await saveBookMarkdownExtraction(started, {
      markdown: result.markdown,
      bookJson: result.bookJson,
      manifest: result.manifest,
      assets: result.assets,
      pages: result.pages,
    });

    const clampedStart = Math.max(1, Math.min(started.startPage, result.totalPdfPages));
    const clampedEnd = Math.max(clampedStart, Math.min(started.endPage, result.totalPdfPages));
    const clampedCurrent = Math.max(clampedStart, Math.min(started.currentPage, clampedEnd));

    const newStats = await getBookPagesStats(session.userId, id, clampedStart, clampedEnd);
    const errorNotice = result.pagesWithErrors.length > 0
      ? ` Warnings on PDF page(s): ${result.pagesWithErrors.join(', ')}.`
      : '';

    const updated = await updateBook({
      ...started,
      startPage: clampedStart,
      endPage: clampedEnd,
      currentPage: clampedCurrent,
      status: 'draft',
      extractionStatus: 'completed',
      totalPdfPages: result.totalPdfPages,
      markdownUpdatedAt: savedDoc.updatedAt,
      extractedAssetCount: savedDoc.assetPaths.length,
      extractionProgress: { completedPages: newStats.totalExtracted, totalPages: newStats.totalExpected },
      extractionMessage: `Generated Markdown for ${result.pages.length} page(s) and extracted ${result.assets.length} image(s).${errorNotice}`.trim(),
    });

    return NextResponse.json({
      book: updated,
      isComplete: true,
      completedPages: newStats.totalExtracted,
      totalPages: newStats.totalExpected,
      missingCount: newStats.missingPageNumbers.length,
      assetCount: result.assets.length,
      hasMarkdown: true,
      pagesWithErrors: result.pagesWithErrors,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'PDF Markdown extraction failed.';
    const failed = await updateBook({
      ...started,
      status: 'draft',
      extractionStatus: 'failed',
      extractionProgress: { completedPages: 0, totalPages: totalExpected },
      extractionMessage: `Markdown extraction failed: ${message}`,
    }).catch(() => started);

    return NextResponse.json({ error: message, book: failed, completedPages: 0 }, { status: 422 });
  }
}
