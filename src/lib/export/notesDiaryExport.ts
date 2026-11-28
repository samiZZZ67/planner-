import { db } from '@/lib/db';
import { formatEthiopianDate } from '@/lib/date/ethiopianCalendar';
import { deduplicateConflictMarkers } from '@/lib/sync/syncLogic';
import type { Day, DayDiaryPhoto, OfflineMediaItem } from '@/types';
import { buildPdfFromJpegPages, dataUrlToUint8Array, type PdfJpegPage } from './pdfBuilder';
import {
  escapeHtml,
  parseRichTextToLines,
  renderRichTextToSafeHtml,
  stripRichTextToPlain,
  type RichTextRun,
} from './richTextTokens';

export interface NotesReflectionSection {
  key: string;
  label: string;
  html: string;
}

export interface NotesExportDay {
  date: string;
  gregorianLabel: string;
  ethiopianLabel: string;
  quickNoteHtml: string;
  reflections: NotesReflectionSection[];
}

export interface DiaryExportPhoto {
  id: string;
  filename: string;
  primarySrc: string;
  fallbackDataUrl?: string;
  pending?: boolean;
}

export interface DiaryExportDay {
  date: string;
  gregorianLabel: string;
  ethiopianLabel: string;
  entryHtml: string;
  photos: DiaryExportPhoto[];
}

export interface ExportStatusProgress {
  message: string;
}

const REFLECTION_FIELDS: Array<{ key: keyof Day['review']; label: string }> = [
  { key: 'obstacles', label: 'What obstacles did I face today?' },
  { key: 'happened', label: 'What happened?' },
  { key: 'solved', label: 'How did I solve it?' },
  { key: 'betterTomorrow', label: 'What could I do better tomorrow?' },
  { key: 'worked', label: 'What worked today?' },
  { key: 'blocked', label: 'What blocked me?' },
  { key: 'change', label: 'What could change?' },
];

export function formatDayDateLabels(dateStr: string): {
  gregorianLabel: string;
  ethiopianLabel: string;
} {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) {
    return { gregorianLabel: dateStr, ethiopianLabel: '' };
  }
  const [year, month, day] = parts;
  const dt = new Date(Date.UTC(year, month - 1, day, 12));
  if (Number.isNaN(dt.getTime())) {
    return { gregorianLabel: dateStr, ethiopianLabel: '' };
  }

  const gregorianLabel = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(dt);

  let ethiopianLabel = '';
  try {
    ethiopianLabel = formatEthiopianDate(dateStr);
  } catch {
    ethiopianLabel = '';
  }

  return { gregorianLabel, ethiopianLabel };
}

/**
 * Extracts all non-deleted Notes & Daily Reflections sorted chronologically (oldest day first).
 * Keeps Diary entries and photos strictly excluded.
 */
export function extractChronologicalNotesDays(days: Day[]): NotesExportDay[] {
  const sorted = days
    .filter(d => !d.deleted && Boolean(d.date))
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  const results: NotesExportDay[] = [];

  for (const day of sorted) {
    const quickNoteHtml = deduplicateConflictMarkers(day.sheetData?.notes || '');
    const hasQuickNote = stripRichTextToPlain(quickNoteHtml).length > 0;

    const reflections: NotesReflectionSection[] = [];
    for (const field of REFLECTION_FIELDS) {
      const value = day.review?.[field.key] || '';
      if (stripRichTextToPlain(value).length > 0) {
        reflections.push({
          key: String(field.key),
          label: field.label,
          html: value,
        });
      }
    }

    if (!hasQuickNote && reflections.length === 0) continue;

    const { gregorianLabel, ethiopianLabel } = formatDayDateLabels(day.date);
    results.push({
      date: day.date,
      gregorianLabel,
      ethiopianLabel,
      quickNoteHtml: hasQuickNote ? quickNoteHtml : '',
      reflections,
    });
  }

  return results;
}

/**
 * Extracts all non-deleted Diary entries & photos sorted chronologically (oldest day first).
 * Keeps Notes & Daily Reflections strictly excluded.
 */
