import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { splitBookMarkdownByPage } from './markdownExtractor';
import type { BookPageRecord } from '@/lib/books/types';
import type { SupportedBookFormat } from '@/lib/books/bookFileFormats';

const DEFAULT_CHARS_PER_PAGE = 2200;

function decodeTextBuffer(raw: Buffer): string {
  if (raw.length >= 2) {
    if (raw[0] === 0xff && raw[1] === 0xfe) {
      return raw.subarray(2).toString('utf16le');
    }
    if (raw[0] === 0xfe && raw[1] === 0xff) {
      const swapped = Buffer.allocUnsafe(raw.length - 2);
      for (let i = 2; i + 1 < raw.length; i += 2) {
        swapped[i - 2] = raw[i + 1];
        swapped[i - 1] = raw[i];
      }
      return swapped.toString('utf16le');
    }
  }
  let text = raw.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text.replace(/\r\n/g, '\n');
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    });
}

function htmlToMarkdown(rawHtml: string): string {
  let html = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '');

  html = html
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl: string, inner: string) => {
      const clean = decodeXmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      return clean ? `\n\n${'#'.repeat(Number(lvl))} ${clean}\n\n` : '';
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => {
      const clean = decodeXmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      return clean ? `\n- ${clean}` : '';
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|blockquote|tr)>/gi, '\n\n')
    .replace(/<blockquote[^>]*>/gi, '\n> ')
    .replace(/<[^>]+>/g, ' ');

  return decodeXmlEntities(html)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extracts raw entries from a ZIP container using Node's built-in `zlib` so DOCX uploads
 * require zero external npm dependencies or Python packages.
 */
function readZipEntries(zipBuffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory record (`PK\x05\x06`) near end of archive
  const minPos = Math.max(0, zipBuffer.length - 65558);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minPos; i -= 1) {
    if (
      zipBuffer[i] === 0x50 &&
      zipBuffer[i + 1] === 0x4b &&
      zipBuffer[i + 2] === 0x05 &&
      zipBuffer[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Archive missing ZIP central directory.');
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  let cursor = centralDirOffset;

  for (let idx = 0; idx < totalEntries && cursor + 46 <= zipBuffer.length; idx += 1) {
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);
    const name = zipBuffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > zipBuffer.length) continue;
    if (zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.length) continue;

    const payload = zipBuffer.subarray(dataStart, dataEnd);
    if (compressionMethod === 0) {
      entries.set(name, Buffer.from(payload));
    } else if (compressionMethod === 8) {
      try {
        entries.set(name, zlib.inflateRawSync(payload));
      } catch {
        // Ignore individual corrupt zip entries
      }
    }
  }

  return entries;
}

function docxToMarkdown(docxBuffer: Buffer): string {
  const entries = readZipEntries(docxBuffer);
  const docXmlBuf = entries.get('word/document.xml');
  if (!docXmlBuf) {
    throw new Error('The DOCX archive does not contain word/document.xml.');
  }
  const xml = docXmlBuf.toString('utf8');
  const paragraphs: string[] = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let match: RegExpExecArray | null;

  while ((match = pRegex.exec(xml)) !== null) {
    const body = match[1];
    const styleMatch = /<w:pStyle[^>]*w:val="([^"]+)"/i.exec(body);
    const styleVal = styleMatch?.[1] || '';

    const textParts: string[] = [];
    const tokenRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/g;
    let tok: RegExpExecArray | null;
    while ((tok = tokenRegex.exec(body)) !== null) {
      if (tok[1] !== undefined) {
        textParts.push(decodeXmlEntities(tok[1]));
      } else if (tok[0].startsWith('<w:tab')) {
        textParts.push('  ');
      } else {
        textParts.push('\n');
      }
    }

    const line = textParts.join('').trim();
    if (!line) continue;

    const headingMatch = /Heading([1-6])/i.exec(styleVal) || /^Title$/i.exec(styleVal);
    if (headingMatch) {
      const level = headingMatch[1] ? Number(headingMatch[1]) : 1;
      paragraphs.push(`${'#'.repeat(Math.min(6, Math.max(1, level)))} ${line}`);
    } else if (/<w:numPr\b/.test(body)) {
      paragraphs.push(`- ${line}`);
    } else {
      paragraphs.push(line);
    }
  }

  return paragraphs.join('\n\n').trim();
}

