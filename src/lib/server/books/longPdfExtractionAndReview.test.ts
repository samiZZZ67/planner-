import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookPageRecord, BookRecord } from '@/lib/books/types';

const execFileAsync = promisify(execFile);

let temporaryDirectory = '';
let previousBookDataDir: string | undefined;

// Generates a valid multi-page PDF document with selectable text on every page.
function generateMultiPagePdf(pagesText: string[]): Buffer {
  const pageCount = pagesText.length;
  const fontObjId = 3;
  const pageObjIds: number[] = [];
  const objects: { id: number; body: string | Buffer }[] = [];

  for (let i = 0; i < pageCount; i++) {
    const pageId = 4 + i * 2;
    const contentId = 5 + i * 2;
    pageObjIds.push(pageId);

    const text = pagesText[i];
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 24 150 Td (${escaped}) Tj ET`;

    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Resources << /Font << /F1 ${fontObjId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    });
    objects.push({
      id: contentId,
      body: Buffer.from(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`),
    });
  }

  const allObjects = [
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: `<< /Type /Pages /Kids [${pageObjIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>` },
    { id: 3, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' },
    ...objects,
  ].sort((a, b) => a.id - b.id);

  const pdfHeader = Buffer.from('%PDF-1.4\n', 'ascii');
  const offsets: number[] = [0];
  let currentOffset = pdfHeader.length;
  const chunks: Buffer[] = [pdfHeader];

  for (const obj of allObjects) {
    offsets.push(currentOffset);
    const header = Buffer.from(`${obj.id} 0 obj\n`, 'ascii');
    const footer = Buffer.from('\nendobj\n', 'ascii');
    const body = typeof obj.body === 'string' ? Buffer.from(obj.body, 'ascii') : obj.body;
    const combined = Buffer.concat([header, body, footer]);
    chunks.push(combined);
    currentOffset += combined.length;
  }

  const xrefOffset = currentOffset;
  let xref = `xref\n0 ${allObjects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= allObjects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${allObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  chunks.push(Buffer.from(xref + trailer, 'ascii'));
  return Buffer.concat(chunks);
}

afterEach(async () => {
  if (temporaryDirectory) await fs.rm(temporaryDirectory, { recursive: true, force: true });
  temporaryDirectory = '';
  if (previousBookDataDir === undefined) delete process.env.BOOK_DATA_DIR;
  else process.env.BOOK_DATA_DIR = previousBookDataDir;
  previousBookDataDir = undefined;
  vi.resetModules();
});

describe('Python Markdown PDF Extraction, Persistence, API Routes, and Reader Flow', () => {
  it('runs extract_order_pdf.py on a multi-page PDF with headings, body text, and an embedded image, producing book.md + images/', async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'np-md-rich-'));
    previousBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = temporaryDirectory;
    vi.resetModules();

    const store = await import('../books');
    const extractor = await import('./markdownExtractor');
    const py = await extractor.resolvePythonCommand();

    const now = Date.now();
    const book: BookRecord = {
      id: 'rich-md-book',
      userId: 'owner-rich',
      title: 'Systems Architecture',
      author: 'Author One',
      metadata: '',
      originalFilename: 'rich.pdf',
      storedFilename: 'rich-md-book.pdf',
      fileSize: 1024,
      startPage: 1,
      endPage: 2,
      durationDays: 2,
      startDate: '2026-01-01',
      studyMinutes: 30,
      postingTime: '08:00',
      timezone: 'UTC',
      currentPage: 1,
      status: 'draft',
      extractionStatus: 'pending',
      extractionMessage: '',
      createdAt: now,
      updatedAt: now,
    };

    const bookRoot = path.join(temporaryDirectory, 'books');
    await fs.mkdir(bookRoot, { recursive: true });
    const tmpPdfPath = path.join(temporaryDirectory, 'generated-rich.pdf');

    const genScript = `