export function extractChronologicalDiaryDays(
  days: Day[],
  offlineMedia: OfflineMediaItem[]
): DiaryExportDay[] {
  const mediaById = new Map<string, OfflineMediaItem>();
  const mediaByOp = new Map<string, OfflineMediaItem>();
  const mediaByUrl = new Map<string, OfflineMediaItem>();

  for (const item of offlineMedia) {
    if (item.id) mediaById.set(item.id, item);
    if (item.operationId) mediaByOp.set(item.operationId, item);
    if (item.uploadedUrl) mediaByUrl.set(item.uploadedUrl, item);
  }

  const sorted = days
    .filter(d => !d.deleted && Boolean(d.date))
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date));

  const results: DiaryExportDay[] = [];

  for (const day of sorted) {
    const diary = day.sheetData?.diary;
    if (!diary) continue;

    const entryHtml = deduplicateConflictMarkers(diary.text || '');
    const hasText = stripRichTextToPlain(entryHtml).length > 0;

    const deletedIds = new Set(diary.deletedPhotoIds || []);
    const rawPhotos: DayDiaryPhoto[] = Array.isArray(diary.photos)
      ? diary.photos.filter(p => !deletedIds.has(p.id))
      : [];

    const resolvedPhotos: DiaryExportPhoto[] = rawPhotos.map(photo => {
      if (photo.url.startsWith('offline-media://')) {
        const mediaId = photo.url.slice('offline-media://'.length);
        const media = mediaById.get(mediaId) || (photo.operationId ? mediaByOp.get(photo.operationId) : undefined);
        return {
          id: photo.id,
          filename: photo.filename,
          primarySrc: media?.dataUrl || media?.uploadedUrl || '',
          fallbackDataUrl: media?.dataUrl,
          pending: Boolean(photo.pending ?? true),
        };
      }

      const cachedMedia =
        (photo.operationId ? mediaByOp.get(photo.operationId) : undefined) ||
        mediaByUrl.get(photo.url);

      return {
        id: photo.id,
        filename: photo.filename,
        primarySrc: photo.url,
        fallbackDataUrl: cachedMedia?.dataUrl,
        pending: Boolean(photo.pending),
      };
    });

    if (!hasText && resolvedPhotos.length === 0) continue;

    const { gregorianLabel, ethiopianLabel } = formatDayDateLabels(day.date);
    results.push({
      date: day.date,
      gregorianLabel,
      ethiopianLabel,
      entryHtml: hasText ? entryHtml : '',
      photos: resolvedPhotos,
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// Image resolution (CORS-safe + offline fallback)
// ---------------------------------------------------------------------------

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read image blob'));
    reader.readAsDataURL(blob);
  });
}

async function resolvePhotoDataUrl(photo: DiaryExportPhoto): Promise<string | null> {
  const candidates = [photo.primarySrc, photo.fallbackDataUrl].filter(
    (s): s is string => Boolean(s && s.trim())
  );

  for (const src of candidates) {
    if (src.startsWith('data:image/')) {
      return src;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const res = await fetch(src, { mode: 'cors', signal: controller.signal });
        if (res.ok) {
          const blob = await res.blob();
          if (blob.size > 0) {
            return await blobToDataUrl(blob);
          }
        }
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      // Fall back cleanly to cached local dataUrl when available
    }
  }

  return null;
}

interface LoadedPhotoBitmap {
  photo: DiaryExportPhoto;
  dataUrl: string | null;
  img: HTMLImageElement | null;
}

async function loadImageElementFromDataUrl(dataUrl: string): Promise<HTMLImageElement | null> {
  return await new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

async function resolveAllDiaryPhotos(
  days: DiaryExportDay[],
  onProgress?: (progress: ExportStatusProgress) => void
): Promise<Map<string, LoadedPhotoBitmap>> {
  const totalPhotos = days.reduce((acc, day) => acc + day.photos.length, 0);
  const resolved = new Map<string, LoadedPhotoBitmap>();
  let completed = 0;

  for (const day of days) {
    for (const photo of day.photos) {
      completed += 1;
      onProgress?.({
        message: totalPhotos > 0 ? `Loading diary photo ${completed} of ${totalPhotos}…` : 'Preparing diary…',
      });
      const dataUrl = await resolvePhotoDataUrl(photo);
      const img = dataUrl ? await loadImageElementFromDataUrl(dataUrl) : null;
      resolved.set(`${day.date}::${photo.id}`, { photo, dataUrl, img });
    }
  }

  return resolved;
}

// ---------------------------------------------------------------------------
// High-DPI A4 Canvas Pagination & PDF Renderer
// ---------------------------------------------------------------------------

const PAGE_W = 1240;
const PAGE_H = 1754;
const MARGIN_X = 78;
const HEADER_Y = 48;
const START_Y = 92;
const MAX_Y = PAGE_H - 86;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const FONT_SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

function createBlankPageCanvas(title: string, exportedDateLabel: string): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize canvas context for PDF rendering.');
  }

  // Clean paper background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  // Subtle top running header
  ctx.font = `700 18px ${FONT_SANS}`;
  ctx.fillStyle = '#2F472D';
  ctx.fillText(title, MARGIN_X, HEADER_Y);

  ctx.font = `500 16px ${FONT_SANS}`;
  ctx.fillStyle = '#6B7280';
  const dateW = ctx.measureText(exportedDateLabel).width;
  ctx.fillText(exportedDateLabel, PAGE_W - MARGIN_X - dateW, HEADER_Y);

  ctx.strokeStyle = '#DCE6DA';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X, HEADER_Y + 14);
  ctx.lineTo(PAGE_W - MARGIN_X, HEADER_Y + 14);
  ctx.stroke();

  return { canvas, ctx };
}

