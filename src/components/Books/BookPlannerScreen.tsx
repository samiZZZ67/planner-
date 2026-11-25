'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, BookOpen, Brain, CheckCircle2, Clock3, Eye, FileText, FileUp, HelpCircle, LoaderCircle, LockKeyhole, Minus, Pencil, Plus, Save, Send, Trash2, TriangleAlert, X } from 'lucide-react';
import { apiFetch } from '@/lib/api/apiClient';
import { db, enqueueSyncOperation } from '@/lib/db';
import { syncEngine } from '@/lib/sync/syncEngine';
import { notifyFeedback } from '@/lib/utils/actionFeedback';
import styles from './BookPlannerScreen.module.css';
import { BookAnalyticsModal } from './BookAnalyticsModal';
import { BookReviewModal } from './BookReviewModal';
import { LiveBookDeliveryCountdown } from './LiveBookDeliveryCountdown';
import { describeScheduleRemaining } from '@/lib/date/bookDeliverySchedule';
import type { BookAssignmentRecord, BookLearningPackage, BookPageRecord, BookRecord } from '@/lib/books/types';

const fieldStyle: React.CSSProperties = { display: 'grid', gap: 6, color: 'var(--text-secondary)', fontSize: 13 };
const inputStyle: React.CSSProperties = { width: '100%', minHeight: 42, borderRadius: 12, border: '1px solid var(--v-glass-border)', padding: '9px 12px', background: 'var(--v-glass-bg-subtle)', color: 'var(--text-primary)' };

