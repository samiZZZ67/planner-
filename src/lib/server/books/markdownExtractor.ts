import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { BookExtractionAsset, BookPageRecord } from '@/lib/books/types';
import { getBookFormatForFilename } from '@/lib/books/bookFileFormats';
import { countTextDocumentPages, extractTextDocumentToMarkdown } from './documentExtractor';

const execFileAsync = promisify(execFile);

export interface PythonCommand {
  bin: string;
  prefixArgs: string[];
}

export interface MarkdownExtractionOptions {
  bookId: string;
  filePath: string;
  startPage?: number;
  endPage?: number;
  ocrMode?: 'auto' | 'tesseract' | 'paddle' | 'none';
  ocrLang?: string;
  workers?: number;
  signal?: AbortSignal;
  onProgress?: (progress: {
    completedPages: number;
    totalPages: number;
    message: string;
  }) => Promise<void> | void;
}

export interface MarkdownExtractionResult {
  markdown: string;
  bookJson: Record<string, unknown>;
  manifest: Record<string, unknown>;
  assets: BookExtractionAsset[];
  pages: BookPageRecord[];
  totalPdfPages: number;
  pagesWithErrors: number[];
  extractedDir: string;
}

let cachedPythonKey: string | null = null;
let cachedPythonCmd: PythonCommand | null = null;

/** Clears cached Python binary resolution (used by automated tests). */
export function resetPythonResolutionCache(): void {
  cachedPythonKey = null;
  cachedPythonCmd = null;
}

function getCandidatePythonCommands(): PythonCommand[] {
  const candidates: PythonCommand[] = [];

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      for (const ver of ['Python312', 'Python313', 'Python311', 'Python310']) {
        candidates.push({
          bin: path.join(localAppData, 'Programs', 'Python', ver, 'python.exe'),
          prefixArgs: [],
        });
      }
    }
    candidates.push(
      { bin: 'py', prefixArgs: ['-3.12'] },
      { bin: 'py', prefixArgs: ['-3.11'] },
      { bin: 'py', prefixArgs: ['-3'] },
      { bin: 'python', prefixArgs: [] },
      { bin: 'python3', prefixArgs: [] },
    );
  } else {
    candidates.push(
      { bin: '/opt/venv/bin/python', prefixArgs: [] },
      { bin: 'python3', prefixArgs: [] },
      { bin: 'python', prefixArgs: [] },
    );
  }

  return candidates;
}