function finalizePageFooter(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, pageNumber: number): Promise<PdfJpegPage> {
  ctx.strokeStyle = '#E5EBE3';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(MARGIN_X, PAGE_H - 58);
  ctx.lineTo(PAGE_W - MARGIN_X, PAGE_H - 58);
  ctx.stroke();

  ctx.font = `600 16px ${FONT_SANS}`;
  ctx.fillStyle = '#525E53';
  const footerLeft = "Sam'Space Personal Archive";
  ctx.fillText(footerLeft, MARGIN_X, PAGE_H - 30);

  const pageLabel = `Page ${pageNumber}`;
  const labelW = ctx.measureText(pageLabel).width;
  ctx.fillText(pageLabel, PAGE_W - MARGIN_X - labelW, PAGE_H - 30);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) {
          reject(new Error('Failed to encode PDF page image.'));
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const jpegBytes = dataUrlToUint8Array(String(reader.result || ''));
            resolve({ widthPx: PAGE_W, heightPx: PAGE_H, jpegBytes });
          } catch (err) {
            reject(err);
          }
        };
        reader.onerror = () => reject(new Error('Failed reading encoded PDF page bytes.'));
        reader.readAsDataURL(blob);
      },
      'image/jpeg',
      0.86
    );
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function getRunFont(run: RichTextRun, fontSize: number): string {
  const family = run.code ? FONT_MONO : FONT_SANS;
  const weight = run.bold ? '700' : '400';
  const style = run.italic ? 'italic ' : '';
  return `${style}${weight} ${fontSize}px ${family}`;
}

interface PositionedSegment {
  run: RichTextRun;
  text: string;
  width: number;
}

function wrapRichParagraphs(
  ctx: CanvasRenderingContext2D,
  paragraphs: RichTextRun[][],
  maxWidth: number,
  fontSize: number
): PositionedSegment[][] {
  const wrappedLines: PositionedSegment[][] = [];

  for (const paraRuns of paragraphs) {
    if (paraRuns.length === 0) {
      wrappedLines.push([]);
      continue;
    }

    let currentLine: PositionedSegment[] = [];
    let lineWidth = 0;

    const pushLine = () => {
      wrappedLines.push(currentLine);
      currentLine = [];
      lineWidth = 0;
    };

    for (const run of paraRuns) {
      ctx.font = getRunFont(run, fontSize);
      // Split into alternating word and whitespace tokens for natural line breaks
      const tokens = run.text.match(/\S+|\s+/g) || [];
      for (const token of tokens) {
        const tokenWidth = ctx.measureText(token).width;

        if (lineWidth + tokenWidth <= maxWidth || currentLine.length === 0) {
          if (tokenWidth <= maxWidth) {
            currentLine.push({ run, text: token, width: tokenWidth });
            lineWidth += tokenWidth;
            continue;
          }
        }

        // Start a fresh line if whitespace-only token would overflow, skip leading spaces
        if (/^\s+$/.test(token)) {
          pushLine();
          continue;
        }

        if (lineWidth > 0 && lineWidth + tokenWidth > maxWidth && tokenWidth <= maxWidth) {
          pushLine();
          currentLine.push({ run, text: token, width: tokenWidth });
          lineWidth += tokenWidth;
          continue;
        }

        // Token wider than full line: break cleanly by character
        let chunk = '';
        let chunkWidth = 0;
        for (const ch of Array.from(token)) {
          const chW = ctx.measureText(ch).width;
          if (lineWidth + chunkWidth + chW > maxWidth && (currentLine.length > 0 || chunk.length > 0)) {
            if (chunk) {
              currentLine.push({ run, text: chunk, width: chunkWidth });
            }
            pushLine();
            chunk = ch;
            chunkWidth = chW;
          } else {
            chunk += ch;
            chunkWidth += chW;
          }
        }
        if (chunk) {
          currentLine.push({ run, text: chunk, width: chunkWidth });
          lineWidth += chunkWidth;
        }
      }
    }

    wrappedLines.push(currentLine);
  }

  return wrappedLines;
}

class CanvasPdfDocumentWriter {
  private pages: PdfJpegPage[] = [];
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private y = START_Y;
  private pageNum = 1;
  private readonly title: string;
  private readonly exportedDateLabel: string;