interface AssignmentDetail {
  book: { title: string; author: string };
  assignment: BookAssignmentRecord;
  originalPages: BookPageRecord[];
  missingPages?: number[];
  unreviewedOcrPages?: number[];
  sourceFingerprint?: string;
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
  const [generatingPlanBookId, setGeneratingPlanBookId] = useState<string | null>(null);
  const [loadingAssignmentsBookId, setLoadingAssignmentsBookId] = useState<string | null>(null);
  const [generatingNotesAssignmentId, setGeneratingNotesAssignmentId] = useState<string | null>(null);
  const [savingBookEditId, setSavingBookEditId] = useState<string | null>(null);
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);
  const [loadingPreviewsBookId, setLoadingPreviewsBookId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [startPage, setStartPage] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [addPostingTime, setAddPostingTime] = useState('08:00');
  const [addTimezone, setAddTimezone] = useState('Africa/Addis_Ababa');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [sendingAssignmentId, setSendingAssignmentId] = useState<string | null>(null);
  const [pagesByBook, setPagesByBook] = useState<Record<string, BookPageRecord[]>>({});
  const [assignmentsByBook, setAssignmentsByBook] = useState<Record<string, BookAssignmentRecord[]>>({});
  const [assignmentDetails, setAssignmentDetails] = useState<Record<string, AssignmentDetail>>({});
  const [learningPackages, setLearningPackages] = useState<Record<string, BookLearningPackage>>({});
  const [learningPackageLoadingId, setLearningPackageLoadingId] = useState<string | null>(null);
  const [fullBookReader, setFullBookReader] = useState<{ book: BookRecord; pages: BookPageRecord[]; missingPages: number[] } | null>(null);
  const [fullBookReaderLoadingId, setFullBookReaderLoadingId] = useState<string | null>(null);
  const [collapsedBooks, setCollapsedBooks] = useState<Set<string>>(new Set());
  const [isAddBookExpanded, setIsAddBookExpanded] = useState(false);
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [bookDraft, setBookDraft] = useState<Partial<BookRecord>>({});
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const previewUrlsRef = useRef<Record<string, string>>({});
  const extractAbortRef = useRef<AbortController | null>(null);
  const planAbortRef = useRef<AbortController | null>(null);
  const [baModalBook, setBaModalBook] = useState<BookRecord | null>(null);
  const [baModalTab, setBaModalTab] = useState<'overview' | 'pages' | 'schedule' | 'quiz'>('overview');
  const [reviewModalBook, setReviewModalBook] = useState<BookRecord | null>(null);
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

  useEffect(() => { previewUrlsRef.current = previewUrls; }, [previewUrls]);
  useEffect(() => () => {
    Object.values(previewUrlsRef.current).forEach(url => URL.revokeObjectURL(url));
    extractAbortRef.current?.abort();
    planAbortRef.current?.abort();
  }, []);

  function cancelExtraction() {
    if (extractAbortRef.current) {
      extractAbortRef.current.abort();
      extractAbortRef.current = null;
    }
    setProcessingId(null);
    showNotice('PDF extraction cancelled by user.');
  }

  function cancelPlanGeneration() {
    if (planAbortRef.current) {
      planAbortRef.current.abort();
      planAbortRef.current = null;
    }
    setGeneratingPlanBookId(null);
    showNotice('Plan generation cancelled by user.');
  }

  async function loadPagePreviews(bookId: string, pages: BookPageRecord[]) {
    const entries = await Promise.all(pages.filter(page => page.visualPreview).map(async page => {
      const response = await apiFetch(`/api/books/${encodeURIComponent(bookId)}/pages/${page.pdfPage}/preview`);
      if (!response.ok) return null;
      return [`${bookId}:${page.pdfPage}`, URL.createObjectURL(await response.blob())] as const;
    }));
    const next = Object.fromEntries(entries.filter((item): item is NonNullable<typeof item> => item !== null));
    setPreviewUrls(current => {
      Object.keys(next).forEach(key => { if (current[key]) URL.revokeObjectURL(current[key]); });
      return { ...current, ...next };
    });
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

  async function extractBook(book: BookRecord) {
    if (extractAbortRef.current) {
      extractAbortRef.current.abort();
    }
    const controller = new AbortController();
    extractAbortRef.current = controller;
    setError('');
    setNotice('');
    setProcessingId(book.id);
    try {
      let currentBook = book;
      let isComplete = false;
      let batchNum = 1;
      while (!isComplete) {
        if (controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        setBooks(current => current.map(item => item.id === book.id ? {
          ...item,
          status: 'processing',
          extractionStatus: 'processing',
          extractionMessage: `Extracting batch ${batchNum}...`,
        } : item));

        const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/extract`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ batchSize: 25, force: batchNum > 1 }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'PDF extraction failed.');
        currentBook = data.book;
        setBooks(current => current.map(item => item.id === book.id ? currentBook : item));
        setBaModalBook(current => current && current.id === book.id ? currentBook : current);
        setReviewModalBook(current => current && current.id === book.id ? currentBook : current);
        isComplete = Boolean(data.isComplete);
        batchNum++;
      }
      showNotice(currentBook.extractionMessage || 'PDF extraction complete.');
    } catch (err: any) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        showNotice('PDF extraction cancelled.');
      } else {
        showError(err instanceof Error ? err.message : 'PDF extraction failed.');
      }
      await refresh();
    } finally {
      if (extractAbortRef.current === controller) {
        extractAbortRef.current = null;
        setProcessingId(null);
      }
    }
  }

  async function previewPages(book: BookRecord) {
    setError('');
    setLoadingPreviewsBookId(book.id);
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/pages?all=true&from=${book.startPage}&to=${book.endPage}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not retrieve extracted pages.');
      setPagesByBook(current => ({ ...current, [book.id]: data.pages || [] }));
      await loadPagePreviews(book.id, data.pages || []);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not retrieve extracted pages.');
    } finally {
      setLoadingPreviewsBookId(null);
    }
  }

  async function markPageReviewed(book: BookRecord, pdfPage: number) {
    setError('');
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/pages/review`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pdfPage }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not record the page review.');
      setBooks(current => current.map(item => item.id === book.id ? data.book : item));
      setPagesByBook(current => ({ ...current, [book.id]: (current[book.id] || []).map(page => page.pdfPage === pdfPage ? data.page : page) }));
      showNotice(`Page ${pdfPage} marked as visually reviewed.`);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not record the page review.');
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
      await loadPagePreviews(book.id, detail.originalPages || []);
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

  async function openFullBookReader(book: BookRecord) {
    setError('');
    setFullBookReaderLoadingId(book.id);
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/pages?all=true`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load the full extracted book.');
      setFullBookReader({ book, pages: data.pages || [], missingPages: data.missingPages || [] });
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not load the full extracted book.');
    } finally {
      setFullBookReaderLoadingId(null);
    }
  }

  async function openOriginalPdf(book: BookRecord, page: number) {
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/pdf?inline=true`);
      if (!response.ok) throw new Error('Could not open the stored original PDF.');
      const fileUrl = URL.createObjectURL(await response.blob());
      window.open(`${fileUrl}#page=${page}`, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 60_000);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not open the stored original PDF.');
    }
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

      updateAssignmentState(book.id, { ...assignment, status: 'completed', deliveryStatus: 'sent', deliveredAt: Date.now() });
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
    try {
      const form = new FormData(formElement);
      const response = await apiFetch('/api/books', { method: 'POST', body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save this book.');
      setBooks(current => [data.book, ...current]);
      setCollapsedBooks(current => { const next = new Set(current); next.delete(data.book.id); return next; });
      showNotice('PDF saved privately. Automatic extraction, daily study posts, and Telegram scheduling are queued.');
      formElement.reset();
      setStartPage(1);
      setCurrentPage(1);
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Could not save this book.');
    } finally {
      setIsUploading(false);
    }
  }

  function beginEdit(book: BookRecord) {
    setEditingBookId(book.id);
    setBookDraft({ title: book.title, author: book.author, metadata: book.metadata, startDate: book.startDate, durationDays: book.durationDays, studyMinutes: book.studyMinutes, postingTime: book.postingTime, timezone: book.timezone, currentPage: book.currentPage });
  }

  async function saveBookEdit(book: BookRecord) {
    setError('');
    setSavingBookEditId(book.id);
    const optimisticBook: BookRecord = {
      ...book,
      ...bookDraft,
      updatedAt: Date.now(),
    };

    try {
      await db.books.put(optimisticBook);
      setBooks(current => current.map(item => item.id === book.id ? optimisticBook : item));
      setEditingBookId(null);

      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
      if (!isOnline) {
        await enqueueSyncOperation('book_update', book.id, bookDraft);
        syncEngine.notifyLocalMutation();
        showNotice(`Saved changes to “${optimisticBook.title}” offline. Will sync automatically when reconnected.`);
        return;
      }

      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bookDraft),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status >= 500 || response.status === 0) {
          await enqueueSyncOperation('book_update', book.id, bookDraft);
          syncEngine.notifyLocalMutation();
          showNotice(`Saved “${optimisticBook.title}” locally; retrying server sync automatically.`);
          return;
        }
        // Revert invalid 4xx edit cleanly
        await db.books.put(book);
        setBooks(current => current.map(item => item.id === book.id ? book : item));
        throw new Error(data?.error || 'Could not update this book.');
      }

      await db.books.put(data.book);
      setBooks(current => current.map(item => item.id === book.id ? data.book : item));
      showNotice(`Updated “${data.book.title}”.`);
    } catch (err) {
      if (err instanceof TypeError) {
        await enqueueSyncOperation('book_update', book.id, bookDraft);
        syncEngine.notifyLocalMutation();
        showNotice(`Saved “${optimisticBook.title}” offline. Will sync automatically when online.`);
      } else {
        showError(err instanceof Error ? err.message : 'Could not update this book.');
      }
    } finally {
      setSavingBookEditId(null);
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
      setPagesByBook(current => { const next = { ...current }; delete next[book.id]; return next; });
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
        <div className="v-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderColor: 'var(--v-glass-border)', background: 'var(--v-glass-bg-subtle)' }}>
          <span style={{ color: 'var(--text-primary)', fontSize: 13 }}>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="v-circle-btn" style={{ width: 24, height: 24 }} aria-label="Dismiss message"><X size={13} /></button>
        </div>
      )}
      {error && (
        <div className="v-card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderColor: 'var(--v-glass-border)', background: 'var(--v-glass-bg-subtle)' }}>
          <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>{error}</span>
          <button type="button" onClick={() => setError('')} className="v-circle-btn" style={{ width: 24, height: 24 }} aria-label="Dismiss error"><X size={13} /></button>
        </div>
      )}

      <div className="v-card" style={{ padding: 16, display: 'flex', gap: 12, alignItems: 'flex-start', borderColor: 'var(--v-glass-border)' }}>
        <TriangleAlert size={19} color="var(--text-primary)" style={{ flexShrink: 0, marginTop: 2 }} />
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
            className={styles.addBookToggle}
            onClick={() => setIsAddBookExpanded(open => !open)}
            aria-expanded={isAddBookExpanded}
            aria-controls="book-add-form"
            aria-label={`${isAddBookExpanded ? 'Collapse' : 'Expand'} Add a book form`}
          >
            {isAddBookExpanded ? <Minus size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
          </button>
        </header>

        <form
          id="book-add-form"
          className={styles.addBookForm}
          hidden={!isAddBookExpanded}
          onSubmit={handleUpload}
        >
        <label style={fieldStyle}>PDF file<input name="pdf" type="file" accept="application/pdf,.pdf" required style={inputStyle} /></label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12 }}>
          <label style={fieldStyle}>Title<input name="title" required maxLength={240} style={inputStyle} /></label>
          <label style={fieldStyle}>Author<input name="author" required maxLength={240} style={inputStyle} /></label>
        </div>
        <label style={fieldStyle}>Optional metadata<input name="metadata" maxLength={2000} placeholder="Edition, ISBN, notes" style={inputStyle} /></label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 12 }}>
          <label style={fieldStyle}>Starting PDF page<input name="startPage" type="number" min={1} value={startPage} onChange={event => { const next = Math.max(1, Number(event.target.value) || 1); setStartPage(next); if (currentPage < next) setCurrentPage(next); }} required style={inputStyle} /></label>
          <label style={fieldStyle}>Ending PDF page<input name="endPage" type="number" min={1} defaultValue={30} required style={inputStyle} /></label>
          <label style={fieldStyle}>Reading days<input name="durationDays" type="number" min={1} max={365} defaultValue={30} required style={inputStyle} /></label>
          <label style={fieldStyle}>Plan start date<input name="startDate" type="date" defaultValue={new Date().toLocaleDateString('en-CA')} required style={inputStyle} /></label>
          <label style={fieldStyle}>Study minutes per day<input name="studyMinutes" type="number" min={5} max={1440} defaultValue={60} required style={inputStyle} /></label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 12 }}>
          <label style={fieldStyle}>Daily posting time<input name="postingTime" type="time" value={addPostingTime} onChange={e => setAddPostingTime(e.target.value)} required style={inputStyle} /></label>
          <label style={fieldStyle}>Timezone<input name="timezone" value={addTimezone} onChange={e => setAddTimezone(e.target.value)} required style={inputStyle} /></label>
          <label style={fieldStyle}>Current PDF page<input name="currentPage" type="number" min={startPage} value={currentPage} onChange={event => setCurrentPage(Math.max(startPage, Number(event.target.value) || startPage))} required style={inputStyle} /></label>
        </div>
        {(() => {
          const preview = describeScheduleRemaining(addPostingTime, null, addTimezone);
          return (
            <div
              style={{
                fontSize: 12,
                padding: '8px 12px',
                borderRadius: 8,
                background: 'var(--v-glass-bg-subtle)',
                border: '1px solid var(--v-glass-border)',
                color: 'var(--text-primary)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Clock3 size={14} style={{ flexShrink: 0 }} />
              <span>
                <strong>Next delivery estimate:</strong> {preview.remainingText} (at {addPostingTime} in {addTimezone})
              </span>
            </div>
          );
        })()}
        <button className="v-pill-btn" type="submit" disabled={isUploading} style={{ minHeight: 44, display: 'inline-flex', justifyContent: 'center', alignItems: 'center', gap: 8, cursor: isUploading ? 'wait' : 'pointer' }}>
          <FileUp size={17} /> {isUploading ? 'Saving PDF…' : 'Queue daily Telegram delivery'}
        </button>
        </form>
      </section>

      <div className="v-card" data-reveal-container="true" style={{ padding: 18, display: 'grid', gap: 14 }}>
        <h3 data-scroll-reveal="true" style={{ margin: 0 }}>Saved books</h3>
        {loading ? <p style={{ color: 'var(--text-muted)' }}>Loading…</p> : books.length === 0 ? <p style={{ color: 'var(--text-muted)' }}>No books saved yet.</p> : books.map(book => (
          <article key={book.id} data-scroll-reveal="true" style={{ padding: 16, borderRadius: 16, border: '1px solid var(--v-glass-border)', display: 'grid', gap: 14, marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div className={styles.savedBookTitle}>
                <span className={styles.savedBookIcon} aria-hidden="true"><BookOpen size={19} /></span>
                <span className={styles.savedBookText}>
                  <strong>{book.title}</strong>
                  <span>{book.author}</span>
                </span>
              </div>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{book.automationStatus === 'processing' ? 'Preparing daily posts…' : book.automationStatus === 'needs_review' ? 'Waiting for page review' : book.automationStatus === 'failed' ? 'Automation needs attention' : book.automationStatus === 'ready' ? 'Daily Telegram posts active' : 'Daily Telegram posts queued'}</span>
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
              <button type="button" className="v-pill-btn" onClick={() => beginEdit(book)} style={{ padding: '7px 10px', display: 'inline-flex', gap: 6, alignItems: 'center' }}><Pencil size={14} /> Edit</button>
              <button type="button" className="v-pill-btn" disabled={deletingBookId === book.id} onClick={() => void removeBook(book)} style={{ padding: '7px 10px', display: 'inline-flex', gap: 6, alignItems: 'center', color: 'var(--text-secondary)', cursor: deletingBookId === book.id ? 'wait' : 'pointer' }}>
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
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    background: 'var(--v-glass-bg-subtle)',
                    border: '1px solid var(--v-glass-border)',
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
                      <span style={{ color: 'var(--text-primary)', fontWeight: 700 }}>{progressPct}%</span>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div style={{ width: '100%', height: 6, borderRadius: 999, background: 'var(--v-glass-border-subtle)', overflow: 'hidden' }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${progressPct}%`,
                        borderRadius: 999,
                        background: 'var(--text-primary)',
                        transition: 'width 0.3s ease',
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
                          style={{
                            fontSize: 10,
                            padding: '2px 7px',
                            borderRadius: 6,
                            fontWeight: 600,
                            background: 'var(--v-glass-bg-hover)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--v-glass-border-subtle)',
                          }}
                        >
                          {nextPending.deliveryStatus === 'failed' ? 'Failed' : nextPending.status === 'approved' ? 'Scheduled' : 'Draft'}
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
            {editingBookId === book.id && <section style={{ display: 'grid', gap: 12, padding: 14, borderRadius: 12, background: 'var(--v-glass-bg-subtle)', border: '1px solid var(--v-glass-border)' }}>
              <strong>Edit this book</strong>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12 }}>
                {(['title', 'author', 'metadata'] as const).map(key => <label key={key} style={fieldStyle}>{key === 'metadata' ? 'Optional metadata' : key === 'title' ? 'Title' : 'Author'}<input style={inputStyle} value={String(bookDraft[key] ?? '')} onChange={event => setBookDraft(current => ({ ...current, [key]: event.target.value }))} /></label>)}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 12 }}>
                <label style={fieldStyle}>Plan start date<input type="date" style={inputStyle} value={String(bookDraft.startDate || '')} onChange={event => setBookDraft(current => ({ ...current, startDate: event.target.value }))} /></label>
                <label style={fieldStyle}>Reading days<input type="number" min={1} max={365} style={inputStyle} value={Number(bookDraft.durationDays || 1)} onChange={event => setBookDraft(current => ({ ...current, durationDays: Number(event.target.value) }))} /></label>
                <label style={fieldStyle}>Study minutes/day<input type="number" min={5} max={1440} style={inputStyle} value={Number(bookDraft.studyMinutes || 60)} onChange={event => setBookDraft(current => ({ ...current, studyMinutes: Number(event.target.value) }))} /></label>
                <label style={fieldStyle}>Posting time<input type="time" style={inputStyle} value={String(bookDraft.postingTime || '08:00')} onChange={event => setBookDraft(current => ({ ...current, postingTime: event.target.value }))} /></label>
                <label style={fieldStyle}>Timezone<input style={inputStyle} value={String(bookDraft.timezone || '')} onChange={event => setBookDraft(current => ({ ...current, timezone: event.target.value }))} /></label>
                <label style={fieldStyle}>Current PDF page<input type="number" min={book.startPage} max={book.endPage + 1} style={inputStyle} value={Number(bookDraft.currentPage || book.startPage)} onChange={event => setBookDraft(current => ({ ...current, currentPage: Number(event.target.value) }))} /></label>
              </div>
              {(() => {
                const pTime = String(bookDraft.postingTime || '08:00');
                const tz = String(bookDraft.timezone || 'Africa/Addis_Ababa');
                const pDate = bookDraft.startDate ? String(bookDraft.startDate) : null;
                const preview = describeScheduleRemaining(pTime, pDate, tz);
                return (
                  <div
                    style={{
                      fontSize: 12,
                      padding: '7px 11px',
                      borderRadius: 8,
                      background: 'var(--v-glass-bg-subtle)',
                      border: '1px solid var(--v-glass-border)',
                      color: 'var(--text-primary)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Clock3 size={13} style={{ flexShrink: 0 }} />
                    <span>
                      <strong>Next delivery estimate:</strong> {preview.remainingText} (at {pTime} in {tz})
                    </span>
                  </div>
                );
              })()}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="v-pill-btn" disabled={savingBookEditId === book.id} onClick={() => void saveBookEdit(book)} style={{ padding: '8px 12px', display: 'inline-flex', gap: 6, alignItems: 'center', cursor: savingBookEditId === book.id ? 'wait' : 'pointer' }}>
                  <Save size={14} /> {savingBookEditId === book.id ? 'Saving changes…' : 'Save changes'}
                </button>
                <button type="button" className="v-pill-btn" onClick={() => setEditingBookId(null)} style={{ padding: '8px 12px', display: 'inline-flex', gap: 6, alignItems: 'center' }}><X size={14} /> Cancel</button>
              </div>
            </section>}
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', color: 'var(--text-secondary)', fontSize: 12 }}>
              <span>PDF pages {book.startPage}–{book.endPage}</span><span>Current page {book.currentPage}</span><span>{book.durationDays} days</span><span><Clock3 size={13} style={{ verticalAlign: 'middle' }} /> {book.postingTime} · {book.timezone}</span><span><LockKeyhole size={13} style={{ verticalAlign: 'middle' }} /> Private server file</span>
            </div>
            {book.extractionProgress && <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 12 }}>Progress: {book.extractionProgress.completedPages} / {book.extractionProgress.totalPages} selected pages</p>}
            <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.5 }}>{book.extractionMessage}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="v-pill-btn" disabled={processingId !== null} onClick={() => void extractBook(book)} style={{ padding: '8px 12px', cursor: processingId !== null ? 'wait' : 'pointer' }}>{processingId === book.id ? 'Extracting…' : book.extractionStatus === 'pending' ? 'Extract PDF text / OCR' : book.extractionStatus === 'processing' ? 'Resume / retry extraction' : 'Re-extract PDF pages'}</button>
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
                  className="v-pill-btn v-pill-btn-accent"
                  onClick={() => setReviewModalBook(book)}
                  style={{ padding: '8px 14px', display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 600 }}
                >
                  <FileText size={14} /> Review Extracted Text
                </button>
              )}
              {book.extractionStatus === 'needs_review' && (
                <button
                  type="button"
                  className="v-pill-btn v-pill-btn-primary"
                  onClick={async () => {
                    try {
                      const res = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/pages/review`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ approveAll: true }),
                      });
                      const data = await res.json();
                      if (data.book) {
                        setBooks(prev => prev.map(b => b.id === book.id ? data.book : b));
                        notifyFeedback('success', 'Extracted content approved! You can now generate or load your plan.');
                      }
                    } catch (err: any) {
                      setError(err?.message || 'Failed to approve pages.');
                    }
                  }}
                  style={{ padding: '8px 14px', display: 'inline-flex', gap: 6, alignItems: 'center', fontWeight: 600 }}
                  title="Approve all extracted pages and enable reading plan generation / loading"
                >
                  <CheckCircle2 size={14} /> Approve Extracted Content
                </button>
              )}
              <button type="button" className="v-pill-btn" onClick={() => void openBookAnalytics(book)} style={{ padding: '8px 12px', display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                <Eye size={14} /> Inspect Extracted Pages in BA
              </button>
            </div>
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
              <section key={assignment.id} data-scroll-reveal="true" style={{ border: '1px solid var(--v-glass-border)', borderRadius: 12, padding: 12, display: 'grid', gap: 8 }}>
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
                  const unreviewedOcrPages = detail.originalPages.filter(page => page.method === 'ocr' && page.text?.trim() && page.requiresReview && !page.reviewedByUser).map(page => page.pdfPage);
                  const sourceComplete = (detail.missingPages || []).length === 0 && !unreviewedOcrPages.length && detail.originalPages.length === assignment.endPdfPage - assignment.startPdfPage + 1;
                  const pkg = candidatePackage?.sourceFingerprint === detail.sourceFingerprint ? candidatePackage : undefined;
                  const returnTo = `/?tab=books&bookId=${encodeURIComponent(book.id)}&assignmentId=${encodeURIComponent(assignment.id)}`;
                  return <div style={{ display: 'grid', gap: 12, paddingTop: 8 }}>
                    <h4 style={{ margin: 0 }}>1. Original source · PDF pages {assignment.startPdfPage}–{assignment.endPdfPage}</h4>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" className="v-pill-btn" disabled={fullBookReaderLoadingId === book.id} onClick={() => void openFullBookReader(book)} style={{ padding: '8px 12px' }}>{fullBookReaderLoadingId === book.id ? 'Loading full book...' : 'Read full book'}</button>
                      <button type="button" className="v-pill-btn" onClick={() => void openOriginalPdf(book, assignment.startPdfPage)} style={{ padding: '8px 12px' }}>Open original PDF at page {assignment.startPdfPage}</button>
                    </div>
                    {detail.originalPages.map(page => <section key={page.pdfPage} data-scroll-reveal="true" style={{ border: '1px solid var(--v-glass-border)', borderRadius: 10, padding: 10 }}>
                      <strong style={{ fontSize: 12 }}>Original PDF page {page.pdfPage}{page.method === 'ocr' ? (page.requiresReview && !page.reviewedByUser ? ' (OCR, review required)' : page.reviewedByUser ? ' (OCR, reviewed)' : ' (OCR)') : ''}</strong>
                      {previewUrls[`${book.id}:${page.pdfPage}`] && <img data-scroll-reveal="true" src={previewUrls[`${book.id}:${page.pdfPage}`]} alt={`Visual preview of original PDF page ${page.pdfPage}`} style={{ display: 'block', width: '100%', maxHeight: 600, objectFit: 'contain', marginTop: 8, borderRadius: 8, background: '#fff' }} />}
                      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '8px 0 0', font: '13px/1.6 ui-monospace,Consolas,monospace' }}>{page.text}</pre>
                    </section>)}
                    {!!detail.missingPages?.length && <p role="alert" style={{ margin: 0, padding: 12, borderRadius: 12, border: '1px solid var(--v-glass-border)', color: 'var(--text-secondary)' }}>Extraction is incomplete for PDF pages {detail.missingPages.join(', ')}. The displayed source is partial; re-run extraction before studying or publishing this unit.</p>}
                    {!!unreviewedOcrPages.length && <p role="alert" style={{ margin: 0, padding: 12, borderRadius: 12, border: '1px solid var(--v-glass-border)', color: 'var(--text-secondary)' }}>Review OCR source pages {unreviewedOcrPages.join(', ')} before preparing study materials.</p>}
                    {sourceComplete && !pkg ? <button type="button" className="v-pill-btn" disabled={learningPackageLoadingId === assignment.id} onClick={() => void loadLearningPackage(book, assignment)} style={{ justifySelf: 'start', padding: '9px 15px' }}>{learningPackageLoadingId === assignment.id ? 'Preparing study unit...' : 'Prepare concept study unit'}</button> : sourceComplete && pkg ? <div data-reveal-container="true" style={{ display: 'grid', gap: 12, padding: 16, border: '1px solid var(--v-glass-border)', borderRadius: 18, background: 'var(--v-glass-bg-subtle)' }}>
                      <button type="button" className="v-pill-btn" disabled={learningPackageLoadingId === assignment.id} onClick={() => void loadLearningPackage(book, assignment)} style={{ justifySelf: 'start', padding: '8px 12px' }}>{learningPackageLoadingId === assignment.id ? 'Refreshing...' : 'Refresh study material'}</button>
                      <h4 data-scroll-reveal="true" style={{ margin: 0 }}>2. Study summary</h4><p style={{ margin: 0, lineHeight: 1.65 }}>{pkg.summary}</p>
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>3. Definitions</h4>{pkg.definitions?.length ? pkg.definitions.map((item, index) => <p key={`${item.term}-${index}`} style={{ margin: 0 }}><strong>{item.term}</strong>: {item.explanation} <span style={{ color: 'var(--text-muted)' }}>(PDF p. {item.pdfPage})</span></p>) : <p style={{ margin: 0, color: 'var(--text-muted)' }}>No source-grounded definitions were identified for this section.</p>}
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>4. Connection to Yesterday&apos;s Post</h4><p style={{ margin: 0, lineHeight: 1.6 }}>{pkg.previousUnitConnection?.explanation || 'No previous study unit from this book is available yet.'}</p>
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>5. &#x1F3DB;&#xFE0F; Real-Life Examples</h4>{(pkg.realLifeExamples || []).length ? (pkg.realLifeExamples || []).map((example, index) => <div key={`${example.title}-${index}`} data-scroll-reveal="true" style={{ display: 'grid', gap: 4 }}><strong>{example.title}</strong><p style={{ margin: 0 }}>{example.situation}</p><span style={{ color: 'var(--text-secondary)' }}>Connection: {example.connection}</span>{example.lesson && <span>Lesson: {example.lesson}</span>}<small style={{ color: 'var(--text-muted)' }}>{example.sourceDisclosure || example.attribution}{example.sourcePdfPages?.length ? ` - PDF p. ${example.sourcePdfPages.join(', ')}` : ''}</small></div>) : <p style={{ margin: 0, color: 'var(--text-muted)' }}>No examples are available for this unit.</p>}
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>6. &#x1F4AC; Quotes</h4>{pkg.quotes?.length ? pkg.quotes.map((quote, index) => <blockquote key={`${quote.pdfPage}-${index}`} data-scroll-reveal="true" style={{ margin: 0, paddingLeft: 12, borderLeft: '2px solid var(--v-glass-border)' }}>&ldquo;{quote.text}&rdquo; <small style={{ color: 'var(--text-muted)' }}>(PDF p. {quote.pdfPage})</small></blockquote>) : <p style={{ margin: 0, color: 'var(--text-muted)' }}>No verified quotation is available in this unit&apos;s extracted source.</p>}
                      <h4 data-scroll-reveal="true" style={{ margin: '6px 0 0' }}>7. Quiz</h4><a className="v-pill-btn" href={`/quiz?assignmentId=${encodeURIComponent(assignment.id)}&returnTo=${encodeURIComponent(returnTo)}`} style={{ justifySelf: 'start', padding: '9px 15px', textDecoration: 'none' }}>Start this unit&apos;s quiz</a>
                    </div> : null}
                  </div>;
                })()}
              </section>
            ))}
            </div>}
          </article>
        ))}
      </div>

      {fullBookReader && <div role="dialog" aria-modal="true" aria-label={`Full book reader: ${fullBookReader.book.title}`} className="v-modal-backdrop" style={{ zIndex: 1000, display: 'block', padding: 20, overflow: 'auto' }}>
        <div data-reveal-container="true" style={{ maxWidth: 900, margin: '0 auto', display: 'grid', gap: 12, padding: 24, borderRadius: 24, border: '1px solid var(--v-glass-border)', background: 'var(--v-glass-bg)', color: 'var(--text-primary)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}><div data-scroll-reveal="true"><h2 style={{ margin: 0 }}>{fullBookReader.book.title}</h2><p style={{ margin: '6px 0 0', color: 'var(--text-muted)' }}>Full extracted source · PDF pages {fullBookReader.book.startPage}–{fullBookReader.book.endPage}</p></div><button type="button" className="v-pill-btn" aria-label="Close reader" onClick={() => setFullBookReader(null)} style={{ width: 44, height: 44, padding: 0, borderRadius: '50%' }}><X size={18} /></button></div>
          {fullBookReader.missingPages.length > 0 && <p role="status" style={{ margin: 0, padding: 12, borderRadius: 12, border: '1px solid var(--v-glass-border)' }}>Some source pages are not extracted yet: {fullBookReader.missingPages.join(', ')}. Re-run extraction to complete the book.</p>}
          {fullBookReader.pages.map(page => <article key={page.pdfPage} data-scroll-reveal="true" style={{ padding: 16, borderRadius: 16, border: '1px solid var(--v-glass-border)' }}><strong>PDF page {page.pdfPage}</strong><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: '14px/1.75 inherit', margin: '10px 0 0' }}>{page.text?.trim() || '(No extractable text on this page.)'}</pre></article>)}
        </div>
      </div>}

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

      {/* Dedicated Book Review Modal */}
      {reviewModalBook && (
        <BookReviewModal
          isOpen={Boolean(reviewModalBook)}
          book={reviewModalBook}
          onClose={() => setReviewModalBook(null)}
          onBookUpdated={(updated) => {
            setBooks(current => current.map(b => b.id === updated.id ? updated : b));
            setReviewModalBook(updated);
          }}
        />
      )}
    </section>
  );
}
