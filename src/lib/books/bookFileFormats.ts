export type SupportedBookFormat =
  | 'pdf'
  | 'epub'
  | 'docx'
  | 'txt'
  | 'md'
  | 'html'
  | 'xps'
  | 'fb2'
  | 'cbz'
  | 'mobi';

export type BookExtractorKind = 'pymupdf' | 'text';

export interface DetectedBookFile {
  ok: true;
  format: SupportedBookFormat;
  ext: string;
  mimeType: string;
  extractor: BookExtractorKind;
  normalizedBytes: Uint8Array;
}

export interface RejectedBookFile {
  ok: false;
  error: string;
}

export type BookFileDetectionResult = DetectedBookFile | RejectedBookFile;

export const BOOK_UPLOAD_ACCEPT = [
  '.pdf',
  '.PDF',
  'application/pdf',
  'application/x-pdf',
  '.epub',
  'application/epub+zip',
  '.docx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt',
  'text/plain',
  '.md',
  '.markdown',
  'text/markdown',
  '.html',
  '.htm',
  'text/html',
  '.xps',
  '.oxps',
  '.fb2',
  '.cbz',
  '.mobi',
].join(',');

const PDF_SCAN_LIMIT = 4096;

const MIME_BY_FORMAT: Record<SupportedBookFormat, string> = {
  pdf: 'application/pdf',
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  xps: 'application/oxps',
  fb2: 'application/x-fictionbook+xml',
  cbz: 'application/vnd.comicbook+zip',
  mobi: 'application/x-mobipocket-ebook',
};

const EXT_BY_FORMAT: Record<SupportedBookFormat, string> = {
  pdf: 'pdf',
  epub: 'epub',
  docx: 'docx',
  txt: 'txt',
  md: 'md',
  html: 'html',
  xps: 'xps',
  fb2: 'fb2',
  cbz: 'cbz',
  mobi: 'mobi',
};