  constructor(title: string, exportedDateLabel: string) {
    this.title = title;
    this.exportedDateLabel = exportedDateLabel;
    const page = createBlankPageCanvas(title, exportedDateLabel);
    this.canvas = page.canvas;
    this.ctx = page.ctx;
  }

  async nextPage() {
    const encoded = await finalizePageFooter(this.canvas, this.ctx, this.pageNum);
    this.pages.push(encoded);
    this.pageNum += 1;
    const fresh = createBlankPageCanvas(this.title, this.exportedDateLabel);
    this.canvas = fresh.canvas;
    this.ctx = fresh.ctx;
    this.y = START_Y;
  }

  async ensureSpace(neededHeight: number) {
    if (this.y + neededHeight > MAX_Y && this.y > START_Y + 20) {
      await this.nextPage();
    }
  }

  async drawDocumentHero(heading: string, subtitle: string, totalDays: number) {
    drawRoundedRect(this.ctx, MARGIN_X, this.y, CONTENT_W, 118, 16);
    this.ctx.fillStyle = '#F2F6F1';
    this.ctx.fill();
    this.ctx.strokeStyle = '#C5D5C1';
    this.ctx.lineWidth = 2;
    this.ctx.stroke();

    this.ctx.font = `800 34px ${FONT_SANS}`;
    this.ctx.fillStyle = '#182019';
    this.ctx.fillText(heading, MARGIN_X + 26, this.y + 50);

    this.ctx.font = `500 20px ${FONT_SANS}`;
    this.ctx.fillStyle = '#3E593B';
    this.ctx.fillText(`${subtitle}  •  ${totalDays} chronological day${totalDays === 1 ? '' : 's'}`, MARGIN_X + 26, this.y + 88);

    this.y += 148;
  }

  async drawDayHeader(dateStr: string, gregorianLabel: string, ethiopianLabel: string, index: number) {
    await this.ensureSpace(140);

    const bannerH = ethiopianLabel ? 84 : 62;
    drawRoundedRect(this.ctx, MARGIN_X, this.y, CONTENT_W, bannerH, 12);
    this.ctx.fillStyle = '#E4ECE2';
    this.ctx.fill();
    this.ctx.strokeStyle = '#B8CCB4';
    this.ctx.lineWidth = 1.5;
    this.ctx.stroke();

    // Index badge on left
    this.ctx.fillStyle = '#2F472D';
    drawRoundedRect(this.ctx, MARGIN_X + 16, this.y + 16, 46, 30, 8);
    this.ctx.fill();
    this.ctx.font = `700 17px ${FONT_SANS}`;
    this.ctx.fillStyle = '#FFFFFF';
    const numStr = `#${index + 1}`;
    const numW = this.ctx.measureText(numStr).width;
    this.ctx.fillText(numStr, MARGIN_X + 16 + (46 - numW) / 2, this.y + 37);

    // Date heading
    this.ctx.font = `700 24px ${FONT_SANS}`;
    this.ctx.fillStyle = '#182019';
    this.ctx.fillText(`${gregorianLabel}  (${dateStr})`, MARGIN_X + 76, this.y + 40);

    if (ethiopianLabel) {
      this.ctx.font = `600 17px ${FONT_SANS}`;
      this.ctx.fillStyle = '#3E593B';
      this.ctx.fillText(ethiopianLabel, MARGIN_X + 76, this.y + 68);
    }

    this.y += bannerH + 20;
  }

  async drawSectionLabel(label: string) {
    await this.ensureSpace(74);
    this.ctx.font = `700 18px ${FONT_SANS}`;
    this.ctx.fillStyle = '#3E593B';
    this.ctx.fillText(label, MARGIN_X + 4, this.y + 20);
    this.y += 34;
  }

  async drawRichHtmlBlock(rawHtml: string, fontSize = 21, lineHeight = 33) {
    const paragraphs = parseRichTextToLines(rawHtml);
    if (paragraphs.length === 0) return;

    const wrapped = wrapRichParagraphs(this.ctx, paragraphs, CONTENT_W - 24, fontSize);
    const startX = MARGIN_X + 12;

    for (const line of wrapped) {
      if (this.y + lineHeight > MAX_Y) {
        await this.nextPage();
      }

      if (line.length === 0) {
        this.y += Math.round(lineHeight * 0.6);
        continue;
      }

      let cursorX = startX;
      const baselineY = this.y + fontSize;

      for (const seg of line) {
        this.ctx.font = getRunFont(seg.run, fontSize);
        const color = seg.run.color || '#182019';
        const isWhiteText = /^#fff(?:fff)?$/i.test(color.trim());
        const bgColor = seg.run.backgroundColor || (isWhiteText ? '#2F472D' : undefined);

        if (bgColor) {
          this.ctx.fillStyle = bgColor;
          this.ctx.fillRect(cursorX - 2, baselineY - fontSize + 2, seg.width + 4, fontSize + 5);
        }

        this.ctx.fillStyle = color;
        this.ctx.fillText(seg.text, cursorX, baselineY);

        if (seg.run.underline) {
          this.ctx.strokeStyle = color;
          this.ctx.lineWidth = 1.6;
          this.ctx.beginPath();
          this.ctx.moveTo(cursorX, baselineY + 4);
          this.ctx.lineTo(cursorX + seg.width, baselineY + 4);
          this.ctx.stroke();
        }

        if (seg.run.strike) {
          this.ctx.strokeStyle = color;
          this.ctx.lineWidth = 1.8;
          const strikeY = baselineY - Math.round(fontSize * 0.32);
          this.ctx.beginPath();
          this.ctx.moveTo(cursorX, strikeY);
          this.ctx.lineTo(cursorX + seg.width, strikeY);
          this.ctx.stroke();
        }

        cursorX += seg.width;
      }

      this.y += lineHeight;
    }

    this.y += 14;
  }