import io, sys, pymupdf
from PIL import Image, ImageDraw
doc = pymupdf.open()
p1 = doc.new_page()
p1.insert_text((72, 72), "Chapter 1: Core Concepts", fontsize=20, fontname="helv")
p1.insert_text((72, 110), "This body paragraph explains Markdown structure preservation.", fontsize=11, fontname="helv")
img = Image.new("RGB", (160, 100), color=(30, 100, 190))
d = ImageDraw.Draw(img)
d.rectangle([15, 15, 145, 85], outline=(255, 255, 255), width=3)
buf = io.BytesIO()
img.save(buf, format="PNG")
p1.insert_image(pymupdf.Rect(72, 140, 232, 240), stream=buf.getvalue())
p2 = doc.new_page()
p2.insert_text((72, 72), "Chapter 2: Persistence", fontsize=20, fontname="helv")
p2.insert_text((72, 110), "Page two details.", fontsize=11, fontname="helv")
doc.save(sys.argv[1])
doc.close()
`;
    const scriptFile = path.join(temporaryDirectory, 'make_pdf.py');
    await fs.writeFile(scriptFile, genScript, 'utf8');
    await execFileAsync(py.bin, [...py.prefixArgs, scriptFile, tmpPdfPath], { windowsHide: true });
    const pdfBytes = await fs.readFile(tmpPdfPath);
    await store.saveBook(book, new Uint8Array(pdfBytes));
    const pdfPath = (await store.getBookPdfPath('owner-rich', book.id))!;

    const result = await extractor.runMarkdownPdfExtractor({
      bookId: book.id,
      filePath: pdfPath,
      startPage: 1,
      endPage: 2,
      ocrMode: 'none',
    });

    expect(result.totalPdfPages).toBe(2);
    expect(result.pages).toHaveLength(2);
    expect(result.markdown).toContain('<!-- page 1 -->');
    expect(result.markdown).toContain('# Chapter 1: Core Concepts');
    expect(result.markdown).toContain('This body paragraph explains Markdown structure preservation.');
    expect(result.markdown).toContain('# Chapter 2: Persistence');
    expect(result.markdown).toMatch(/!\[[^\]]*\]\(images\/[^)]+\)/);
    expect(result.assets.length).toBeGreaterThanOrEqual(1);

    await store.saveBookMarkdownExtraction(book, result);

    const savedMd = await store.getBookMarkdown('owner-rich', book.id);
    expect(savedMd?.markdown).toBe(result.markdown);
    expect(savedMd?.assetPaths.length).toBeGreaterThanOrEqual(1);

    const rangeMd = await store.getBookMarkdownRange('owner-rich', book.id, 2, 2);
    expect(rangeMd?.markdown).toContain('Chapter 2: Persistence');
    expect(rangeMd?.markdown).not.toContain('Chapter 1: Core Concepts');

    const asset = await store.getBookAsset('owner-rich', book.id, savedMd!.assetPaths[0]);
    expect(asset).not.toBeNull();
    expect(asset!.bytes.byteLength).toBeGreaterThan(20);

    // HTTP route check for /api/books/[id]/assets/[...assetPath]
    vi.doMock('@/lib/server/auth', () => ({
      getSessionUser: async () => ({ userId: 'owner-rich', email: 'rich@example.com' }),
    }));
    const { GET: assetGet } = await import('../../../app/api/books/[id]/assets/[...assetPath]/route');
    const segs = savedMd!.assetPaths[0].split('/');
    const assetRes = await assetGet(
      new Request(`http://localhost/api/books/${book.id}/assets/${savedMd!.assetPaths[0]}`),
      { params: Promise.resolve({ id: book.id, assetPath: segs }) },
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toContain('image/');
    expect((await assetRes.arrayBuffer()).byteLength).toBeGreaterThan(20);

    const traversalRes = await assetGet(
      new Request(`http://localhost/api/books/${book.id}/assets/..%2Frich-md-book.pdf`),
      { params: Promise.resolve({ id: book.id, assetPath: ['..', 'rich-md-book.pdf'] }) },
    );
    expect(traversalRes.status).toBe(404);

    // Path traversal must be rejected safely
    expect(await store.getBookAsset('owner-rich', book.id, '../rich-md-book.pdf')).toBeNull();
  }, 45_000);

  it('executes POST /api/books/[id]/extract -> GET /api/books/[id]/markdown -> GET /api/books/[id]/assets/[...assetPath]', async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'np-api-md-extract-'));
    previousBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = temporaryDirectory;
    vi.resetModules();

    vi.doMock('@/lib/server/auth', () => ({
      getSessionUser: async () => ({ userId: 'owner-md', email: 'md@example.com' }),
    }));

    const store = await import('../books');
    const { POST: extractPost, GET: extractGet } = await import('../../../app/api/books/[id]/extract/route');
    const { GET: markdownGet } = await import('../../../app/api/books/[id]/markdown/route');
    const { GET: pagesGet } = await import('../../../app/api/books/[id]/pages/route');

    const pageTexts = Array.from({ length: 5 }, (_, i) => `Page ${i + 1} selectable paragraph for Markdown pipeline test.`);
    const pdfBuffer = generateMultiPagePdf(pageTexts);

    const now = Date.now();
    const book: BookRecord = {
      id: 'api-md-book-5',
      userId: 'owner-md',
      title: 'Markdown API Pipeline',
      author: 'Author Two',
      metadata: '',
      originalFilename: 'md5.pdf',
      storedFilename: 'md5.pdf',
      fileSize: pdfBuffer.length,
      startPage: 1,
      endPage: 5,
      durationDays: 5,
      startDate: '2026-01-01',
      studyMinutes: 30,
      postingTime: '08:00',
      timezone: 'UTC',
      currentPage: 1,
      status: 'draft',
      extractionStatus: 'pending',
      extractionMessage: 'Pending',
      createdAt: now,
      updatedAt: now,
    };
    await store.saveBook(book, new Uint8Array(pdfBuffer));

    const reqExtract = new Request('http://localhost/api/books/api-md-book-5/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const resExtract = await extractPost(reqExtract, { params: Promise.resolve({ id: 'api-md-book-5' }) } as any);
    expect(resExtract.status).toBe(200);
    const extractData = await resExtract.json();
    expect(extractData.isComplete).toBe(true);
    expect(extractData.completedPages).toBe(5);
    expect(extractData.book.extractionStatus).toBe('completed');

    const resStatus = await extractGet(
      new Request('http://localhost/api/books/api-md-book-5/extract'),
      { params: Promise.resolve({ id: 'api-md-book-5' }) } as any,
    );
    expect(resStatus.status).toBe(200);
    const statusData = await resStatus.json();
    expect(statusData.hasMarkdown).toBe(true);

    const resMd = await markdownGet(
      new Request('http://localhost/api/books/api-md-book-5/markdown'),
      { params: Promise.resolve({ id: 'api-md-book-5' }) } as any,
    );
    expect(resMd.status).toBe(200);
    const mdData = await resMd.json();
    expect(mdData.markdown).toContain('Page 1 selectable paragraph');
    expect(mdData.markdown).toContain('Page 5 selectable paragraph');

    const resDownload = await markdownGet(
      new Request('http://localhost/api/books/api-md-book-5/markdown?download=true'),
      { params: Promise.resolve({ id: 'api-md-book-5' }) } as any,
    );
    expect(resDownload.status).toBe(200);
    expect(resDownload.headers.get('content-type')).toContain('text/markdown');
    expect(await resDownload.text()).toContain('<!-- page 1 -->');

    const resPages = await pagesGet(
      new Request('http://localhost/api/books/api-md-book-5/pages?from=1&to=5'),
      { params: Promise.resolve({ id: 'api-md-book-5' }) } as any,
    );
    expect(resPages.status).toBe(200);
    const pagesData = await resPages.json();
    expect(pagesData.pages).toHaveLength(5);
    expect(pagesData.pages[4].text).toContain('Page 5 selectable paragraph');
  }, 45_000);

  it('handles /api/books/[id]/pages summaryOnly and large ranges > 100 pages cleanly', async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'np-api-pages-'));
    previousBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = temporaryDirectory;
    vi.resetModules();

    vi.doMock('@/lib/server/auth', () => ({
      getSessionUser: async () => ({ userId: 'owner-api', email: 'owner@example.com' }),
    }));

    const store = await import('../books');
    const { GET: pagesGet } = await import('../../../app/api/books/[id]/pages/route');

    const now = Date.now();
    const book: BookRecord = {
      id: 'book-120-pages',
      userId: 'owner-api',
      title: '120 Page Book',
      author: 'Author',
      metadata: '',
      originalFilename: 'b120.pdf',
      storedFilename: 'b120.pdf',
      fileSize: 500,
      startPage: 1,
      endPage: 120,
      durationDays: 30,
      startDate: '2026-01-01',
      studyMinutes: 30,
      postingTime: '08:00',
      timezone: 'UTC',
      currentPage: 1,
      status: 'ready',
      extractionStatus: 'completed',
      extractionMessage: '',
      createdAt: now,
      updatedAt: now,
    };
    await store.saveBook(book, new Uint8Array([37, 80, 68, 70]));

    const pages: BookPageRecord[] = Array.from({ length: 120 }, (_, i) => ({
      bookId: book.id,
      pdfPage: i + 1,
      text: `Text of page ${i + 1}`,
      method: 'markdown',
      confidence: null,
      warnings: [],
      requiresReview: false,
      reviewedByUser: true,
      updatedAt: now,
    }));
    await store.saveBookPages(book, pages);

    const res1 = await pagesGet(
      new Request('http://localhost/api/books/book-120-pages/pages?from=1&to=120'),
      { params: Promise.resolve({ id: 'book-120-pages' }) } as any,
    );
    expect(res1.status).toBe(200);
    const data1 = await res1.json();
    expect(data1.pages).toHaveLength(100);

    const res2 = await pagesGet(
      new Request('http://localhost/api/books/book-120-pages/pages?from=1&to=120&all=true'),
      { params: Promise.resolve({ id: 'book-120-pages' }) } as any,
    );
    expect(res2.status).toBe(200);
    expect((await res2.json()).pages).toHaveLength(120);

    const res3 = await pagesGet(
      new Request('http://localhost/api/books/book-120-pages/pages?summaryOnly=true'),
      { params: Promise.resolve({ id: 'book-120-pages' }) } as any,
    );
    expect(res3.status).toBe(200);
    expect((await res3.json()).pages[0].text).toBe('');
  });

  it('generates concept-based reading plan directly from extracted Markdown pages', async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'np-plan-md-'));
    previousBookDataDir = process.env.BOOK_DATA_DIR;
    process.env.BOOK_DATA_DIR = temporaryDirectory;
    vi.resetModules();

    const { generateConceptReadingPlan } = await import('../readingPlan');
    const now = Date.now();
    const book: BookRecord = {
      id: 'plan-md-book',
      userId: 'planner-1',
      title: 'Markdown Plan Book',
      author: 'Author',
      metadata: '',
      originalFilename: 'p.pdf',
      storedFilename: 'p.pdf',
      fileSize: 100,
      startPage: 1,
      endPage: 3,
      durationDays: 3,
      startDate: '2026-01-01',
      studyMinutes: 30,
      postingTime: '08:00',
      timezone: 'UTC',
      currentPage: 1,
      status: 'draft',
      extractionStatus: 'completed',
      extractionMessage: 'Completed',
      createdAt: now,
      updatedAt: now,
    };

    const pages: BookPageRecord[] = [
      {
        bookId: book.id,
        pdfPage: 1,
        text: '# Chapter 1: First Principles\n\nArchitectural thinking defines core boundaries before coding details.',
        method: 'markdown',
        confidence: null,
        warnings: [],
        requiresReview: false,
        reviewedByUser: true,
        headings: ['Chapter 1: First Principles'],
        updatedAt: now,
      },
      {
        bookId: book.id,
        pdfPage: 2,
        text: '',
        method: 'empty',
        confidence: null,
        warnings: [],
        requiresReview: false,
        reviewedByUser: true,
        updatedAt: now,
      },
      {
        bookId: book.id,
        pdfPage: 3,
        text: '# Chapter 2: Component Cohesion\n\nComponent cohesion and coupling govern modular software boundaries.',
        method: 'markdown',
        confidence: null,
        warnings: [],
        requiresReview: false,
        reviewedByUser: true,
        headings: ['Chapter 2: Component Cohesion'],
        updatedAt: now,
      },
    ];

    const plan = await generateConceptReadingPlan({ book, pages });
    expect(plan.assignments.length).toBeGreaterThanOrEqual(1);
    expect(plan.assignments[0].startPdfPage).toBe(1);
    expect(plan.assignments[0].concepts[0].title).toContain('Chapter 1: First Principles');
    expect(plan.issues.some(iss => iss.includes('minimal text'))).toBe(true);
  });
});