export function paginateMarkdownText(fullMarkdown: string, charsPerPage = DEFAULT_CHARS_PER_PAGE): string[] {
  const trimmed = fullMarkdown.trim();
  if (!trimmed) return ['*(Empty document)*'];

  // Preserve pre-existing explicit `<!-- page N -->` markers when provided
  if (/^<!--\s*page\s+\d+\s*-->/m.test(trimmed)) {
    const existingMap = splitBookMarkdownByPage(trimmed);
    const maxPage = Math.max(...existingMap.keys());
    const ordered: string[] = [];
    for (let p = 1; p <= maxPage; p += 1) {
      ordered.push((existingMap.get(p) || '').trim() || `*(Page ${p})*`);
    }
    return ordered;
  }

  const blocks = trimmed.split(/\n{2,}/).map(b => b.trim()).filter(Boolean);
  const pages: string[] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const block of blocks) {
    if (block.length > charsPerPage * 1.5 && current.length === 0) {
      // Split giant blocks cleanly along line or sentence boundaries
      for (let offset = 0; offset < block.length; offset += charsPerPage) {
        pages.push(block.slice(offset, offset + charsPerPage).trim());
      }
      continue;
    }

    if (current.length > 0 && currentLen + block.length > charsPerPage) {
      pages.push(current.join('\n\n'));
      current = [];
      currentLen = 0;
    }

    current.push(block);
    currentLen += block.length + 2;
  }

  if (current.length > 0) {
    pages.push(current.join('\n\n'));
  }

  return pages.length ? pages : ['*(Empty document)*'];
}

export async function parseDocumentFileToMarkdownPages(
  filePath: string,
  format: SupportedBookFormat
): Promise<string[]> {
  const raw = await fs.readFile(filePath);
  let markdownBody = '';
  if (format === 'docx') {
    markdownBody = docxToMarkdown(raw);
  } else if (format === 'html') {
    markdownBody = htmlToMarkdown(decodeTextBuffer(raw));
  } else {
    markdownBody = decodeTextBuffer(raw);
  }
  return paginateMarkdownText(markdownBody);
}

export async function countTextDocumentPages(
  filePath: string,
  format: SupportedBookFormat
): Promise<number> {
  const pages = await parseDocumentFileToMarkdownPages(filePath, format);
  return Math.max(1, pages.length);
}

export async function extractTextDocumentToMarkdown(options: {
  bookId: string;
  filePath: string;
  format: SupportedBookFormat;
  startPage?: number;
  endPage?: number;
}) {
  const allPages = await parseDocumentFileToMarkdownPages(options.filePath, options.format);
  const totalPdfPages = Math.max(1, allPages.length);
  const startPage = Math.max(1, Math.min(options.startPage ?? 1, totalPdfPages));
  const endPage = Math.max(startPage, Math.min(options.endPage ?? totalPdfPages, totalPdfPages));

  const extractedDir = path.join(path.dirname(options.filePath), 'extracted');
  await fs.rm(extractedDir, { recursive: true, force: true });
  await fs.mkdir(extractedDir, { recursive: true });

  const now = Date.now();
  const markdownSections: string[] = [];
  const bookJsonPages: Array<Record<string, unknown>> = [];
  const pages: BookPageRecord[] = [];

  for (let p = startPage; p <= endPage; p += 1) {
    const content = (allPages[p - 1] || '').trim();
    markdownSections.push(`<!-- page ${p} -->\n\n${content}`.trim());

    const headings = content
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(l => /^#{1,4}\s+\S/.test(l))
      .map(l => l.replace(/^#{1,4}\s+/, '').trim());

    bookJsonPages.push({
      page: p,
      elements: content
        ? [
            {
              order: 1,
              type: 'text',
              role: headings.length ? 'heading' : 'body',
              text: content,
              md: content,
            },
          ]
        : [],
    });

    pages.push({
      bookId: options.bookId,
      pdfPage: p,
      text: content,
      charCount: content.length,
      method: content ? 'markdown' : 'empty',
      confidence: null,
      warnings: [],
      requiresReview: false,
      reviewedByUser: true,
      headings: headings.length ? headings : undefined,
      updatedAt: now,
    });
  }

  const markdown = markdownSections.join('\n\n') + '\n';
  const bookJson = { meta: { format: options.format, title: path.basename(options.filePath) }, pages: bookJsonPages };
  const manifest = {
    source: options.filePath,
    format: options.format,
    pages_processed: pages.length,
    pages_with_errors: [] as number[],
  };

  await Promise.all([
    fs.writeFile(path.join(extractedDir, 'book.md'), markdown, 'utf8'),
    fs.writeFile(path.join(extractedDir, 'book.json'), JSON.stringify(bookJson, null, 2), 'utf8'),
    fs.writeFile(path.join(extractedDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8'),
  ]);

  return {
    markdown,
    bookJson,
    manifest,
    assets: [],
    pages,
    totalPdfPages,
    pagesWithErrors: [],
    extractedDir,
  };
}