  async drawPhotoGrid(photos: LoadedPhotoBitmap[]) {
    if (photos.length === 0) return;

    await this.drawSectionLabel(`Attached Photos (${photos.length})`);

    // Arrange up to 2 photos per row cleanly sized so every photo keeps its exact aspect ratio
    const gap = 22;
    const singleMode = photos.length === 1;
    const cardW = singleMode ? Math.min(720, CONTENT_W) : Math.floor((CONTENT_W - gap) / 2);

    for (let i = 0; i < photos.length; i += singleMode ? 1 : 2) {
      const rowPhotos = singleMode ? [photos[i]] : photos.slice(i, i + 2);
      const maxImgH = singleMode ? 520 : 370;

      // Measure row height based on natural aspect ratios
      const heights = rowPhotos.map(item => {
        if (!item.img || !item.img.naturalWidth || !item.img.naturalHeight) return 150;
        const innerW = cardW - 20;
        const ratio = item.img.naturalHeight / item.img.naturalWidth;
        return Math.max(120, Math.min(maxImgH, Math.round(innerW * ratio)));
      });
      const rowImgH = Math.max(...heights);
      const cardH = rowImgH + 54;

      await this.ensureSpace(cardH + 16);

      rowPhotos.forEach((item, colIdx) => {
        const cardX = MARGIN_X + colIdx * (cardW + gap);
        const cardY = this.y;

        drawRoundedRect(this.ctx, cardX, cardY, cardW, cardH, 12);
        this.ctx.fillStyle = '#F8F6F0';
        this.ctx.fill();
        this.ctx.strokeStyle = '#C5D5C1';
        this.ctx.lineWidth = 1.5;
        this.ctx.stroke();

        const boxX = cardX + 10;
        const boxY = cardY + 10;
        const boxW = cardW - 20;
        const boxH = rowImgH;

        if (item.img && item.img.naturalWidth > 0 && item.img.naturalHeight > 0) {
          const scale = Math.min(boxW / item.img.naturalWidth, boxH / item.img.naturalHeight);
          const drawW = Math.round(item.img.naturalWidth * scale);
          const drawH = Math.round(item.img.naturalHeight * scale);
          const drawX = boxX + Math.round((boxW - drawW) / 2);
          const drawY = boxY + Math.round((boxH - drawH) / 2);

          this.ctx.fillStyle = '#FFFFFF';
          this.ctx.fillRect(boxX, boxY, boxW, boxH);
          this.ctx.drawImage(item.img, drawX, drawY, drawW, drawH);
        } else {
          this.ctx.fillStyle = '#E4ECE2';
          this.ctx.fillRect(boxX, boxY, boxW, boxH);
          this.ctx.font = `600 17px ${FONT_SANS}`;
          this.ctx.fillStyle = '#525E53';
          this.ctx.fillText('Photo unavailable offline', boxX + 18, boxY + Math.round(boxH / 2));
        }

        // Photo filename caption
        this.ctx.font = `600 15px ${FONT_SANS}`;
        this.ctx.fillStyle = '#3A463B';
        const caption = item.photo.filename.length > 48
          ? `${item.photo.filename.slice(0, 45)}...`
          : item.photo.filename;
        this.ctx.fillText(caption, cardX + 12, cardY + rowImgH + 36);
      });

      this.y += cardH + 18;
    }
  }

  async addDayDivider() {
    this.y += 14;
    if (this.y < MAX_Y - 40) {
      this.ctx.strokeStyle = '#E3EAE1';
      this.ctx.lineWidth = 1.5;
      this.ctx.beginPath();
      this.ctx.moveTo(MARGIN_X, this.y);
      this.ctx.lineTo(PAGE_W - MARGIN_X, this.y);
      this.ctx.stroke();
      this.y += 28;
    }
  }

