import type { RouteContext } from '@/types';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/server/auth';
import {
  getBook,
  getBookMarkdown,
  getBookMarkdownRange,
  listBookPages,
  updateBookMarkdown,
} from '@/lib/server/books';

function rewriteAssetLinks(markdown: string, bookId: string): string {
  const prefix = `/api/books/${encodeURIComponent(bookId)}/assets/`;
  return markdown.replace(/!\[([^\]]*)\]\((images\/[^)\s]+)\)/g, (_, alt: string, relPath: string) => {
    return `![${alt}](${prefix}${relPath})`;
  });
}

function safeAttachmentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'book.md';
  const encodedUtf8 = encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export async function GET(request: Request, context: RouteContext<'/api/books/[id]/markdown'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to read extracted Markdown.' }, { status: 401 });

  const { id } = await context.params;
  const book = await getBook(session.userId, id);
  if (!book) return NextResponse.json({ error: 'Book not found.' }, { status: 404 });

  const url = new URL(request.url);
  const rawFrom = url.searchParams.get('from');
  const rawTo = url.searchParams.get('to');
  const download = url.searchParams.get('download') === 'true';

  if (rawFrom !== null || rawTo !== null) {
    const parsedFrom = rawFrom === null ? book.startPage : Number(rawFrom);
    const parsedTo = rawTo === null ? book.endPage : Number(rawTo);
    if (
      (rawFrom !== null && (!Number.isInteger(parsedFrom) || parsedFrom < 1)) ||
      (rawTo !== null && (!Number.isInteger(parsedTo) || parsedTo < 1))
    ) {
      return NextResponse.json({ error: 'Page range query parameters ("from" and "to") must be positive integers.' }, { status: 400 });
    }
    const from = Math.max(book.startPage, parsedFrom);
    const to = Math.min(book.endPage, Math.max(from, parsedTo));
    const range = await getBookMarkdownRange(session.userId, id, from, to);
    if (!range) {
      return NextResponse.json({ error: 'Markdown output has not been generated for this book yet.' }, { status: 404 });
    }
    if (download) {
      return new Response(range.markdown, {
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': safeAttachmentDisposition(`${book.title}_p${from}-${to}.md`),
          'Cache-Control': 'private, no-store',
        },
      });
    }
    return NextResponse.json({
      book: {
        id: book.id,
        title: book.title,
        author: book.author,
        startPage: book.startPage,
        endPage: book.endPage,
        totalPdfPages: book.totalPdfPages,
        extractionStatus: book.extractionStatus,
      },
      from,
      to,
      markdown: range.markdown,
      renderedMarkdown: rewriteAssetLinks(range.markdown, id),
      assetPaths: range.assetPaths,
    });
  }

  const doc = await getBookMarkdown(session.userId, id);
  if (!doc) {
    return NextResponse.json({ error: 'Markdown output has not been generated for this book yet.' }, { status: 404 });
  }

  if (download) {
    return new Response(doc.markdown, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': safeAttachmentDisposition(`${book.title}.md`),
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const pages = await listBookPages(session.userId, id, book.startPage, book.endPage, { summaryOnly: true });

  return NextResponse.json({
    book: {
      id: book.id,
      title: book.title,
      author: book.author,
      startPage: book.startPage,
      endPage: book.endPage,
      totalPdfPages: book.totalPdfPages,
      extractionStatus: book.extractionStatus,
      markdownUpdatedAt: book.markdownUpdatedAt,
      extractedAssetCount: book.extractedAssetCount,
    },
    markdown: doc.markdown,
    renderedMarkdown: rewriteAssetLinks(doc.markdown, id),
    assetPaths: doc.assetPaths,
    manifest: doc.manifest ?? null,
    updatedAt: doc.updatedAt,
    pages: pages.map(p => ({
      pdfPage: p.pdfPage,
      headings: p.headings || [],
      assetPaths: p.assetPaths || [],
      warnings: p.warnings,
    })),
  });
}

export async function PATCH(request: Request, context: RouteContext<'/api/books/[id]/markdown'>) {
  const session = await getSessionUser(request);
  if (!session) return NextResponse.json({ error: 'Sign in to update Markdown.' }, { status: 401 });

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body.markdown !== 'string') {
    return NextResponse.json({ error: 'Markdown content string is required.' }, { status: 400 });
  }

  try {
    const updated = await updateBookMarkdown(session.userId, id, body.markdown);
    return NextResponse.json({
      ok: true,
      markdown: updated.markdown,
      renderedMarkdown: rewriteAssetLinks(updated.markdown, id),
      updatedAt: updated.updatedAt,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Could not update Markdown.';
    return NextResponse.json({ error: msg }, { status: msg === 'Book not found.' ? 404 : 500 });
  }
}