async function testPythonWithPyMuPdf(cmd: PythonCommand): Promise<boolean> {
  try {
    await execFileAsync(cmd.bin, [...cmd.prefixArgs, '-c', 'import pymupdf; print(pymupdf.__version__)'], {
      timeout: 15000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a Python interpreter that has `pymupdf` installed so `extract_order_pdf.py`
 * can run reliably regardless of system default Python version.
 */
export async function resolvePythonCommand(): Promise<PythonCommand> {
  const configured = (process.env.PYTHON_BIN || '').trim();
  const cacheKey = `${process.platform}:${configured}`;

  if (cachedPythonCmd && cachedPythonKey === cacheKey) {
    return cachedPythonCmd;
  }

  if (configured) {
    const cmd: PythonCommand = { bin: configured, prefixArgs: [] };
    if (await testPythonWithPyMuPdf(cmd)) {
      cachedPythonKey = cacheKey;
      cachedPythonCmd = cmd;
      return cmd;
    }
    throw new Error(
      `Configured PYTHON_BIN ("${configured}") cannot import pymupdf. Install dependencies with "pip install pymupdf pillow" for that interpreter.`,
    );
  }

  for (const candidate of getCandidatePythonCommands()) {
    if (await testPythonWithPyMuPdf(candidate)) {
      cachedPythonKey = cacheKey;
      cachedPythonCmd = candidate;
      return candidate;
    }
  }

  throw new Error(
    'No Python interpreter with PyMuPDF (pymupdf) was found to run extract_order_pdf.py. Install Python packages via "pip install pymupdf pillow" or set PYTHON_BIN.',
  );
}

/** Counts total pages in a PDF or supported book document format. */
export async function countPdfPages(filePath: string): Promise<number> {
  const format = getBookFormatForFilename(filePath);
  if (format === 'txt' || format === 'md' || format === 'html' || format === 'docx') {
    return countTextDocumentPages(filePath, format);
  }
  const py = await resolvePythonCommand();
  const script = [
    'import pymupdf, sys',
    'doc = pymupdf.open(sys.argv[1])',
    'if getattr(doc, "needs_pass", False) and not doc.authenticate(""):',
    '    doc.close()',
    '    raise SystemExit("Password-protected PDF requires an open password.")',
    'print(len(doc))',
    'doc.close()',
  ].join('\n');
  const { stdout } = await execFileAsync(py.bin, [...py.prefixArgs, '-c', script, filePath], {
    timeout: 30000,
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });
  const count = Number(String(stdout || '').trim());
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Unable to determine page count for "${path.basename(filePath)}".`);
  }
  return count;
}

/** Splits generated `book.md` into per-page Markdown sections keyed by 1-based PDF page number. */
export function splitBookMarkdownByPage(markdown: string): Map<number, string> {
  const pages = new Map<number, string>();
  const markerRegex = /^<!--\s*page\s+(\d+)\s*-->\s*$/gm;
  const matches = Array.from(markdown.matchAll(markerRegex));

  if (matches.length === 0) {
    const trimmed = markdown.trim();
    if (trimmed) pages.set(1, trimmed);
    return pages;
  }

  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i];
    const pageNum = Number(current[1]);
    const contentStart = (current.index ?? 0) + current[0].length;
    const contentEnd = i + 1 < matches.length ? (matches[i + 1].index ?? markdown.length) : markdown.length;
    const slice = markdown.slice(contentStart, contentEnd).trim();
    pages.set(pageNum, slice);
  }

  return pages;
}

function guessAssetMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

function extractInlineAssetPaths(markdown: string): string[] {
  const found = new Set<string>();
  const regex = /!\[[^\]]*\]\((images\/[^)\s]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    found.add(match[1]);
  }
  return Array.from(found);
}

/**
 * Executes `extract_order_pdf.py` as the single source of truth for PDF extraction
 * and returns verbatim generated Markdown, structured metadata, and extracted images.
 */
export async function runMarkdownPdfExtractor(
  options: MarkdownExtractionOptions,
): Promise<MarkdownExtractionResult> {
  const scriptPath = path.resolve(process.cwd(), 'extract_order_pdf.py');
  try {
    await fs.access(scriptPath);
  } catch {
    throw new Error(`Missing required PDF extractor script at ${scriptPath}.`);
  }

  try {
    await fs.access(options.filePath);
  } catch {
    throw new Error(`Uploaded book file is missing on disk at ${options.filePath}.`);
  }

  const format = getBookFormatForFilename(options.filePath);
  if (format === 'txt' || format === 'md' || format === 'html' || format === 'docx') {
    await options.onProgress?.({
      completedPages: 0,
      totalPages: Math.max(1, (options.endPage ?? 1) - (options.startPage ?? 1) + 1),
      message: `Converting ${format.toUpperCase()} document into paginated Markdown...`,
    });
    const textResult = await extractTextDocumentToMarkdown({
      bookId: options.bookId,
      filePath: options.filePath,
      format,
      startPage: options.startPage,
      endPage: options.endPage,
    });
    await options.onProgress?.({
      completedPages: textResult.pages.length,
      totalPages: textResult.pages.length,
      message: `Converted ${textResult.pages.length} page(s) of ${format.toUpperCase()} content into Markdown.`,
    });
    return textResult;
  }

  const py = await resolvePythonCommand();
  const totalPdfPages = await countPdfPages(options.filePath);

  const startPage = Math.max(1, Math.min(options.startPage ?? 1, totalPdfPages));
  const endPage = Math.max(startPage, Math.min(options.endPage ?? totalPdfPages, totalPdfPages));
  const rangeCount = endPage - startPage + 1;

  const bookRootDir = path.dirname(options.filePath);
  const extractedDir = path.join(bookRootDir, 'extracted');

  // Remove stale extracted artifacts from earlier runs before regenerating.
  await fs.rm(extractedDir, { recursive: true, force: true });
  await fs.mkdir(extractedDir, { recursive: true });

  await options.onProgress?.({
    completedPages: 0,
    totalPages: rangeCount,
    message: `Running Markdown extraction on PDF pages ${startPage}-${endPage}...`,
  });

  const args: string[] = [
    ...py.prefixArgs,
    scriptPath,
    options.filePath,
    '--out',
    extractedDir,
    '--pages',
    `${startPage}-${endPage}`,
    '--ocr',
    options.ocrMode || (process.env.PDF_OCR_MODE as 'auto' | 'tesseract' | 'paddle' | 'none') || 'auto',
    '--lang',
    options.ocrLang || process.env.PDF_OCR_LANGS || 'eng',
  ];

  const tesseractCmd = (process.env.TESSERACT_CMD || '').trim();
  if (tesseractCmd) {
    args.push('--tesseract-cmd', tesseractCmd);
  }

  const workersRaw = options.workers ?? Number(process.env.PDF_EXTRACT_WORKERS || 1);
  if (Number.isInteger(workersRaw) && workersRaw >= 1) {
    args.push('--workers', String(workersRaw));
  }

  const timeoutMs = Math.max(60_000, Number(process.env.PDF_EXTRACT_TIMEOUT_MS || 600_000));

  try {
    await execFileAsync(py.bin, args, {
      cwd: process.cwd(),
      timeout: timeoutMs,
      maxBuffer: 20 * 1024 * 1024,
      signal: options.signal,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
  } catch (err: unknown) {
    const error = err as Error & { stderr?: string; stdout?: string; code?: number | string };
    const detail = [error.stderr, error.stdout, error.message]
      .filter(Boolean)
      .map(s => String(s).trim())
      .find(Boolean) || 'Python extractor failed.';
    throw new Error(`extract_order_pdf.py failed: ${detail.slice(0, 1200)}`);
  }

  const mdPath = path.join(extractedDir, 'book.md');
  const jsonPath = path.join(extractedDir, 'book.json');
  const manifestPath = path.join(extractedDir, 'manifest.json');
  const imagesDir = path.join(extractedDir, 'images');

  const [markdownRaw, jsonRaw, manifestRaw] = await Promise.all([
    fs.readFile(mdPath, 'utf8'),
    fs.readFile(jsonPath, 'utf8').catch(() => '{}'),
    fs.readFile(manifestPath, 'utf8').catch(() => '{}'),
  ]);

  const markdown = markdownRaw.replace(/\r\n/g, '\n');
  const bookJson = JSON.parse(jsonRaw || '{}') as Record<string, unknown>;
  const manifest = JSON.parse(manifestRaw || '{}') as Record<string, unknown>;

  const assets: BookExtractionAsset[] = [];
  try {
    const entries = await fs.readdir(imagesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.join(imagesDir, entry.name);
      const data = await fs.readFile(full);
      assets.push({
        assetPath: `images/${entry.name}`,
        mimeType: guessAssetMimeType(entry.name),
        byteSize: data.byteLength,
        data,
      });
    }
  } catch {
    // No images directory created when PDF has zero figures/rasters
  }

  const pageMarkdownMap = splitBookMarkdownByPage(markdown);
  const jsonPages = Array.isArray((bookJson as { pages?: unknown[] }).pages)
    ? ((bookJson as { pages: Array<Record<string, unknown>> }).pages)
    : [];
  const jsonPageMap = new Map<number, Record<string, unknown>>();
  for (const jp of jsonPages) {
    const num = Number(jp.page);
    if (Number.isInteger(num)) jsonPageMap.set(num, jp);
  }

  const pagesWithErrors: number[] = Array.isArray((manifest as { pages_with_errors?: unknown[] }).pages_with_errors)
    ? ((manifest as { pages_with_errors: unknown[] }).pages_with_errors.map(Number).filter(Number.isInteger))
    : [];

  const now = Date.now();
  const pages: BookPageRecord[] = [];
  for (let pdfPage = startPage; pdfPage <= endPage; pdfPage += 1) {
    const pageMarkdown = (pageMarkdownMap.get(pdfPage) || '').trim();
    const jsonPage = jsonPageMap.get(pdfPage);
    const elements = Array.isArray(jsonPage?.elements) ? (jsonPage.elements as Array<Record<string, unknown>>) : [];

    const headings = elements
      .filter(el => el.role === 'heading' && typeof el.text === 'string' && el.text.trim())
      .map(el => String(el.text).trim());

    const assetPaths = Array.from(new Set([
      ...extractInlineAssetPaths(pageMarkdown),
      ...elements
        .map(el => (typeof el.file === 'string' ? el.file : ''))
        .filter(f => f.startsWith('images/')),
    ]));

    const pageErr = typeof jsonPage?.error === 'string' ? jsonPage.error : '';
    const hasOcrAnnotation = /> \*OCR \(conf/i.test(pageMarkdown) || elements.some(el => el.ocr != null);

    pages.push({
      bookId: options.bookId,
      pdfPage,
      text: pageMarkdown,
      charCount: pageMarkdown.length,
      method: pageMarkdown ? (hasOcrAnnotation ? 'hybrid' : 'markdown') : 'empty',
      confidence: null,
      warnings: pageErr ? [pageErr] : [],
      requiresReview: false,
      reviewedByUser: true,
      headings: headings.length ? headings : undefined,
      assetPaths: assetPaths.length ? assetPaths : undefined,
      updatedAt: now,
    });
  }

  await options.onProgress?.({
    completedPages: pages.length,
    totalPages: pages.length,
    message: `Extracted Markdown and ${assets.length} image asset(s) from ${pages.length} PDF page(s).`,
  });

  return {
    markdown,
    bookJson,
    manifest,
    assets,
    pages,
    totalPdfPages,
    pagesWithErrors,
    extractedDir,
  };
}