  async buildBlob(): Promise<Blob> {
    const finalPage = await finalizePageFooter(this.canvas, this.ctx, this.pageNum);
    this.pages.push(finalPage);
    const pdfBytes = buildPdfFromJpegPages(this.pages);
    const buffer = pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer;
    return new Blob([buffer], { type: 'application/pdf' });
  }
}

export async function generateNotesPdfBlob(
  days: Day[],
  onProgress?: (progress: ExportStatusProgress) => void
): Promise<{ blob: Blob; dayCount: number; filename: string }> {
  const noteDays = extractChronologicalNotesDays(days);
  if (noteDays.length === 0) {
    throw new Error('No notes or daily reflections found to export.');
  }

  const todayStr = new Date().toISOString().split('T')[0];
  onProgress?.({ message: `Rendering ${noteDays.length} day${noteDays.length === 1 ? '' : 's'} of notes to PDF…` });

  const writer = new CanvasPdfDocumentWriter("Sam'Space · Notes & Reflections", `Exported ${todayStr}`);
  await writer.drawDocumentHero(
    'NOTES & DAILY REFLECTIONS',
    'Chronological Archive (Oldest to Newest)',
    noteDays.length
  );

  for (let i = 0; i < noteDays.length; i++) {
    const entry = noteDays[i];
    await writer.drawDayHeader(entry.date, entry.gregorianLabel, entry.ethiopianLabel, i);

    if (entry.quickNoteHtml) {
      await writer.drawSectionLabel('Quick Notes & Thoughts');
      await writer.drawRichHtmlBlock(entry.quickNoteHtml);
    }

    for (const ref of entry.reflections) {
      await writer.drawSectionLabel(`Reflection: ${ref.label}`);
      await writer.drawRichHtmlBlock(ref.html);
    }

    if (i < noteDays.length - 1) {
      await writer.addDayDivider();
    }
  }

  onProgress?.({ message: 'Finalizing Notes PDF…' });
  const blob = await writer.buildBlob();
  return {
    blob,
    dayCount: noteDays.length,
    filename: `samsspace-notes-${todayStr}.pdf`,
  };
}

export async function generateDiaryPdfBlob(
  days: Day[],
  offlineMedia: OfflineMediaItem[],
  onProgress?: (progress: ExportStatusProgress) => void
): Promise<{ blob: Blob; dayCount: number; photoCount: number; filename: string }> {
  const diaryDays = extractChronologicalDiaryDays(days, offlineMedia);
  if (diaryDays.length === 0) {
    throw new Error('No diary entries or photos found to export.');
  }

  const photoMap = await resolveAllDiaryPhotos(diaryDays, onProgress);
  const todayStr = new Date().toISOString().split('T')[0];
  const totalPhotos = diaryDays.reduce((acc, d) => acc + d.photos.length, 0);

  onProgress?.({ message: `Rendering ${diaryDays.length} diary day${diaryDays.length === 1 ? '' : 's'} to PDF…` });

  const writer = new CanvasPdfDocumentWriter("Sam'Space · Personal Diary", `Exported ${todayStr}`);
  await writer.drawDocumentHero(
    'PERSONAL DIARY ARCHIVE',
    `Chronological Entries & Photos (${totalPhotos} photo${totalPhotos === 1 ? '' : 's'})`,
    diaryDays.length
  );

  for (let i = 0; i < diaryDays.length; i++) {
    const entry = diaryDays[i];
    await writer.drawDayHeader(entry.date, entry.gregorianLabel, entry.ethiopianLabel, i);

    if (entry.entryHtml) {
      await writer.drawSectionLabel('Diary Entry');
      await writer.drawRichHtmlBlock(entry.entryHtml);
    }

    if (entry.photos.length > 0) {
      const bitmaps = entry.photos.map(
        photo => photoMap.get(`${entry.date}::${photo.id}`) || { photo, dataUrl: null, img: null }
      );
      await writer.drawPhotoGrid(bitmaps);
    }

    if (i < diaryDays.length - 1) {
      await writer.addDayDivider();
    }
  }

  onProgress?.({ message: 'Finalizing Diary PDF…' });
  const blob = await writer.buildBlob();
  return {
    blob,
    dayCount: diaryDays.length,
    photoCount: totalPhotos,
    filename: `samsspace-diary-${todayStr}.pdf`,
  };
}

// ---------------------------------------------------------------------------
// Isolated Printable HTML Generators (Notes-only & Diary-only)
// ---------------------------------------------------------------------------