function findSubarrayOffset(haystack: Uint8Array, needle: number[]): number {
  const maxStart = haystack.length - needle.length;
  outer: for (let i = 0; i <= maxStart; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function looksBinaryExecutableOrMedia(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return true; // PE / EXE
  if (bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return true; // ELF
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true; // PNG
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true; // JPEG
  const probeLen = Math.min(bytes.length, 2048);
  let nulCount = 0;
  for (let i = 0; i < probeLen; i += 1) {
    if (bytes[i] === 0x00) nulCount += 1;
  }
  // Allow UTF-16 text which has alternating NULs if BOM is present, otherwise reject raw binary
  const hasUtf16Bom =
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
  return !hasUtf16Bom && nulCount > Math.max(2, probeLen * 0.05);
}

function extractExtension(filename: string): string {
  const clean = filename.trim().split(/[?#]/)[0];
  const lastDot = clean.lastIndexOf('.');
  if (lastDot < 0 || lastDot === clean.length - 1) return '';
  return clean.slice(lastDot + 1).toLowerCase();
}

export function getBookFormatForFilename(filename: string): SupportedBookFormat {
  const ext = extractExtension(filename);
  if (ext === 'epub') return 'epub';
  if (ext === 'docx') return 'docx';
  if (ext === 'txt' || ext === 'text' || ext === 'log') return 'txt';
  if (ext === 'md' || ext === 'markdown') return 'md';
  if (ext === 'html' || ext === 'htm' || ext === 'xhtml') return 'html';
  if (ext === 'xps' || ext === 'oxps') return 'xps';
  if (ext === 'fb2') return 'fb2';
  if (ext === 'cbz') return 'cbz';
  if (ext === 'mobi' || ext === 'azw' || ext === 'prc') return 'mobi';
  return 'pdf';
}

export function getMimeTypeForBookFilename(filename: string): string {
  return MIME_BY_FORMAT[getBookFormatForFilename(filename)];
}

/**
 * Detect and validate an uploaded book file across PDF variants (including BOM/header-offset
 * PDFs and relaxed MIME types) and common document formats (EPUB, DOCX, TXT, MD, HTML, XPS, FB2, CBZ, MOBI).
 */
export function detectBookFileFormat(
  filename: string,
  mimeType: string,
  bytes: Uint8Array
): BookFileDetectionResult {
  if (!bytes || bytes.length < 5) {
    return { ok: false, error: 'The uploaded file is empty or too short.' };
  }

  const ext = extractExtension(filename);
  const lowerMime = (mimeType || '').toLowerCase();

  // 1. PDF check: ISO 32000 allows `%PDF-` within the first 1024+ bytes; we scan up to 4096 bytes
  // so PDFs exported with BOMs, leading whitespace, or wrapper headers still upload cleanly.
  const pdfOffset = findSubarrayOffset(
    bytes.subarray(0, Math.min(bytes.length, PDF_SCAN_LIMIT)),
    [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-
  );
  if (pdfOffset >= 0) {
    const normalizedBytes = pdfOffset > 0 ? bytes.subarray(pdfOffset) : bytes;
    return {
      ok: true,
      format: 'pdf',
      ext: 'pdf',
      mimeType: MIME_BY_FORMAT.pdf,
      extractor: 'pymupdf',
      normalizedBytes,
    };
  }

  // Explicitly catch `.pdf` files missing the `%PDF-` signature rather than falling through
  if (ext === 'pdf' || lowerMime === 'application/pdf' || lowerMime === 'application/x-pdf') {
    return {
      ok: false,
      error: 'The selected file does not contain a valid %PDF- header. Check if the PDF is corrupted or try another format.',
    };
  }

  // 2. ZIP-backed formats: EPUB, DOCX, XPS, CBZ
  const isZip = hasZipSignature(bytes);
  const headerSliceAscii = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 512)));

  if (ext === 'epub' || lowerMime.includes('epub') || (isZip && headerSliceAscii.includes('application/epub+zip'))) {
    if (!isZip) return { ok: false, error: 'The EPUB file is incomplete or corrupted.' };
    return {
      ok: true,
      format: 'epub',
      ext: 'epub',
      mimeType: MIME_BY_FORMAT.epub,
      extractor: 'pymupdf',
      normalizedBytes: bytes,
    };
  }

  if (
    ext === 'docx' ||
    lowerMime.includes('wordprocessingml') ||
    (isZip && headerSliceAscii.includes('word/'))
  ) {
    if (!isZip) return { ok: false, error: 'The DOCX file is incomplete or corrupted.' };
    return {
      ok: true,
      format: 'docx',
      ext: 'docx',
      mimeType: MIME_BY_FORMAT.docx,
      extractor: 'text',
      normalizedBytes: bytes,
    };
  }

  if (ext === 'xps' || ext === 'oxps' || lowerMime.includes('oxps') || lowerMime.includes('ms-xpsdocument')) {
    if (!isZip) return { ok: false, error: 'The XPS file is incomplete or corrupted.' };
    return {
      ok: true,
      format: 'xps',
      ext: ext === 'oxps' ? 'oxps' : 'xps',
      mimeType: MIME_BY_FORMAT.xps,
      extractor: 'pymupdf',
      normalizedBytes: bytes,
    };
  }

  if (ext === 'cbz' || lowerMime.includes('comicbook')) {
    if (!isZip) return { ok: false, error: 'The CBZ archive is incomplete or corrupted.' };
    return {
      ok: true,
      format: 'cbz',
      ext: 'cbz',
      mimeType: MIME_BY_FORMAT.cbz,
      extractor: 'pymupdf',
      normalizedBytes: bytes,
    };
  }

  // 3. MOBI / AZW (PalmDOC magic "BOOKMOBI" at offset 60)
  const mobiHeader = bytes.length >= 68
    ? new TextDecoder('latin1').decode(bytes.subarray(60, 68))
    : '';
  if (ext === 'mobi' || ext === 'azw' || mobiHeader === 'BOOKMOBI') {
    return {
      ok: true,
      format: 'mobi',
      ext: 'mobi',
      mimeType: MIME_BY_FORMAT.mobi,
      extractor: 'pymupdf',
      normalizedBytes: bytes,
    };
  }

  // 4. FictionBook XML (.fb2)
  if (ext === 'fb2' || headerSliceAscii.includes('<FictionBook')) {
    if (looksBinaryExecutableOrMedia(bytes)) {
      return { ok: false, error: 'The FB2 file contains invalid binary data.' };
    }
    return {
      ok: true,
      format: 'fb2',
      ext: 'fb2',
      mimeType: MIME_BY_FORMAT.fb2,
      extractor: 'pymupdf',
      normalizedBytes: bytes,
    };
  }

  // 5. Text-based formats (.txt, .md, .markdown, .html, .htm)
  if (
    ext === 'md' ||
    ext === 'markdown' ||
    ext === 'txt' ||
    ext === 'text' ||
    ext === 'html' ||
    ext === 'htm' ||
    ext === 'xhtml' ||
    lowerMime.startsWith('text/plain') ||
    lowerMime.startsWith('text/markdown') ||
    lowerMime.startsWith('text/html')
  ) {
    if (looksBinaryExecutableOrMedia(bytes)) {
      return { ok: false, error: `The uploaded .${ext || 'text'} file is not readable text.` };
    }
    const format: SupportedBookFormat =
      ext === 'md' || ext === 'markdown' || lowerMime.includes('markdown')
        ? 'md'
        : ext === 'html' || ext === 'htm' || ext === 'xhtml' || lowerMime.includes('html')
        ? 'html'
        : 'txt';
    return {
      ok: true,
      format,
      ext: EXT_BY_FORMAT[format],
      mimeType: MIME_BY_FORMAT[format],
      extractor: 'text',
      normalizedBytes: bytes,
    };
  }

  return {
    ok: false,
    error: 'Unsupported book format. Choose a valid PDF, EPUB, DOCX, TXT, MD, HTML, XPS, FB2, CBZ, or MOBI file.',
  };
}
