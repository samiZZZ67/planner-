import type { RouteContext } from '@/types';
import fs from 'node:fs/promises';
import { getSessionUser } from '@/lib/server/auth';
import { getBook, getBookPdfPath } from '@/lib/server/books';
import { getMimeTypeForBookFilename } from '@/lib/books/bookFileFormats';

function buildContentDisposition(inline: boolean, rawFilename: string, fallbackExt = 'pdf'): string {
  const cleaned = rawFilename.replace(/[\r\n"\\]/g, '_').trim() || `book.${fallbackExt}`;
  const asciiName = cleaned.replace(/[^\x20-\x7e]/g, '_').replace(/^_+$/, `book.${fallbackExt}`);
  const encoded = encodeURIComponent(cleaned);
  return `${inline ? 'inline' : 'attachment'}; filename="${asciiName}"; filename*=UTF-8''${encoded}`;
}

export async function GET(request: Request, context: RouteContext<'/api/books/[id]/pdf'>) {
  const session = await getSessionUser(request);
  if (!session) return new Response(JSON.stringify({ error: 'Sign in to access this PDF.' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  const { id } = await context.params;
  const book = await getBook(session.userId, id);
  const filePath = await getBookPdfPath(session.userId, id);
  if (!book || !filePath) return new Response(JSON.stringify({ error: 'Book not found.' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  try {
    const bytes = await fs.readFile(filePath);
    const inline = new URL(request.url).searchParams.get('inline') === 'true';
    const contentType = getMimeTypeForBookFilename(book.storedFilename || book.originalFilename);
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
        'Content-Disposition': buildContentDisposition(inline, book.originalFilename || book.storedFilename || 'book.pdf'),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response(JSON.stringify({ error: 'The stored book file is unavailable.' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  }
}