const PRINT_STYLES = `
  @page { size: A4; margin: 15mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    color: #182019;
    background: #FFFFFF;
    line-height: 1.55;
    font-size: 13px;
  }
  .doc-hero {
    padding: 16px 20px;
    border-radius: 12px;
    background: #F2F6F1;
    border: 1.5px solid #C5D5C1;
    margin-bottom: 20px;
  }
  .doc-hero h1 {
    margin: 0;
    font-size: 20px;
    letter-spacing: 0.03em;
    color: #182019;
  }
  .doc-hero p {
    margin: 6px 0 0;
    font-size: 12px;
    color: #3E593B;
    font-weight: 600;
  }
  .day-block {
    margin-bottom: 22px;
    padding-bottom: 18px;
    border-bottom: 1px solid #E3EAE1;
  }
  .day-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 10px;
    background: #E4ECE2;
    border: 1px solid #B8CCB4;
    margin-bottom: 12px;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .day-header h2 {
    margin: 0;
    font-size: 14px;
    color: #182019;
  }
  .day-header span {
    font-size: 11px;
    font-weight: 600;
    color: #2F472D;
  }
  .sub-section {
    margin: 0 0 12px 6px;
  }
  .sub-label {
    font-size: 11px;
    font-weight: 700;
    color: #3E593B;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: 4px;
    break-after: avoid;
  }
  .rich-body {
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 13px;
    line-height: 1.65;
  }
  .photo-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin-top: 8px;
  }
  .photo-card {
    border: 1px solid #C5D5C1;
    border-radius: 10px;
    padding: 8px;
    background: #F8F6F0;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .photo-card img {
    display: block;
    width: 100%;
    max-height: 260px;
    object-fit: contain;
    background: #FFFFFF;
    border-radius: 6px;
  }
  .photo-caption {
    margin-top: 6px;
    font-size: 11px;
    color: #3A463B;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

export function buildNotesPrintHtml(days: Day[]): string {
  const noteDays = extractChronologicalNotesDays(days);
  if (noteDays.length === 0) {
    throw new Error('No notes or daily reflections found to print.');
  }

  const todayStr = new Date().toISOString().split('T')[0];
  const entriesHtml = noteDays
    .map((entry, idx) => {
      const quickHtml = entry.quickNoteHtml
        ? `<div class="sub-section"><div class="sub-label">Quick Notes &amp; Thoughts</div><div class="rich-body">${renderRichTextToSafeHtml(entry.quickNoteHtml)}</div></div>`
        : '';

      const reflectionHtml = entry.reflections
        .map(
          ref =>
            `<div class="sub-section"><div class="sub-label">${escapeHtml(ref.label)}</div><div class="rich-body">${renderRichTextToSafeHtml(ref.html)}</div></div>`
        )
        .join('');

      return `
        <article class="day-block">
          <header class="day-header">
            <h2>#${idx + 1} · ${escapeHtml(entry.gregorianLabel)} (${escapeHtml(entry.date)})</h2>
            ${entry.ethiopianLabel ? `<span>${escapeHtml(entry.ethiopianLabel)}</span>` : ''}
          </header>
          ${quickHtml}
          ${reflectionHtml}
        </article>
      `;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8" /><title>Sam'Space Notes (${escapeHtml(todayStr)})</title><style>${PRINT_STYLES}</style></head><body><section class="doc-hero"><h1>NOTES &amp; DAILY REFLECTIONS</h1><p>Chronological Archive · ${noteDays.length} day${noteDays.length === 1 ? '' : 's'} · Exported ${escapeHtml(todayStr)}</p></section>${entriesHtml}</body></html>`;
}

