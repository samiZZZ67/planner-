'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, BookOpen, CalendarClock, CheckCircle2, Clock3, Eye, FileText, FileUp, HelpCircle, LoaderCircle, Minus, Plus, Save, Send, Trash2, TriangleAlert, X } from 'lucide-react';
import { apiFetch } from '@/lib/api/apiClient';
import { db, enqueueSyncOperation } from '@/lib/db';
import { syncEngine } from '@/lib/sync/syncEngine';
import { notifyFeedback } from '@/lib/utils/actionFeedback';
import styles from './BookPlannerScreen.module.css';
import { BookAnalyticsModal } from './BookAnalyticsModal';
import { BookMarkdownModal } from './BookMarkdownModal';
import { FormattedMessage } from '@/components/Chat/FormattedMessage';
import { LiveBookDeliveryCountdown } from './LiveBookDeliveryCountdown';
import { describeScheduleRemaining } from '@/lib/date/bookDeliverySchedule';
import { BOOK_UPLOAD_ACCEPT } from '@/lib/books/bookFileFormats';
import { defaultPostingTimes, type BookAssignmentRecord, type BookLearningPackage, type BookPageRecord, type BookRecord } from '@/lib/books/types';

interface BookApiJsonResponse {
  book?: BookRecord;
  assignments?: BookAssignmentRecord[];
  rescheduledCount?: number;
  error?: string;
  [key: string]: unknown;
}

async function readResponseJsonSafe(response: Response): Promise<BookApiJsonResponse | null> {
  const raw = await response.text().catch(() => '');
  if (!raw) return null;
  try {
    return JSON.parse(raw) as BookApiJsonResponse;
  } catch {
    return null;
  }
}