export function buildDiaryPrintHtml(
  days: Day[],
  offlineMedia: OfflineMediaItem[],
  resolvedDataUrls?: Map<string, string | null>
): string {
  const diaryDays = extractChronologicalDiaryDays(days, offlineMedia);
  if (diaryDays.length === 0) {
    throw new Error('No diary entries or photos found to print.');
  }

  const todayStr = new Date().toISOString().split('T')[0];
  const totalPhotos = diaryDays.reduce((acc, d) => acc + d.photos.length, 0);

  const entriesHtml = diaryDays
    .map((entry, idx) => {
      const bodyHtml = entry.entryHtml
        ? `<div class="sub-section"><div class="sub-label">Diary Entry</div><div class="rich-body">${renderRichTextToSafeHtml(entry.entryHtml)}</div></div>`
        : '';

      const photosHtml = entry.photos.length
        ? `<div class="sub-section"><div class="sub-label">Photos (${entry.photos.length})</div><div class="photo-grid">${entry.photos
            .map(photo => {
              const resolvedSrc =
                resolvedDataUrls?.get(`${entry.date}::${photo.id}`) ||
                photo.primarySrc ||
                photo.fallbackDataUrl ||
                '';
              const mediaEl = resolvedSrc
                ? `<img src="${escapeHtml(resolvedSrc)}" alt="${escapeHtml(photo.filename)}" />`
                : `<div style="padding:28px 10px;text-align:center;color:#525E53;background:#E4ECE2;border-radius:6px;font-size:11px;">Photo unavailable offline</div>`;
              return `<figure class="photo-card">${mediaEl}<figcaption class="photo-caption">${escapeHtml(photo.filename)}</figcaption></figure>`;
            })
            .join('')}</div></div>`
        : '';

      return `
        <article class="day-block">
          <header class="day-header">
            <h2>#${idx + 1} · ${escapeHtml(entry.gregorianLabel)} (${escapeHtml(entry.date)})</h2>
            ${entry.ethiopianLabel ? `<span>${escapeHtml(entry.ethiopianLabel)}</span>` : ''}
          </header>
          ${bodyHtml}
          ${photosHtml}
        </article>
      `;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8" /><title>Sam'Space Diary (${escapeHtml(todayStr)})</title><style>${PRINT_STYLES}</style></head><body><section class="doc-hero"><h1>PERSONAL DIARY ARCHIVE</h1><p>Chronological Entries &amp; Photos · ${diaryDays.length} day${diaryDays.length === 1 ? '' : 's'} · ${totalPhotos} photo${totalPhotos === 1 ? '' : 's'} · Exported ${escapeHtml(todayStr)}</p></section>${entriesHtml}</body></html>`;
}

// ---------------------------------------------------------------------------
// High-Level Browser Actions Called from SettingsScreen
// ---------------------------------------------------------------------------

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function printHtmlInIsolatedFrame(html: string): Promise<void> {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) iframe.remove();
    }, 1000);
  };

  try {
    const doc = iframe.contentDocument;
    if (!doc || !iframe.contentWindow) {
      throw new Error('Print preview frame could not be initialized.');
    }
    doc.open();
    doc.write(html);
    doc.close();

    // Wait for every image inside the print iframe to finish decoding
    const imgs = Array.from(doc.images || []);
    if (imgs.length > 0) {
      await Promise.all(
        imgs.map(
          img =>
            img.complete
              ? Promise.resolve()
              : new Promise<void>(resolve => {
                  const timer = setTimeout(resolve, 8000);
                  img.addEventListener('load', () => { clearTimeout(timer); resolve(); }, { once: true });
                  img.addEventListener('error', () => { clearTimeout(timer); resolve(); }, { once: true });
                })
        )
      );
    }

    const win = iframe.contentWindow;
    win.addEventListener('afterprint', cleanup, { once: true });
    win.focus();
    win.print();
    setTimeout(cleanup, 60000);
  } catch (err) {
    cleanup();
    throw err;
  }
}

export async function exportNotesAsPdf(
  onProgress?: (progress: ExportStatusProgress) => void
): Promise<{ dayCount: number; filename: string }> {
  const days = await db.days.toArray();
  const result = await generateNotesPdfBlob(days, onProgress);
  triggerBlobDownload(result.blob, result.filename);
  return { dayCount: result.dayCount, filename: result.filename };
}

export async function exportDiaryAsPdf(
  onProgress?: (progress: ExportStatusProgress) => void
): Promise<{ dayCount: number; photoCount: number; filename: string }> {
  const [days, media] = await Promise.all([db.days.toArray(), db.offlineMedia.toArray()]);
  const result = await generateDiaryPdfBlob(days, media, onProgress);
  triggerBlobDownload(result.blob, result.filename);
  return { dayCount: result.dayCount, photoCount: result.photoCount, filename: result.filename };
}

export async function printNotesChronological(): Promise<{ dayCount: number }> {
  const days = await db.days.toArray();
  const noteDays = extractChronologicalNotesDays(days);
  const html = buildNotesPrintHtml(days);
  await printHtmlInIsolatedFrame(html);
  return { dayCount: noteDays.length };
}

export async function printDiaryChronological(
  onProgress?: (progress: ExportStatusProgress) => void
): Promise<{ dayCount: number; photoCount: number }> {
  const [days, media] = await Promise.all([db.days.toArray(), db.offlineMedia.toArray()]);
  const diaryDays = extractChronologicalDiaryDays(days, media);
  const bitmaps = await resolveAllDiaryPhotos(diaryDays, onProgress);
  const urlMap = new Map<string, string | null>();
  bitmaps.forEach((value, key) => urlMap.set(key, value.dataUrl));

  const html = buildDiaryPrintHtml(days, media, urlMap);
  await printHtmlInIsolatedFrame(html);
  const photoCount = diaryDays.reduce((acc, d) => acc + d.photos.length, 0);
  return { dayCount: diaryDays.length, photoCount };
}