function addLocalCalendarDays(dateStr: string, offsetDays: number): string {
  const safeBase = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : new Date().toLocaleDateString('en-CA');
  const dt = new Date(`${safeBase}T12:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + offsetDays);
  return dt.toISOString().slice(0, 10);
}

interface TotalSchedulerDraft {
  title: string;
  author: string;
  metadata: string;
  startPage: number;
  endPage: number;
  currentPage: number;
  startDate: string;
  durationDays: number;
  studyMinutes: number;
  sectionsPerDay: number;
  postingTime: string;
  postingTimes: string[];
  timezone: string;
  autoPublish: boolean;
  repartitionRemaining: boolean;
}

interface AssignmentDetail {
  book: { id?: string; title: string; author: string };
  assignment: BookAssignmentRecord;
  originalPages: BookPageRecord[];
  markdown?: string;
  missingPages?: number[];
  sourceFingerprint?: string;
}

function rewriteBookMarkdownAssets(markdown: string, bookId: string): string {
  const prefix = `/api/books/${encodeURIComponent(bookId)}/assets/`;
  return markdown.replace(/!\[([^\]]*)\]\((images\/[^)\s]+)\)/g, (_, alt: string, relPath: string) => {
    return `![${alt}](${prefix}${relPath})`;
  });
}

function SendNowButton({
  assignment,
  sending,
  onSend,
}: {
  assignment: BookAssignmentRecord;
  sending: boolean;
  onSend: () => void;
}) {
  const isDelivered = assignment.status === 'completed';
  return (
    <button
      type="button"
      className={`v-pill-btn ${isDelivered ? 'v-pill-btn-success' : 'v-pill-btn-accent'}`}
      disabled={sending}
      onClick={onSend}
      style={{
        padding: '7px 14px',
        minHeight: 34,
        fontSize: 12,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontWeight: 600,
        cursor: sending ? 'wait' : 'pointer',
      }}
      title={
        isDelivered
          ? 'Section already delivered to Telegram. Click to send again.'
          : 'Immediately dispatch this reading section to your Telegram channel regardless of scheduled time'
      }
    >
      {sending ? (
        <>
          <LoaderCircle size={14} style={{ animation: 'sams-action-spin .8s linear infinite' }} />
          <span>Sending to Telegram…</span>
        </>
      ) : isDelivered ? (
        <>
          <CheckCircle2 size={14} />
          <span>Sent to Telegram · Resend</span>
        </>
      ) : (
        <>
          <Send size={14} />
          <span>Send Now</span>
        </>
      )}
    </button>
  );
}

interface BookPlannerScreenProps {
  initialBookId?: string;
  initialAssignmentId?: string;
}

export function BookPlannerScreen({ initialBookId, initialAssignmentId }: BookPlannerScreenProps = {}) {
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgressLabel, setUploadProgressLabel] = useState('');
  const [selectedBookFile, setSelectedBookFile] = useState<{ name: string; size: number } | null>(null);
  const [generatingPlanBookId, setGeneratingPlanBookId] = useState<string | null>(null);
  const [loadingAssignmentsBookId, setLoadingAssignmentsBookId] = useState<string | null>(null);
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [startPage, setStartPage] = useState(1);
  const [endPage, setEndPage] = useState(30);
  const [currentPage, setCurrentPage] = useState(1);
  const [addPostingTime, setAddPostingTime] = useState('08:00');
  const [addTimezone, setAddTimezone] = useState('Africa/Addis_Ababa');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [sendingAssignmentId, setSendingAssignmentId] = useState<string | null>(null);
  const [assignmentsByBook, setAssignmentsByBook] = useState<Record<string, BookAssignmentRecord[]>>({});
  const [assignmentDetails, setAssignmentDetails] = useState<Record<string, AssignmentDetail>>({});
  const [learningPackages, setLearningPackages] = useState<Record<string, BookLearningPackage>>({});
  const [learningPackageLoadingId, setLearningPackageLoadingId] = useState<string | null>(null);
  const [collapsedBooks, setCollapsedBooks] = useState<Set<string>>(new Set());
  const [isAddBookExpanded, setIsAddBookExpanded] = useState(false);
  const [schedulerBookId, setSchedulerBookId] = useState<string | null>(null);
  const [schedulerDraft, setSchedulerDraft] = useState<TotalSchedulerDraft | null>(null);
  const [savingSchedulerBookId, setSavingSchedulerBookId] = useState<string | null>(null);
  const extractAbortRef = useRef<AbortController | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const [baModalBook, setBaModalBook] = useState<BookRecord | null>(null);
  const [baModalTab, setBaModalTab] = useState<'overview' | 'pages' | 'schedule' | 'quiz'>('overview');
  const [markdownModal, setMarkdownModal] = useState<{ book: BookRecord; fromPage?: number; toPage?: number } | null>(null);
  const initializedCollapsedBooksRef = useRef(false);
  const restoredAssignmentRef = useRef(false);

  const openBookAnalytics = useCallback(async (book: BookRecord, tab: 'overview' | 'pages' | 'schedule' | 'quiz' = 'overview') => {
    setBaModalBook(book);
    setBaModalTab(tab);
    if (!assignmentsByBook[book.id]) {
      try {
        const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/assignments`);
        const data = await response.json();
        if (response.ok && data.assignments) {
          setAssignmentsByBook(current => ({ ...current, [book.id]: data.assignments }));
        }
      } catch {}
    }
  }, [assignmentsByBook]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    notifyFeedback('success', msg);
  }, []);

  const showError = useCallback((msg: string) => {
    setError(msg);
    notifyFeedback('error', msg);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => () => {
    extractAbortRef.current?.abort();
    planAbortRef.current?.abort();
  }, []);

  function cancelExtraction() {
    if (extractAbortRef.current) {
      extractAbortRef.current.abort();
      extractAbortRef.current = null;
    }
    setProcessingId(null);
    showNotice('Markdown extraction cancelled by user.');
  }

  function cancelPlanGeneration() {
    if (planAbortRef.current) {
      planAbortRef.current.abort();
      planAbortRef.current = null;
    }
    setGeneratingPlanBookId(null);
    showNotice('Plan generation cancelled by user.');
  }

  const loadCachedBooks = useCallback(async () => {
    try {
      const [localBooks, tombstones, pendingDeletes] = await Promise.all([
        db.books.orderBy('updatedAt').reverse().toArray(),
        db.bookTombstones.toArray(),
        db.syncOps.where('kind').equals('book_delete').toArray(),
      ]);
      const deletedSet = new Set([
        ...tombstones.map(t => t.id),
        ...pendingDeletes.map(op => op.entityId),
      ]);
      const filtered = localBooks.filter(b => !deletedSet.has(b.id));
      if (filtered.length > 0 || deletedSet.size > 0) {
        setBooks(filtered);
        if (!initializedCollapsedBooksRef.current && filtered.length > 0) {
          setCollapsedBooks(new Set(filtered.filter(book => book.id !== initialBookId).map(book => book.id)));
          initializedCollapsedBooksRef.current = true;
        }
      }
      return filtered;
    } catch {
      return [];
    }
  }, [initialBookId]);

  const refresh = useCallback(async () => {
    try {
      await loadCachedBooks();
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setLoading(false);
        return;
      }

      // Ensure pending offline deletes & progress edits run BEFORE fetching server books
      await syncEngine.processPendingSyncOps();

      const response = await apiFetch('/api/books');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load books.');
      const serverBooks: BookRecord[] = data.books || [];
      const serverTombstones: Array<{ id: string; userId?: string; deletedAt: number }> = Array.isArray(data.tombstones)
        ? data.tombstones
        : (Array.isArray(data.deletedBookIds) ? data.deletedBookIds.map((id: string) => ({ id, deletedAt: Date.now() })) : []);

      let loadedBooks: BookRecord[] = [];
      await db.transaction('rw', [db.books, db.bookTombstones, db.syncOps], async () => {
        for (const tomb of serverTombstones) {
          await db.bookTombstones.put(tomb);
          await db.books.delete(tomb.id);
        }
        const pendingDeletes = new Set(
          (await db.syncOps.where('kind').equals('book_delete').toArray()).map(op => op.entityId)
        );
        const pendingUpdates = await db.syncOps.where('kind').equals('book_update').toArray();
        const pendingUpdateMap = new Map(pendingUpdates.map(op => [op.entityId, op]));
        const tombIds = new Set((await db.bookTombstones.toArray()).map(t => t.id));
        const serverIds = new Set(serverBooks.map(b => b.id));

        const existingLocal = await db.books.toArray();
        for (const lb of existingLocal) {
          if (tombIds.has(lb.id) || pendingDeletes.has(lb.id) || !serverIds.has(lb.id)) {
            await db.books.delete(lb.id);
          }
        }

        for (const sb of serverBooks) {
          if (tombIds.has(sb.id) || pendingDeletes.has(sb.id)) continue;
          const pendingUpd = pendingUpdateMap.get(sb.id);
          const merged = pendingUpd && pendingUpd.updatedAt >= (sb.updatedAt || 0)
            ? { ...sb, ...pendingUpd.payload, updatedAt: pendingUpd.updatedAt }
            : sb;
          await db.books.put(merged);
          loadedBooks.push(merged);
        }
      });

      loadedBooks = loadedBooks.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      setBooks(loadedBooks);
      if (!initializedCollapsedBooksRef.current) {
        setCollapsedBooks(new Set(loadedBooks.filter(book => book.id !== initialBookId).map(book => book.id)));
        initializedCollapsedBooksRef.current = true;
      }
      // Fetch assignments for all loaded books so schedules resolve immediately and stay separated
      for (const b of loadedBooks) {
        void apiFetch(`/api/books/${encodeURIComponent(b.id)}/assignments`)
          .then(res => res.json())
          .then(aData => {
            if (aData.assignments) {
              setAssignmentsByBook(current => ({ ...current, [b.id]: aData.assignments }));
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      const cached = await loadCachedBooks();
      if (cached.length === 0) {
        setError(err instanceof Error ? err.message : 'Could not load books.');
      }
    } finally {
      setLoading(false);
    }
  }, [initialBookId, loadCachedBooks]);

  useEffect(() => {
    void refresh();
    const unsubRemote = syncEngine.subscribeRemoteChanges(() => {
      void loadCachedBooks();
    });
    const onOnline = () => { void refresh(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      unsubRemote();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }, [refresh, loadCachedBooks]);
  useEffect(() => {
    if (!initialBookId) return;
    setCollapsedBooks(current => {
      const next = new Set(current);
      next.delete(initialBookId);
      return next;
    });
  }, [initialBookId]);
  const automationPending = books.some(book => book.autoPublish !== false && (book.automationStatus === 'queued' || book.automationStatus === 'processing' || (!book.automationStatus && book.extractionStatus !== 'completed')));
  useEffect(() => {
    if (!automationPending) return;
    const timer = window.setInterval(() => { void refresh(); }, 5000);
    return () => window.clearInterval(timer);
  }, [automationPending, refresh]);
  useEffect(() => {
    if (!processingId) return;
    const timer = window.setInterval(() => { void refresh(); }, 2000);
    return () => window.clearInterval(timer);
  }, [processingId, refresh]);

  async function extractBook(book: BookRecord, options: { openReaderOnComplete?: boolean; force?: boolean } = {}) {
    if (extractAbortRef.current) {
      extractAbortRef.current.abort();
    }
    const controller = new AbortController();
    extractAbortRef.current = controller;
    setError('');
    setNotice('');
    setProcessingId(book.id);
    try {
      setBooks(current => current.map(item => item.id === book.id ? {
        ...item,
        status: 'processing',
        extractionStatus: 'processing',
        extractionMessage: 'Generating Markdown and extracting images via extract_order_pdf.py...',
      } : item));

      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: Boolean(options.force ?? true) }),
        signal: controller.signal,
      });
      const data = await readResponseJsonSafe(response);
      if (!response.ok || !data?.book) {
        throw new Error(data?.error || `Markdown extraction failed (HTTP ${response.status}).`);
      }

      const currentBook = data.book as BookRecord;
      setBooks(current => current.map(item => item.id === book.id ? currentBook : item));
      setBaModalBook(current => current && current.id === book.id ? currentBook : current);
      showNotice(currentBook.extractionMessage || 'Markdown extraction complete.');
      if (options.openReaderOnComplete) {
        setMarkdownModal({ book: currentBook });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        showNotice('Markdown extraction cancelled.');
      } else {
        showError(err instanceof Error ? err.message : 'Markdown extraction failed.');
      }
      await refresh();
    } finally {
      if (extractAbortRef.current === controller) {
        extractAbortRef.current = null;
        setProcessingId(null);
      }
    }
  }

  async function loadAssignments(book: BookRecord) {
    setError('');
    setLoadingAssignmentsBookId(book.id);
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/assignments`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load the plan.');
      setAssignmentsByBook(current => ({ ...current, [book.id]: data.assignments || [] }));
      showNotice(`Loaded plan with ${data.assignments?.length || 0} assignments.`);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not load the plan.');
    } finally {
      setLoadingAssignmentsBookId(null);
    }
  }

  async function generatePlan(book: BookRecord) {
    if (planAbortRef.current) {
      planAbortRef.current.abort();
    }
    const controller = new AbortController();
    planAbortRef.current = controller;
    setError('');
    setNotice('');
    setGeneratingPlanBookId(book.id);
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/assignments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Reading plan generation failed.');
      setAssignmentsByBook(current => ({ ...current, [book.id]: data.assignments || [] }));
      showNotice(`Draft plan created with ${data.assignments.length} reading assignments using ${data.model} via ${data.provider}.`);
      if (data.issues?.length) showError(data.issues.join(' '));
      await refresh();
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        showNotice('Reading plan generation cancelled.');
      } else {
        showError(err instanceof Error ? err.message : 'Reading plan generation failed.');
      }
    } finally {
      if (planAbortRef.current === controller) {
        planAbortRef.current = null;
        setGeneratingPlanBookId(null);
      }
    }
  }

  async function openAssignment(book: BookRecord, assignment: BookAssignmentRecord) {
    setError('');
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/assignments/${encodeURIComponent(assignment.id)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load this assignment.');
      const detail = data as AssignmentDetail;
      setAssignmentDetails(current => ({ ...current, [assignment.id]: detail }));
      if (detail.assignment.learningPackage) setLearningPackages(current => ({ ...current, [assignment.id]: detail.assignment.learningPackage! }));
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not load this assignment.');
    }
  }

  useEffect(() => {
    if (restoredAssignmentRef.current || !initialAssignmentId) return;
    const sourceBookId = initialBookId || Object.keys(assignmentsByBook).find(bookId =>
      assignmentsByBook[bookId]?.some(item => item.id === initialAssignmentId)
    );
    if (!sourceBookId) return;
    const book = books.find(item => item.id === sourceBookId);
    const assignment = assignmentsByBook[sourceBookId]?.find(item => item.id === initialAssignmentId);
    if (!book || !assignment) return;
    restoredAssignmentRef.current = true;
    void openAssignment(book, assignment);
  }, [books, assignmentsByBook, initialBookId, initialAssignmentId]);

  async function loadLearningPackage(book: BookRecord, assignment: BookAssignmentRecord) {
    setError('');
    setLearningPackageLoadingId(assignment.id);
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/assignments/${encodeURIComponent(assignment.id)}/learning-package`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not prepare the study unit.');
      setLearningPackages(current => ({ ...current, [assignment.id]: data.learningPackage }));
      showNotice(`Study unit for Day ${assignment.dayNumber} is ready.`);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not prepare the study unit.');
    } finally {
      setLearningPackageLoadingId(null);
    }
  }

  function openFullBookReader(book: BookRecord) {
    setMarkdownModal({ book });
  }

  function updateAssignmentState(bookId: string, assignment: BookAssignmentRecord) {
    setAssignmentsByBook(current => ({ ...current, [bookId]: (current[bookId] || []).map(item => item.id === assignment.id ? assignment : item) }));
    setAssignmentDetails(current => current[assignment.id] ? { ...current, [assignment.id]: { ...current[assignment.id], assignment } } : current);
  }

  async function sendAssignmentNow(book: BookRecord, assignment: BookAssignmentRecord) {
    if (sendingAssignmentId !== null) return;
    setSendingAssignmentId(assignment.id);
    setError('');
    setNotice('');
    try {
      const endpoint = `/api/books/${encodeURIComponent(book.id)}/assignments/${encodeURIComponent(assignment.id)}/publish`;
      const sendNow = (forceRetryBlockedDelivery = false) => apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sendNow: true, override: true, forceRetryBlockedDelivery }),
      });
      let response = await sendNow();
      let data = await response.json();

      const deliveryMayHavePartiallySent = data.delivery?.status === 'uncertain'
        || (data.delivery?.status === 'failed' && !data.delivery?.safeToRetry);
      if (!response.ok && deliveryMayHavePartiallySent) {
        const confirmed = window.confirm(
          'The previous Telegram attempt may have sent the current message part without confirmation. Retrying resumes from that part: earlier confirmed parts are skipped, but this part may appear twice. Continue?'
        );
        if (!confirmed) {
          showNotice('No retry was sent. The delivery remains marked uncertain; check Telegram before trying again.');
          return;
        }
        response = await sendNow(true);
        data = await response.json();
      }

      if (!response.ok) throw new Error(data.error || 'Could not send this section to Telegram.');

      updateAssignmentState(book.id, {
        ...assignment,
        status: 'completed',
        deliveryState: 'delivered',
        deliveryStatus: 'sent',
        deliveredAt: Date.now(),
        nextRetryAt: null,
        deliveryUncertain: false,
        lastDeliveryError: undefined,
        telegramMessageIds: data.delivery?.telegramMessageIds || assignment.telegramMessageIds,
      });
      if (data.book) {
        setBooks(current => current.map(item => item.id === book.id ? data.book : item));
        setBaModalBook(current => current && current.id === book.id ? data.book : current);
      }
      const channel = data.channel || data.delivery?.channel || 'Telegram channel';
      const msgIds = data.delivery?.telegramMessageIds?.length
        ? ` (Telegram message ID: ${data.delivery.telegramMessageIds.join(', ')})`
        : '';
      showNotice(`🚀 Sent Day ${assignment.dayNumber} section to ${channel}! Original schedule remains unchanged.${msgIds}`);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not send this section to Telegram.');
    } finally {
      setSendingAssignmentId(null);
    }
  }

  async function handleUpload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setError('');
    setNotice('');
    setIsUploading(true);
    setUploadProgressLabel('');

    let createdUploadId = '';
    try {
      const form = new FormData(formElement);
      const selected = form.get('pdf');
      const file = selected instanceof File ? selected : null;
      if (!file || file.size < 5) {
        throw new Error('Choose a valid PDF or book file before uploading.');
      }

      const safeStart = Math.max(1, startPage);
      const safeEnd = Math.max(safeStart, endPage);
      const safeCurrent = Math.max(safeStart, Math.min(safeEnd, currentPage));
      const cleanTitle = String(form.get('title') || '').trim() || file.name.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim();
      const cleanAuthor = String(form.get('author') || '').trim() || 'Unknown Author';
      const cleanMetadata = String(form.get('metadata') || '').trim();
      const cleanDuration = Number(form.get('durationDays') || 30);
      const cleanStartDate = String(form.get('startDate') || new Date().toLocaleDateString('en-CA'));
      const cleanStudyMinutes = Number(form.get('studyMinutes') || 60);
      const cleanPostingTime = String(form.get('postingTime') || addPostingTime || '08:00');
      const cleanTimezone = String(form.get('timezone') || addTimezone || 'Africa/Addis_Ababa');

      let response: Response;
      const chunkThresholdBytes = 3 * 1024 * 1024;
      const chunkSizeBytes = 3 * 1024 * 1024;

      if (file.size > chunkThresholdBytes) {
        createdUploadId = (typeof globalThis.crypto?.randomUUID === 'function'
          ? globalThis.crypto.randomUUID()
          : `up_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
        ).replace(/[^A-Za-z0-9_-]/g, '');

        const totalChunks = Math.ceil(file.size / chunkSizeBytes);
        for (let idx = 0; idx < totalChunks; idx += 1) {
          const pct = Math.round(((idx + 1) / totalChunks) * 100);
          setUploadProgressLabel(`Uploading part ${idx + 1}/${totalChunks} (${pct}%)…`);
          const slice = file.slice(idx * chunkSizeBytes, Math.min(file.size, (idx + 1) * chunkSizeBytes));
          const chunkRes = await apiFetch(
            `/api/books/upload-chunk?uploadId=${encodeURIComponent(createdUploadId)}&chunkIndex=${idx}&totalChunks=${totalChunks}`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/octet-stream',
              },
              body: slice,
            }
          );
          const chunkData = await readResponseJsonSafe(chunkRes);
          if (!chunkRes.ok) {
            throw new Error(chunkData?.error || `Failed uploading chunk ${idx + 1}/${totalChunks} (HTTP ${chunkRes.status}).`);
          }
        }

        setUploadProgressLabel('Finalizing & saving book…');
        response = await apiFetch('/api/books', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            stagedUploadId: createdUploadId,
            totalChunks,
            originalFilename: file.name,
            mimeType: file.type,
            title: cleanTitle,
            author: cleanAuthor,
            metadata: cleanMetadata,
            startPage: safeStart,
            endPage: safeEnd,
            currentPage: safeCurrent,
            durationDays: cleanDuration,
            startDate: cleanStartDate,
            studyMinutes: cleanStudyMinutes,
            postingTime: cleanPostingTime,
            timezone: cleanTimezone,
          }),
        });
      } else {
        setUploadProgressLabel('Saving book…');
        form.set('title', cleanTitle);
        form.set('author', cleanAuthor);
        form.set('startPage', String(safeStart));
        form.set('endPage', String(safeEnd));
        form.set('currentPage', String(safeCurrent));
        response = await apiFetch('/api/books', { method: 'POST', body: form });
      }

      const data = await readResponseJsonSafe(response);
      if (!response.ok || !data?.book) {
        const statusMsg = response.status === 413
          ? 'This file exceeds the server upload size limit (max 100 MB).'
          : `Could not upload this file (HTTP ${response.status}).`;
        throw new Error(data?.error || statusMsg);
      }
      createdUploadId = '';
      const uploadedBook = data.book as BookRecord;
      setBooks(current => [uploadedBook, ...current]);
      setCollapsedBooks(current => { const next = new Set(current); next.delete(uploadedBook.id); return next; });
      showNotice(`Book saved (${uploadedBook.startPage}–${uploadedBook.endPage} pp.). Extracting Markdown document...`);
      formElement.reset();
      setSelectedBookFile(null);
      setStartPage(1);
      setEndPage(30);
      setCurrentPage(1);
      void extractBook(uploadedBook, { openReaderOnComplete: true, force: true });
    } catch (err) {
      if (createdUploadId) {
        void apiFetch(`/api/books/upload-chunk?uploadId=${encodeURIComponent(createdUploadId)}`, { method: 'DELETE' }).catch(() => undefined);
      }
      showError(err instanceof Error ? err.message : 'Could not save this book.');
    } finally {
      setIsUploading(false);
      setUploadProgressLabel('');
    }
  }

  function beginTotalScheduler(book: BookRecord) {
    const sectionsCount = Math.max(1, Math.min(6, book.sectionsPerDay || 1));
    const baseTimes = book.postingTimes && book.postingTimes.length >= sectionsCount
      ? book.postingTimes.slice(0, sectionsCount)
      : defaultPostingTimes(sectionsCount, book.postingTime);
    setSchedulerBookId(book.id);
    setSchedulerDraft({
      title: book.title,
      author: book.author,
      metadata: book.metadata || '',
      startPage: book.startPage,
      endPage: book.endPage,
      currentPage: book.currentPage,
      startDate: book.startDate || new Date().toLocaleDateString('en-CA'),
      durationDays: book.durationDays || 30,
      studyMinutes: book.studyMinutes || 60,
      sectionsPerDay: sectionsCount,
      postingTime: baseTimes[0] || book.postingTime || '08:00',
      postingTimes: baseTimes,
      timezone: book.timezone || 'Africa/Addis_Ababa',
      autoPublish: book.autoPublish !== false,
      repartitionRemaining: false,
    });
  }

  async function saveTotalBookSchedule(book: BookRecord) {
    if (!schedulerDraft || savingSchedulerBookId) return;
    setError('');
    setNotice('');
    setSavingSchedulerBookId(book.id);

    const safeStartPage = Math.max(1, Math.floor(schedulerDraft.startPage || 1));
    const safeEndPage = Math.max(safeStartPage, Math.floor(schedulerDraft.endPage || safeStartPage));
    const safeCurrentPage = Math.max(safeStartPage, Math.min(safeEndPage + 1, Math.floor(schedulerDraft.currentPage || safeStartPage)));
    const safeDuration = Math.max(1, Math.min(1095, Math.floor(schedulerDraft.durationDays || 1)));
    const safeMinutes = Math.max(5, Math.min(1440, Math.floor(schedulerDraft.studyMinutes || 60)));
    const safeSections = Math.max(1, Math.min(6, Math.floor(schedulerDraft.sectionsPerDay || 1)));
    const safeTimes = Array.from({ length: safeSections }, (_, idx) =>
      schedulerDraft.postingTimes[idx] || schedulerDraft.postingTime || '08:00'
    );
    const primaryTime = safeTimes[0] || schedulerDraft.postingTime || '08:00';

    const payload = {
      title: schedulerDraft.title.trim() || book.title,
      author: schedulerDraft.author.trim() || book.author,
      metadata: schedulerDraft.metadata.trim(),
      startPage: safeStartPage,
      endPage: safeEndPage,
      currentPage: safeCurrentPage,
      startDate: schedulerDraft.startDate,
      durationDays: safeDuration,
      studyMinutes: safeMinutes,
      sectionsPerDay: safeSections,
      postingTime: primaryTime,
      postingTimes: safeTimes,
      timezone: schedulerDraft.timezone.trim() || book.timezone || 'Africa/Addis_Ababa',
      autoPublish: schedulerDraft.autoPublish,
      rescheduleWholeBook: true,
      repartitionRemaining: schedulerDraft.repartitionRemaining,
    };

    const optimisticBook: BookRecord = {
      ...book,
      ...payload,
      updatedAt: Date.now(),
    };

    const existingAssignments = assignmentsByBook[book.id] || [];
    const completedAssignments = existingAssignments.filter(a => a.status === 'completed');
    const pendingAssignments = existingAssignments
      .filter(a => a.status === 'draft' || a.status === 'approved')
      .sort((a, b) => a.dayNumber - b.dayNumber || (a.sectionNumber || 1) - (b.sectionNumber || 1) || a.startPdfPage - b.startPdfPage);
    const maxCompletedDay = completedAssignments.length ? Math.max(...completedAssignments.map(a => a.dayNumber)) : 0;
    const shiftedPending = pendingAssignments.map((item, idx) => {
      const dayOffset = Math.floor(idx / safeSections);
      const sectionNumber = (idx % safeSections) + 1;
      return {
        ...item,
        dayNumber: maxCompletedDay + 1 + dayOffset,
        sectionNumber,
        scheduledDate: addLocalCalendarDays(payload.startDate, dayOffset),
        postingTime: safeTimes[sectionNumber - 1] || primaryTime,
        updatedAt: Date.now(),
      };
    });
    const optimisticAssignments = [...completedAssignments, ...shiftedPending].sort(
      (a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.startPdfPage - b.startPdfPage
    );

    try {
      await db.books.put(optimisticBook);
      setBooks(current => current.map(item => item.id === book.id ? optimisticBook : item));
      setBaModalBook(current => current && current.id === book.id ? optimisticBook : current);
      if (existingAssignments.length) {
        setAssignmentsByBook(current => ({ ...current, [book.id]: optimisticAssignments }));
      }
      setSchedulerBookId(null);

      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
      if (!isOnline) {
        await enqueueSyncOperation('book_update', book.id, payload);
        syncEngine.notifyLocalMutation();
        showNotice(`Saved whole-book schedule for “${optimisticBook.title}” offline. Will sync automatically when online.`);
        return;
      }

      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await readResponseJsonSafe(response);
      if (!response.ok || !data?.book) {
        if (response.status >= 500 || response.status === 0) {
          await enqueueSyncOperation('book_update', book.id, payload);
          syncEngine.notifyLocalMutation();
          showNotice(`Saved “${optimisticBook.title}” locally; retrying server schedule sync automatically.`);
          return;
        }
        await db.books.put(book);
        setBooks(current => current.map(item => item.id === book.id ? book : item));
        if (existingAssignments.length) {
          setAssignmentsByBook(current => ({ ...current, [book.id]: existingAssignments }));
        }
        throw new Error(data?.error || `Could not reschedule this book (HTTP ${response.status}).`);
      }

      const updatedBookFromServer = data.book;
      const updatedAssignmentsFromServer = Array.isArray(data.assignments) ? data.assignments : null;
      await db.books.put(updatedBookFromServer);
      setBooks(current => current.map(item => item.id === book.id ? updatedBookFromServer : item));
      setBaModalBook(current => current && current.id === book.id ? updatedBookFromServer : current);
      if (updatedAssignmentsFromServer) {
        setAssignmentsByBook(current => ({ ...current, [book.id]: updatedAssignmentsFromServer }));
      }
      const countText = typeof data.rescheduledCount === 'number' && data.rescheduledCount > 0
        ? ` Updated ${data.rescheduledCount} upcoming delivery section(s).`
        : '';
      showNotice(`Rescheduled whole book “${updatedBookFromServer.title}” starting ${updatedBookFromServer.startDate} at ${updatedBookFromServer.postingTime}.${countText}`);
    } catch (err) {
      if (err instanceof TypeError) {
        await enqueueSyncOperation('book_update', book.id, payload);
        syncEngine.notifyLocalMutation();
        showNotice(`Saved whole-book schedule for “${optimisticBook.title}” offline; syncing when reconnected.`);
        return;
      }
      showError(err instanceof Error ? err.message : 'Could not reschedule this book.');
    } finally {
      setSavingSchedulerBookId(null);
    }
  }

  async function removeBook(book: BookRecord) {
    if (!window.confirm(`Delete “${book.title}” and its extracted pages, plans, and saved delivery records? This cannot be undone.`)) return;
    setError('');
    setDeletingBookId(book.id);
    const deletedAt = Date.now();

    try {
      // Persist deletion tombstone & queued delete operation locally BEFORE network request
      // so the deleted book never reappears across offline reload or transient failures.
      await db.transaction('rw', [db.books, db.bookTombstones], async () => {
        await db.bookTombstones.put({ id: book.id, userId: book.userId, deletedAt });
        await db.books.delete(book.id);
      });
      const queuedOp = await enqueueSyncOperation('book_delete', book.id, { deletedAt });

      setBooks(current => current.filter(item => item.id !== book.id));
      setAssignmentsByBook(current => { const next = { ...current }; delete next[book.id]; return next; });

      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
      if (!isOnline) {
        syncEngine.notifyLocalMutation();
        showNotice(`Deleted “${book.title}” offline. Permanent deletion queued for sync.`);
        return;
      }

      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}`, { method: 'DELETE' });
      const data = await response.json().catch(() => null);
      if (response.ok || response.status === 404) {
        await db.syncOps.delete(queuedOp.id);
        await db.bookTombstones.put({ id: book.id, userId: book.userId, deletedAt: data?.deletedAt || deletedAt });
        showNotice(`Deleted “${book.title}”.`);
        return;
      }

      // Server returned non-404 error: keep queued op + local tombstone and retry automatically
      syncEngine.notifyLocalMutation();
      showNotice(`Removed “${book.title}” from your library; completing server deletion automatically.`);
    } catch {
      syncEngine.notifyLocalMutation();
      showNotice(`Removed “${book.title}” offline; completing server deletion automatically when connected.`);
    } finally {
      setDeletingBookId(null);
    }
  }

  return (
    <section data-reveal-container="true" style={{ display: 'grid', gap: 18 }}>
      <header data-scroll-reveal="true" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <BookOpen size={24} color="var(--accent-color)" />
        <div>
          <h2 style={{ margin: 0 }}>Book Reading Planner</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: 13 }}>Upload a book once; Moon prepares its daily Telegram lessons at your chosen time.</p>
        </div>
      </header>

      {/* Persistent visible feedback banners */}
      {notice && (
        <div className="v-card sage-section-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ color: 'var(--text-primary)', fontSize: 13 }}>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="v-circle-btn" style={{ width: 28, height: 28, minHeight: 28 }} aria-label="Dismiss message"><X size={13} /></button>
        </div>
      )}
      {error && (
        <div className="v-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderColor: 'var(--action-primary-border)', background: 'var(--action-primary-soft)' }}>
          <span style={{ color: 'var(--action-primary-text)', fontSize: 13, fontWeight: 600 }}>{error}</span>
          <button type="button" onClick={() => setError('')} className="v-circle-btn" style={{ width: 28, height: 28, minHeight: 28 }} aria-label="Dismiss error"><X size={13} /></button>
        </div>
      )}

      <div className="v-card sage-section-card" style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <TriangleAlert size={19} color="var(--sage-text)" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-secondary)' }}>
          <strong style={{ color: 'var(--text-primary)' }}>Daily Telegram lessons run automatically.</strong> Each post includes the original reading, a summary, concepts, definitions, an illustrative example, revision questions, and a page image. Scanned or uncertain right-to-left pages pause for a quick visual review before publishing.
        </div>
      </div>

      {/* Live Countdown Timer & Alarm for Next Scheduled Book Delivery */}
      <LiveBookDeliveryCountdown
        books={books}
        assignmentsByBook={assignmentsByBook}
        onAssignmentsUpdated={(bookId, newAssignments) => {
          setAssignmentsByBook(current => ({ ...current, [bookId]: newAssignments }));
        }}
        onBookUpdated={(updatedBook) => {
          setBooks(current => current.map(b => b.id === updatedBook.id ? updatedBook : b));
        }}
        onSendNow={async (assignment, book) => {
          await sendAssignmentNow(book, assignment);
        }}
        onOpenBookAnalytics={(book) => {
          void openBookAnalytics(book);
        }}
      />

      <section className={`v-card ${styles.addBookPanel}`}>
        <header className={styles.addBookHeader}>
          <h3 className={styles.addBookTitle}>
            <span className={styles.addBookIcon} aria-hidden="true"><BookOpen size={17} /></span>
            <span>Add a book</span>
          </h3>
          <button
            type="button"
            className={`v-pill-btn ${styles.addBookToggle}`}
            onClick={() => setIsAddBookExpanded(open => !open)}
            aria-expanded={isAddBookExpanded}
            aria-controls="book-add-form"
            aria-label={`${isAddBookExpanded ? 'Collapse' : 'Expand'} Add Book form`}
          >
            {isAddBookExpanded ? (
              <>
                <Minus size={16} aria-hidden="true" />
                <span>Close</span>
              </>
            ) : (
              <>
                <Plus size={16} aria-hidden="true" />
                <span>Add Book</span>
              </>
            )}
          </button>
        </header>

        <form
          id="book-add-form"
          className={styles.addBookForm}
          hidden={!isAddBookExpanded}
          onSubmit={handleUpload}
        >
        <label className={styles.bookField}>
          <span>Book file (PDF, EPUB, DOCX, TXT, MD, HTML · up to 100 MB)</span>
          <input
            name="pdf"
            type="file"
            accept={BOOK_UPLOAD_ACCEPT}
            required
            className={`${styles.bookInput} ${styles.bookFileInput}`}
            onChange={event => {
              const chosen = event.currentTarget.files?.[0];
              if (!chosen) {
                setSelectedBookFile(null);
                return;
              }
              setSelectedBookFile({ name: chosen.name, size: chosen.size });
              const formEl = event.currentTarget.form;
              const titleInput = formEl?.elements.namedItem('title') as HTMLInputElement | null;
              if (titleInput && !titleInput.value.trim()) {
                titleInput.value = chosen.name.replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 240);
              }
            }}
          />
          {selectedBookFile && (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Selected: {selectedBookFile.name} ({(selectedBookFile.size / (1024 * 1024)).toFixed(1)} MB)
              {selectedBookFile.size > 3 * 1024 * 1024 ? ' · uses automatic chunked upload' : ''}
            </span>
          )}
        </label>
        <div className={styles.formGridTwo}>
          <label className={styles.bookField}>
            <span>Title</span>
            <input name="title" required maxLength={240} className={styles.bookInput} />
          </label>
          <label className={styles.bookField}>
            <span>Author</span>
            <input name="author" maxLength={240} placeholder="Author or publisher (optional)" className={styles.bookInput} />
          </label>
        </div>
        <label className={styles.bookField}>
          <span>Optional metadata</span>
          <input name="metadata" maxLength={2000} placeholder="Edition, ISBN, notes" className={styles.bookInput} />
        </label>
        <div className={styles.formGridMetrics}>
          <label className={styles.bookField}>
            <span>Starting PDF page</span>
            <input
              name="startPage"
              type="number"
              min={1}
              value={startPage}
              onChange={event => {
                const next = Math.max(1, Number(event.target.value) || 1);
                setStartPage(next);
                if (endPage < next) setEndPage(next);
                if (currentPage < next) setCurrentPage(next);
              }}
              required
              className={styles.bookInput}
            />
          </label>
          <label className={styles.bookField}>
            <span>Ending PDF page</span>
            <input
              name="endPage"
              type="number"
              min={startPage}
              value={endPage}
              onChange={event => {
                const next = Math.max(startPage, Number(event.target.value) || startPage);
                setEndPage(next);
                if (currentPage > next) setCurrentPage(next);
              }}
              required
              className={styles.bookInput}
            />
          </label>
          <label className={styles.bookField}>
            <span>Reading days</span>
            <input name="durationDays" type="number" min={1} max={1095} defaultValue={30} required className={styles.bookInput} />
          </label>
          <label className={styles.bookField}>
            <span>Plan start date</span>
            <input name="startDate" type="date" defaultValue={new Date().toLocaleDateString('en-CA')} required className={styles.bookInput} />
          </label>
          <label className={styles.bookField}>
            <span>Study minutes per day</span>
            <input name="studyMinutes" type="number" min={5} max={1440} defaultValue={60} required className={styles.bookInput} />
          </label>
        </div>
        <div className={styles.formGridThree}>
          <label className={styles.bookField}>
            <span>Daily posting time</span>
            <input name="postingTime" type="time" value={addPostingTime} onChange={e => setAddPostingTime(e.target.value)} required className={styles.bookInput} />
          </label>
          <label className={styles.bookField}>
            <span>Timezone</span>
            <input name="timezone" value={addTimezone} onChange={e => setAddTimezone(e.target.value)} required className={styles.bookInput} />
          </label>
          <label className={styles.bookField}>
            <span>Current PDF page</span>
            <input
              name="currentPage"
              type="number"
              min={startPage}
              max={endPage}
              value={currentPage}
              onChange={event => {
                const next = Math.max(startPage, Math.min(endPage, Number(event.target.value) || startPage));
                setCurrentPage(next);
              }}
              required
              className={styles.bookInput}
            />
          </label>
        </div>
        {(() => {
          const preview = describeScheduleRemaining(addPostingTime, null, addTimezone);
          return (
            <div className={styles.schedulePreview}>
              <Clock3 size={14} className={styles.schedulePreviewIcon} />
              <span className={styles.schedulePreviewText}>
                <strong>Next delivery estimate:</strong> {preview.remainingText} (at {addPostingTime} in {addTimezone})
              </span>
            </div>
          );
        })()}
        <div className={styles.formActions}>
          <button
            className={`v-pill-btn v-pill-btn-primary ${styles.submitBookButton}`}
            type="submit"
            disabled={isUploading}
            style={{ cursor: isUploading ? 'wait' : 'pointer' }}
          >
            <FileUp size={17} /> {isUploading ? (uploadProgressLabel || 'Saving PDF…') : 'Queue daily Telegram delivery'}
          </button>
        </div>
        </form>
      </section>

      <div className="v-card" data-reveal-container="true" style={{ padding: 18, display: 'grid', gap: 14 }}>
        <h3 data-scroll-reveal="true" style={{ margin: 0 }}>Saved books</h3>
        {loading ? <p style={{ color: 'var(--text-muted)' }}>Loading…</p> : books.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No books saved yet.</p> : books.map(book => (
          <article key={book.id} data-scroll-reveal="true" style={{ padding: 16, borderRadius: 16, border: '1px solid var(--sage-border)', background: 'var(--surface)', display: 'grid', gap: 14, marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div className={styles.savedBookTitle}>
                <span className={styles.savedBookIcon} aria-hidden="true"><BookOpen size={19} /></span>
                <span className={styles.savedBookText}>
                  <strong>{book.title}</strong>
                  <span>{book.author}</span>
                </span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{book.automationStatus === 'processing' ? 'Preparing daily posts…' : book.automationStatus === 'failed' ? 'Automation needs attention' : book.automationStatus === 'ready' ? 'Daily Telegram posts active' : 'Daily Telegram posts queued'}</span>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="v-pill-btn v-pill-btn-accent"
                onClick={() => void openBookAnalytics(book)}
                style={{
                  padding: '7px 12px',
                  display: 'inline-flex',
                  gap: 6,
                  alignItems: 'center',
                  minHeight: 34,
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                <BarChart3 size={15} />
                <span>BA (Book Analytics)</span>
              </button>
              <button
                type="button"
                className={`v-pill-btn ${styles.bookDisclosure}`}
                aria-expanded={!collapsedBooks.has(book.id)}
                aria-label={`${collapsedBooks.has(book.id) ? 'Expand' : 'Collapse'} ${book.title}`}
                onClick={() => setCollapsedBooks(current => { const next = new Set(current); if (next.has(book.id)) next.delete(book.id); else next.add(book.id); return next; })}
              >
                {collapsedBooks.has(book.id) ? <Plus size={16} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />}
              </button>
              <button type="button" className="v-pill-btn" disabled={deletingBookId === book.id} onClick={() => void removeBook(book)} style={{ padding: '7px 12px', display: 'inline-flex', gap: 6, alignItems: 'center', color: 'var(--text-secondary)', cursor: deletingBookId === book.id ? 'wait' : 'pointer' }}>
                <Trash2 size={14} /> {deletingBookId === book.id ? 'Deleting…' : 'Delete'}
              </button>
            </div>

            {/* Current Reading Status Card */}
            {!collapsedBooks.has(book.id) && (() => {
              const bookAssignments = assignmentsByBook[book.id] || [];
              const totalSelected = Math.max(1, book.endPage - book.startPage + 1);
              const pagesRead = Math.max(0, Math.min(totalSelected, (book.currentPage || book.startPage) - book.startPage));
              const progressPct = Math.min(100, Math.round((pagesRead / totalSelected) * 100));
              const remainingPages = Math.max(0, book.endPage - (book.currentPage - 1));
              const nextPending = bookAssignments
                .filter(a => a.status !== 'completed' && a.status !== 'superseded')
                .sort((a, b) => a.startPdfPage - b.startPdfPage)[0];

              return (
                <div
                  className="sage-section-card"
                  style={{
                    padding: 12,
                    display: 'grid',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
                    <div>
                      <strong style={{ color: 'var(--text-primary)' }}>Reading Position: Page {book.currentPage}</strong>
                      <span style={{ color: 'var(--text-muted)' }}> (pp. {book.startPage}–{book.endPage})</span>
                    </div>
                    <div style={{ color: 'var(--text-secondary)' }}>
                      <span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{pagesRead} pages sent</span>
                      {' · '}
                      <span>{remainingPages} pages remaining</span>
                      {' · '}
                      <span style={{ color: 'var(--sage-text)', fontWeight: 700 }}>{progressPct}%</span>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="v-budget-bar" style={{ height: 6 }}>
                    <div
                      className="v-budget-bar-fill"
                      style={{
                        width: `${progressPct}%`,
                      }}
                    />
                  </div>

                  {/* Next Pending Section Bar */}
                  {nextPending ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
                      <div style={{ fontSize: 12 }}>
                        <span style={{ color: 'var(--text-muted)' }}>Current Pending: </span>
                        <strong style={{ color: 'var(--text-primary)' }}>
                          Day {nextPending.dayNumber}{nextPending.sectionNumber ? ` · Part ${nextPending.sectionNumber}` : ''}
                        </strong>
                        <span style={{ color: 'var(--text-primary)' }}> (pp. {nextPending.startPdfPage}–{nextPending.endPdfPage})</span>
                        <span style={{ color: 'var(--text-muted)' }}> · Scheduled: {nextPending.scheduledDate} {nextPending.postingTime || book.postingTime}</span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span
                          className="v-status-badge"
                          style={{
                            fontSize: 10,
                            padding: '2px 7px',
                            borderRadius: 6,
                          }}
                          title={nextPending.lastDeliveryError || undefined}
                        >
                          {nextPending.deliveryState === 'sending' || nextPending.deliveryStatus === 'sending'
                            ? 'Sending…'
                            : nextPending.deliveryState === 'generating'
                              ? 'Generating…'
                              : nextPending.deliveryState === 'failed' || nextPending.deliveryStatus === 'failed'
                                ? nextPending.deliveryUncertain
                                  ? 'Uncertain — Check Telegram'
                                  : nextPending.nextRetryAt
                                    ? `Failed (Retry ${Math.min(5, nextPending.retryCount || 1)}/5)`
                                    : 'Failed'
                                : nextPending.deliveryState === 'ready'
                                  ? 'Ready'
                                  : nextPending.status === 'approved'
                                    ? 'Scheduled'
                                    : 'Draft'}
                        </span>
                        <SendNowButton
                          assignment={nextPending}
                          sending={sendingAssignmentId === nextPending.id}
                          onSend={() => void sendAssignmentNow(book, nextPending)}
                        />
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 600 }}>
                      ✓ All scheduled sections for this book have been completed and delivered to Telegram.
                    </div>
                  )}
                </div>
              );
            })()}

            {!collapsedBooks.has(book.id) && <div className={styles.bookDetails}>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', color: 'var(--text-secondary)', fontSize: 12 }}>
              <span>Pages {book.startPage}–{book.endPage}</span><span>Current page {book.currentPage}</span><span>{book.durationDays} days · Start {book.startDate}</span><span><Clock3 size={13} style={{ verticalAlign: 'middle' }} /> {book.postingTime} · {book.timezone}</span><span><FileText size={13} style={{ verticalAlign: 'middle' }} /> Markdown document</span>
            </div>
            {book.extractionProgress && <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 12 }}>Progress: {book.extractionProgress.completedPages} / {book.extractionProgress.totalPages} pages</p>}
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 }}>{book.extractionMessage}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="v-pill-btn" disabled={processingId !== null} onClick={() => void extractBook(book, { openReaderOnComplete: book.extractionStatus !== 'completed', force: true })} style={{ padding: '8px 12px', cursor: processingId !== null ? 'wait' : 'pointer' }}>{processingId === book.id ? 'Extracting Markdown…' : book.extractionStatus === 'pending' ? 'Extract Markdown' : book.extractionStatus === 'processing' ? 'Resume Extraction' : 'Re-extract Markdown'}</button>
              {processingId === book.id && (
                <button
                  type="button"
                  className="v-pill-btn"
                  onClick={cancelExtraction}
                  style={{
                    padding: '8px 12px',
                    background: 'var(--surface-elevated)',
                    borderColor: 'var(--surface-border-bright)',
                    color: 'var(--text-secondary)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <X size={14} /> Cancel Extraction
                </button>
              )}
              {book.extractionStatus !== 'pending' && (
                <button
                  type="button"
                  className="v-pill-btn v-pill-btn-primary"
                  onClick={() => setMarkdownModal({ book })}
                  style={{ padding: '8px 14px', display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 600 }}
                >
                  <FileText size={14} /> Read Markdown
                </button>
              )}
              <button type="button" className="v-pill-btn" onClick={() => void openBookAnalytics(book, 'pages')} style={{ padding: '8px 12px', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <Eye size={14} /> View Markdown in BA
              </button>
              <button
                type="button"
                className={`v-pill-btn${schedulerBookId === book.id ? ' v-pill-btn-primary' : ''}`}
                onClick={() => schedulerBookId === book.id ? setSchedulerBookId(null) : beginTotalScheduler(book)}
                style={{ padding: '8px 14px', display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 600 }}
                aria-expanded={schedulerBookId === book.id}
              >
                <CalendarClock size={14} />
                <span>{schedulerBookId === book.id ? 'Hide Total Scheduler' : 'Total Book Scheduler'}</span>
              </button>
            </div>
            {schedulerBookId === book.id && schedulerDraft && (
              <section
                aria-label="Total Book Scheduler"
                className="v-card"
                style={{
                  padding: 18,
                  borderRadius: 14,
                  background: 'var(--surface-elevated)',
                  border: '1px solid var(--sage-border)',
                  display: 'grid',
                  gap: 16,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <CalendarClock size={16} color="var(--sage-text)" />
                    <strong style={{ fontSize: 14, color: 'var(--text-primary)' }}>
                      Total Book Scheduler &amp; Settings
                    </strong>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Reschedules all remaining sections &amp; Telegram jobs for this book
                  </span>
                </div>

                <div className={styles.formGridTwo}>
                  <label className={styles.bookField}>
                    <span>Title</span>
                    <input
                      className={styles.bookInput}
                      value={schedulerDraft.title}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, title: e.target.value } : c)}
                    />
                  </label>
                  <label className={styles.bookField}>
                    <span>Author</span>
                    <input
                      className={styles.bookInput}
                      value={schedulerDraft.author}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, author: e.target.value } : c)}
                    />
                  </label>
                </div>

                <label className={styles.bookField}>
                  <span>Optional metadata</span>
                  <input
                    className={styles.bookInput}
                    value={schedulerDraft.metadata}
                    onChange={e => setSchedulerDraft(c => c ? { ...c, metadata: e.target.value } : c)}
                  />
                </label>

                <div className={styles.formGridMetrics}>
                  <label className={styles.bookField}>
                    <span>Plan start date</span>
                    <input
                      type="date"
                      className={styles.bookInput}
                      value={schedulerDraft.startDate}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, startDate: e.target.value } : c)}
                    />
                  </label>
                  <label className={styles.bookField}>
                    <span>Total reading days</span>
                    <input
                      type="number"
                      min={1}
                      max={1095}
                      className={styles.bookInput}
                      value={schedulerDraft.durationDays}
                      onChange={e => {
                        const next = Math.max(1, Math.min(1095, Number(e.target.value) || 1));
                        setSchedulerDraft(c => c ? { ...c, durationDays: next, repartitionRemaining: next !== book.durationDays || c.repartitionRemaining } : c);
                      }}
                    />
                  </label>
                  <label className={styles.bookField}>
                    <span>Study minutes / day</span>
                    <input
                      type="number"
                      min={5}
                      max={1440}
                      className={styles.bookInput}
                      value={schedulerDraft.studyMinutes}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, studyMinutes: Math.max(5, Math.min(1440, Number(e.target.value) || 5)) } : c)}
                    />
                  </label>
                  <label className={styles.bookField}>
                    <span>Timezone</span>
                    <input
                      className={styles.bookInput}
                      value={schedulerDraft.timezone}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, timezone: e.target.value } : c)}
                    />
                  </label>
                </div>

                <div className={styles.formGridThree}>
                  <label className={styles.bookField}>
                    <span>Starting PDF page</span>
                    <input
                      type="number"
                      min={1}
                      max={schedulerDraft.endPage}
                      className={styles.bookInput}
                      value={schedulerDraft.startPage}
                      onChange={e => {
                        const next = Math.max(1, Number(e.target.value) || 1);
                        setSchedulerDraft(c => c ? {
                          ...c,
                          startPage: next,
                          endPage: Math.max(next, c.endPage),
                          currentPage: Math.max(next, c.currentPage),
                          repartitionRemaining: next !== book.startPage || c.repartitionRemaining,
                        } : c);
                      }}
                    />
                  </label>
                  <label className={styles.bookField}>
                    <span>Ending PDF page</span>
                    <input
                      type="number"
                      min={schedulerDraft.startPage}
                      max={book.totalPdfPages ? Math.max(book.endPage, book.totalPdfPages) : undefined}
                      className={styles.bookInput}
                      value={schedulerDraft.endPage}
                      onChange={e => {
                        const next = Math.max(schedulerDraft.startPage, Number(e.target.value) || schedulerDraft.startPage);
                        setSchedulerDraft(c => c ? {
                          ...c,
                          endPage: next,
                          currentPage: Math.min(next + 1, c.currentPage),
                          repartitionRemaining: next !== book.endPage || c.repartitionRemaining,
                        } : c);
                      }}
                    />
                  </label>
                  <label className={styles.bookField}>
                    <span>Current PDF page</span>
                    <input
                      type="number"
                      min={schedulerDraft.startPage}
                      max={schedulerDraft.endPage + 1}
                      className={styles.bookInput}
                      value={schedulerDraft.currentPage}
                      onChange={e => {
                        const next = Math.max(schedulerDraft.startPage, Math.min(schedulerDraft.endPage + 1, Number(e.target.value) || schedulerDraft.startPage));
                        setSchedulerDraft(c => c ? { ...c, currentPage: next } : c);
                      }}
                    />
                  </label>
                </div>

                <div style={{ display: 'grid', gap: 10 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                    Daily sections &amp; Telegram posting time(s)
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {[1, 2, 3, 4].map(count => (
                      <button
                        key={count}
                        type="button"
                        className={`v-pill-btn${schedulerDraft.sectionsPerDay === count ? ' v-pill-btn-primary' : ''}`}
                        style={{ padding: '6px 14px', fontSize: 12.5 }}
                        onClick={() => {
                          setSchedulerDraft(c => {
                            if (!c) return c;
                            const nextTimes = defaultPostingTimes(count, c.postingTime);
                            c.postingTimes.forEach((val, idx) => {
                              if (idx < count && val) nextTimes[idx] = val;
                            });
                            return {
                              ...c,
                              sectionsPerDay: count,
                              postingTimes: nextTimes,
                              postingTime: nextTimes[0] || c.postingTime,
                              repartitionRemaining: count !== (book.sectionsPerDay || 1) || c.repartitionRemaining,
                            };
                          });
                        }}
                      >
                        {count} {count === 1 ? 'part / day' : 'parts / day'}
                      </button>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {Array.from({ length: schedulerDraft.sectionsPerDay }).map((_, idx) => (
                      <label key={idx} className={styles.bookField} style={{ minWidth: 140 }}>
                        <span>{schedulerDraft.sectionsPerDay > 1 ? `Part ${idx + 1} time` : 'Daily posting time'}</span>
                        <input
                          type="time"
                          className={styles.bookInput}
                          value={schedulerDraft.postingTimes[idx] || schedulerDraft.postingTime}
                          onChange={e => {
                            const nextVal = e.target.value;
                            setSchedulerDraft(c => {
                              if (!c) return c;
                              const nextTimes = [...c.postingTimes];
                              nextTimes[idx] = nextVal;
                              return {
                                ...c,
                                postingTimes: nextTimes,
                                postingTime: idx === 0 ? nextVal : c.postingTime,
                              };
                            });
                          }}
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={schedulerDraft.autoPublish}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, autoPublish: e.target.checked } : c)}
                    />
                    <span>Enable automatic daily Telegram delivery for this book</span>
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={schedulerDraft.repartitionRemaining}
                      onChange={e => setSchedulerDraft(c => c ? { ...c, repartitionRemaining: e.target.checked } : c)}
                    />
                    <span>Re-partition unread pages across the updated reading days &amp; parts per day</span>
                  </label>
                </div>

                {(() => {
                  const preview = describeScheduleRemaining(
                    schedulerDraft.postingTime || '08:00',
                    schedulerDraft.startDate || null,
                    schedulerDraft.timezone || 'Africa/Addis_Ababa'
                  );
                  const estimatedEndDate = addLocalCalendarDays(
                    schedulerDraft.startDate,
                    Math.max(0, schedulerDraft.durationDays - 1)
                  );
                  return (
                    <div className={styles.schedulePreview}>
                      <Clock3 size={14} className={styles.schedulePreviewIcon} />
                      <span className={styles.schedulePreviewText}>
                        <strong>Whole-book schedule:</strong> {schedulerDraft.startDate} to {estimatedEndDate} ({schedulerDraft.durationDays} day{schedulerDraft.durationDays === 1 ? '' : 's'} · {schedulerDraft.sectionsPerDay} part{schedulerDraft.sectionsPerDay === 1 ? '' : 's'}/day).{' '}
                        <strong>Next delivery estimate:</strong> {preview.remainingText} (at {schedulerDraft.postingTime} in {schedulerDraft.timezone})
                      </span>
                    </div>
                  );
                })()}

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="v-pill-btn v-pill-btn-primary"
                    disabled={savingSchedulerBookId === book.id}
                    onClick={() => void saveTotalBookSchedule(book)}
                    style={{ padding: '9px 18px', display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 700, cursor: savingSchedulerBookId === book.id ? 'wait' : 'pointer' }}
                  >
                    <Save size={14} />
                    <span>{savingSchedulerBookId === book.id ? 'Rescheduling whole book…' : 'Reschedule Whole Book & Save'}</span>
                  </button>
                  <button
                    type="button"
                    className="v-pill-btn"
                    onClick={() => setSchedulerBookId(null)}
                    style={{ padding: '9px 14px', display: 'inline-flex', gap: 6, alignItems: 'center' }}
                  >
                    <X size={14} />
                    <span>Close</span>
                  </button>
                </div>
              </section>
            )}
            {(book.extractionStatus === 'completed' || book.extractionStatus === 'needs_review' || (assignmentsByBook[book.id] && assignmentsByBook[book.id].length > 0)) && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="v-pill-btn"
                  disabled={generatingPlanBookId === book.id}
                  onClick={() => void generatePlan(book)}
                  style={{ padding: '8px 12px', cursor: generatingPlanBookId === book.id ? 'wait' : 'pointer' }}
                >
                  {generatingPlanBookId === book.id ? 'Generating plan…' : 'Generate concept-based plan'}
                </button>
                {generatingPlanBookId === book.id && (
                  <button
                    type="button"
                    className="v-pill-btn"
                    onClick={cancelPlanGeneration}
                    style={{
                      padding: '8px 12px',
                      background: 'var(--surface-elevated)',
                      borderColor: 'var(--surface-border-bright)',
                      color: 'var(--text-secondary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <X size={14} /> Cancel Plan Generation
                  </button>
                )}
                <button
                  type="button"
                  className="v-pill-btn"
                  disabled={loadingAssignmentsBookId === book.id}
                  onClick={() => void loadAssignments(book)}
                  style={{ padding: '8px 12px', cursor: loadingAssignmentsBookId === book.id ? 'wait' : 'pointer' }}
                >
                  {loadingAssignmentsBookId === book.id ? 'Loading plan…' : 'Load saved plan'}
                </button>
              </div>
            )}
            {assignmentsByBook[book.id]?.map(assignment => (
              <section key={assignment.id} data-scroll-reveal="true" style={{ border: '1px solid var(--sage-border)', background: 'var(--sage-bg)', borderRadius: 12, padding: 12, display: 'grid', gap: 8 }}>
                <strong>Day {assignment.dayNumber}{assignment.sectionNumber ? ` · Part ${assignment.sectionNumber}` : ''} · {assignment.scheduledDate} · PDF pages {assignment.startPdfPage}–{assignment.endPdfPage}</strong>
                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{assignment.status} · estimated {assignment.estimatedMinutes} minutes · original text remains in extracted pages</span>
                <div style={{ display: 'grid', gap: 5 }}>{assignment.concepts.map((concept, index) => <div key={`${assignment.id}-${index}`} style={{ fontSize: 13 }}><strong>{concept.title}</strong><div style={{ color: 'var(--text-secondary)' }}>{concept.concept}</div></div>)}</div>
                <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12 }}>Why this section: {assignment.rationale}</p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button type="button" className="v-pill-btn" onClick={() => void openAssignment(book, assignment)} style={{ padding: '8px 12px' }}>Review original reading and notes</button>
                  <button
                    type="button"
                    className="v-pill-btn"
                    onClick={() => void openBookAnalytics(book)}
                    style={{ padding: '8px 12px', display: 'inline-flex', gap: 6, alignItems: 'center' }}
                    title="Open Book Analytics and Interactive Quiz"
                  >
                    <HelpCircle size={14} />
                    <span>Interactive Quiz</span>
                  </button>
                  <SendNowButton
                    assignment={assignment}
                    sending={sendingAssignmentId === assignment.id}
                    onSend={() => void sendAssignmentNow(book, assignment)}
                  />
                </div>
                {assignmentDetails[assignment.id] && (() => {
                  const detail = assignmentDetails[assignment.id];
                  const candidatePackage = learningPackages[assignment.id] || detail.assignment.learningPackage;
                  const sourceComplete = (detail.missingPages || []).length === 0 && detail.originalPages.length === assignment.endPdfPage - assignment.startPdfPage + 1;
                  const pkg = candidatePackage?.sourceFingerprint === detail.sourceFingerprint ? candidatePackage : undefined;
                  const returnTo = `/?tab=books&bookId=${encodeURIComponent(book.id)}&assignmentId=${encodeURIComponent(assignment.id)}`;
                  const sectionMarkdown = rewriteBookMarkdownAssets(
                    detail.markdown?.trim()
                      || detail.originalPages.map(page => `<!-- page ${page.pdfPage} -->\n\n${page.text || ''}`).join('\n\n'),
                    book.id,
                  );
                  return <div style={{ display: 'grid', gap: 12, paddingTop: 8 }}>
                    <h4 style={{ margin: 0 }}>1. Reading Section (Markdown) · PDF pages {assignment.startPdfPage}–{assignment.endPdfPage}</h4>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" className="v-pill-btn" onClick={() => openFullBookReader(book)} style={{ padding: '8px 12px' }}>Read full book Markdown</button>
                      <button type="button" className="v-pill-btn" onClick={() => setMarkdownModal({ book, fromPage: assignment.startPdfPage, toPage: assignment.endPdfPage })} style={{ padding: '8px 12px' }}>Expand section in reader</button>
                    </div>
                    <section data-scroll-reveal="true" className="sage-section-card" style={{ padding: '14px 16px', lineHeight: 1.7 }}>
                      <FormattedMessage content={sectionMarkdown || '*(No Markdown extracted for this range yet.)*'} />
                    </section>
                    {!!detail.missingPages?.length && <p role="alert" style={{ margin: 0, padding: 12, borderRadius: 12, border: '1px solid var(--action-primary-border)', background: 'var(--action-primary-soft)', color: 'var(--action-primary-text)' }}>Extraction is incomplete for PDF pages {detail.missingPages.join(', ')}. Re-extract Markdown to update this section.</p>}
                    {sourceComplete && !pkg ? <button type="button" className="v-pill-btn v-pill-btn-primary" disabled={learningPackageLoadingId === assignment.id} onClick={() => void loadLearningPackage(book, assignment)} style={{ justifySelf: 'start', padding: '9px 15px' }}>{learningPackageLoadingId === assignment.id ? 'Preparing study unit...' : 'Prepare concept study unit'}</button> : sourceComplete && pkg ? <div data-reveal-container="true" className="sage-section-card" style={{ display: 'grid', gap: 12, padding: 16 }}>
                      <button type="button" className="v-pill-btn" disabled={learningPackageLoadingId === assignment.id} onClick={() => void loadLearningPackage(book, assignment)} style={{ justifySelf: 'start', padding: '8px 12px' }}>{learningPackageLoadingId === assignment.id ? 'Refreshing...' : 'Refresh study material'}</button>
                      <h4 data-scroll-reveal="true" style={{ margin: 0 }}>2. Study summary</h4><p style={{ margin: 0, lineHeight: 1.65 }}>{pkg.summary}</p>
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>3. Definitions</h4>{pkg.definitions?.length ? pkg.definitions.map((item, index) => <p key={`${item.term}-${index}`} style={{ margin: 0 }}><strong>{item.term}</strong>: {item.explanation} <span style={{ color: 'var(--text-muted)' }}>(PDF p. {item.pdfPage})</span></p>) : <p style={{ margin: 0, color: 'var(--text-muted)' }}>No source-grounded definitions were identified for this section.</p>}
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>4. Connection to Yesterday&apos;s Post</h4><p style={{ margin: 0, lineHeight: 1.6 }}>{pkg.previousUnitConnection?.explanation || 'No previous study unit from this book is available yet.'}</p>
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>5. &#x1F3DB;&#xFE0F; Real-Life Examples</h4>{(pkg.realLifeExamples || []).length ? (pkg.realLifeExamples || []).map((example, index) => <div key={`${example.title}-${index}`} data-scroll-reveal="true" style={{ display: 'grid', gap: 4 }}><strong>{example.title}</strong><p style={{ margin: 0 }}>{example.situation}</p><span style={{ color: 'var(--text-secondary)' }}>Connection: {example.connection}</span>{example.lesson && <span>Lesson: {example.lesson}</span>}<small style={{ color: 'var(--text-muted)' }}>{example.sourceDisclosure || example.attribution}{example.sourcePdfPages?.length ? ` - PDF p. ${example.sourcePdfPages.join(', ')}` : ''}</small></div>) : <p style={{ margin: 0, color: 'var(--text-muted)' }}>No examples are available for this unit.</p>}
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>6. &#x1F4AC; Quotes</h4>{pkg.quotes?.length ? pkg.quotes.map((quote, index) => <blockquote key={`${quote.pdfPage}-${index}`} data-scroll-reveal="true" style={{ margin: 0, paddingLeft: 12, borderLeft: '3px solid var(--sage-accent)' }}>&ldquo;{quote.text}&rdquo; <small style={{ color: 'var(--text-muted)' }}>(PDF p. {quote.pdfPage})</small></blockquote>) : <p style={{ margin: 0, color: 'var(--text-muted)' }}>No verified quotation is available in this unit&apos;s extracted source.</p>}
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>7. Quiz</h4><a className="v-pill-btn v-pill-btn-primary" href={`/quiz?assignmentId=${encodeURIComponent(assignment.id)}&returnTo=${encodeURIComponent(returnTo)}`} style={{ justifySelf: 'start', padding: '9px 15px', textDecoration: 'none' }}>Start this unit&apos;s quiz</a>
                    </div> : null}
                  </div>;
                })()}
              </section>
            ))}
            </div>}
          </article>
        ))}
      </div>

      {/* Book Analytics Modal */}
      {baModalBook && (
        <BookAnalyticsModal
          isOpen={Boolean(baModalBook)}
          onClose={() => {
            setBaModalBook(null);
            setBaModalTab('overview');
            if (typeof window !== 'undefined') {
              const url = new URL(window.location.href);
              if (url.searchParams.has('quiz')) {
                url.searchParams.delete('quiz');
                window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
              }
            }
          }}
          book={baModalBook}
          assignments={assignmentsByBook[baModalBook.id] || []}
          initialTab={baModalTab}
          onBookUpdated={(updated) => {
            setBooks(current => current.map(b => b.id === updated.id ? updated : b));
            setBaModalBook(updated);
          }}
          onAssignmentsUpdated={(updatedList) => {
            setAssignmentsByBook(current => ({ ...current, [baModalBook.id]: updatedList }));
          }}
          onSendNow={async (assignment) => {
            await sendAssignmentNow(baModalBook, assignment);
          }}
        />
      )}

      {/* Markdown Document Reader Modal */}
      {markdownModal && (
        <BookMarkdownModal
          key={`${markdownModal.book.id}-${markdownModal.fromPage ?? 'all'}-${markdownModal.toPage ?? 'all'}`}
          isOpen={Boolean(markdownModal)}
          book={markdownModal.book}
          initialFromPage={markdownModal.fromPage}
          initialToPage={markdownModal.toPage}
          onClose={() => setMarkdownModal(null)}
          onBookUpdated={(updated) => {
            setBooks(current => current.map(b => b.id === updated.id ? updated : b));
            setMarkdownModal(current => current ? { ...current, book: updated } : null);
          }}
          onAskAi={(prompt) => {
            setMarkdownModal(null);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('samsspace:ask-ai', { detail: { prompt } }));
            }
          }}
        />
      )}
    </section>
  );
}
