'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Code2,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api/apiClient';
import { FormattedMessage } from '@/components/Chat/FormattedMessage';
import { notifyFeedback } from '@/lib/utils/actionFeedback';
import type { BookRecord } from '@/lib/books/types';

interface MarkdownPageSummary {
  pdfPage: number;
  headings: string[];
  assetPaths: string[];
  warnings: string[];
}

interface BookMarkdownModalProps {
  isOpen: boolean;
  book: BookRecord;
  initialFromPage?: number;
  initialToPage?: number;
  onClose: () => void;
  onBookUpdated?: (updated: BookRecord) => void;
  onAskAi?: (prompt: string) => void;
}

export function BookMarkdownModal({
  isOpen,
  book,
  initialFromPage,
  initialToPage,
  onClose,
  onBookUpdated,
  onAskAi,
}: BookMarkdownModalProps) {
  const [markdown, setMarkdown] = useState('');
  const [renderedMarkdown, setRenderedMarkdown] = useState('');
  const [pages, setPages] = useState<MarkdownPageSummary[]>([]);
  const [assetCount, setAssetCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [reExtracting, setReExtracting] = useState(false);
  const [viewMode, setViewMode] = useState<'reader' | 'source'>('reader');
  const [scope, setScope] = useState<'section' | 'full'>(
    initialFromPage && initialToPage ? 'section' : 'full',
  );
  const [jumpPage, setJumpPage] = useState<number>(initialFromPage || book.startPage);
  const [error, setError] = useState('');

  const loadMarkdown = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const hasRange = scope === 'section' && initialFromPage && initialToPage;
      const query = hasRange
        ? `?from=${encodeURIComponent(String(initialFromPage))}&to=${encodeURIComponent(String(initialToPage))}`
        : '';
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/markdown${query}`);
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Markdown content is not generated yet.');
      }
      setMarkdown(String(data.markdown || ''));
      setRenderedMarkdown(String(data.renderedMarkdown || data.markdown || ''));
      setAssetCount(Array.isArray(data.assetPaths) ? data.assetPaths.length : 0);
      if (Array.isArray(data.pages)) {
        setPages(data.pages);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load extracted Markdown.');
    } finally {
      setLoading(false);
    }
  }, [book.id, initialFromPage, initialToPage, scope]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await loadMarkdown();
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, loadMarkdown]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const handleReExtract = async () => {
    if (reExtracting) return;
    setReExtracting(true);
    setError('');
    try {
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Markdown extraction failed.');
      }
      if (data.book && onBookUpdated) {
        onBookUpdated(data.book);
      }
      notifyFeedback('success', 'Markdown regenerated via extract_order_pdf.py.');
      await loadMarkdown();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Markdown re-extraction failed.';
      setError(msg);
      notifyFeedback('error', msg);
    } finally {
      setReExtracting(false);
    }
  };

  const handleDownloadMarkdown = async () => {
    try {
      const hasRange = scope === 'section' && initialFromPage && initialToPage;
      const query = hasRange
        ? `?from=${encodeURIComponent(String(initialFromPage))}&to=${encodeURIComponent(String(initialToPage))}&download=true`
        : '?download=true';
      const response = await apiFetch(`/api/books/${encodeURIComponent(book.id)}/markdown${query}`);
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || 'Could not download Markdown file.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeTitle = book.title.replace(/[^A-Za-z0-9._-]+/g, '_');
      a.download = hasRange ? `${safeTitle}_p${initialFromPage}-${initialToPage}.md` : `${safeTitle}.md`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to download .md file.';
      setError(msg);
      notifyFeedback('error', msg);
    }
  };

  const handleJumpPage = (pageNum: number) => {
    setJumpPage(pageNum);
    const el = document.getElementById(`md-page-${pageNum}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const wordCount = useMemo(() => {
    const plain = markdown.replace(/<!--[\s\S]*?-->/g, ' ').trim();
    return plain ? plain.split(/\s+/).length : 0;
  }, [markdown]);

  if (!isOpen) return null;

  const hasSectionScope = Boolean(initialFromPage && initialToPage);
  const rangeLabel =
    scope === 'section' && initialFromPage && initialToPage
      ? `Pages ${initialFromPage}–${initialToPage}`
      : `Pages ${book.startPage}–${book.endPage}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Markdown reader: ${book.title}`}
      className="v-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 'clamp(8px, 2vw, 24px)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="v-modal-dialog"
        style={{
          width: '100%',
          maxWidth: 960,
          height: 'min(92vh, 900px)',
          background: 'var(--surface)',
          color: 'var(--text-primary)',
          borderRadius: 18,
          border: '1px solid var(--surface-border-bright)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: 'var(--shadow-spatial)',
        }}
      >
        {/* Seamless Header */}
        <header
          style={{
            padding: '14px 18px',
            background: 'var(--sage-bg)',
            borderBottom: '1px solid var(--sage-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'var(--sage-surface)',
                border: '1px solid var(--sage-border)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--sage-text)',
                flexShrink: 0,
              }}
            >
              <BookOpen size={17} />
            </span>
            <div style={{ minWidth: 0 }}>
              <h2
                style={{
                  margin: 0,
                  fontSize: 16,
                  fontWeight: 700,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {book.title}
              </h2>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                {book.author ? `${book.author} · ` : ''}
                {rangeLabel}
                {wordCount > 0 ? ` · ~${wordCount.toLocaleString()} words` : ''}
                {assetCount > 0 ? ` · ${assetCount} image${assetCount === 1 ? '' : 's'}` : ''}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {onAskAi && markdown.trim() && (
              <button
                type="button"
                className="v-pill-btn v-pill-btn-primary"
                onClick={() => {
                  onAskAi(
                    `Explain the key concepts briefly and concisely from "${book.title}" (${rangeLabel}):\n\n${markdown.slice(0, 6000)}`,
                  );
                }}
                style={{ padding: '6px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Sparkles size={13} />
                <span>Ask AI (Concise Concepts)</span>
              </button>
            )}
            <button
              type="button"
              className="v-pill-btn"
              disabled={!markdown || loading}
              onClick={() => void handleDownloadMarkdown()}
              style={{ padding: '6px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <Download size={13} />
              <span>.md</span>
            </button>
            <button
              type="button"
              className="v-pill-btn"
              disabled={reExtracting}
              onClick={() => void handleReExtract()}
              style={{ padding: '6px 12px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
              title="Re-run extract_order_pdf.py to regenerate Markdown and extracted images"
            >
              {reExtracting ? (
                <Loader2 size={13} style={{ animation: 'sams-action-spin .8s linear infinite' }} />
              ) : (
                <RefreshCw size={13} />
              )}
              <span>{reExtracting ? 'Extracting…' : 'Re-extract'}</span>
            </button>
            <button
              type="button"
              className="v-circle-btn"
              onClick={onClose}
              aria-label="Close Markdown reader"
              style={{ width: 34, height: 34 }}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Sub-toolbar */}
        <div
          style={{
            padding: '10px 18px',
            borderBottom: '1px solid var(--sage-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            background: 'var(--sage-surface)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`v-pill-btn ${viewMode === 'reader' ? 'v-pill-btn-primary' : ''}`}
              onClick={() => setViewMode('reader')}
              style={{ padding: '5px 11px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <FileText size={12} />
              <span>Markdown View</span>
            </button>
            <button
              type="button"
              className={`v-pill-btn ${viewMode === 'source' ? 'v-pill-btn-primary' : ''}`}
              onClick={() => setViewMode('source')}
              style={{ padding: '5px 11px', fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 5 }}
            >
              <Code2 size={12} />
              <span>Raw .md</span>
            </button>

            {hasSectionScope && (
              <button
                type="button"
                className="v-pill-btn"
                onClick={() => setScope(prev => (prev === 'section' ? 'full' : 'section'))}
                style={{ padding: '5px 11px', fontSize: 12 }}
              >
                {scope === 'section' ? 'Show Full Book' : `Filter pp. ${initialFromPage}–${initialToPage}`}
              </button>
            )}
          </div>

          {pages.length > 1 && viewMode === 'reader' && scope === 'full' && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--sage-text)', fontWeight: 600 }}>
              <span>Jump to:</span>
              <select
                value={jumpPage}
                onChange={(e) => handleJumpPage(Number(e.target.value))}
                style={{
                  padding: '5px 8px',
                  borderRadius: 8,
                  border: '1px solid var(--sage-border-strong)',
                  background: 'var(--surface)',
                  color: 'var(--text-primary)',
                  fontSize: 12,
                  maxWidth: 220,
                }}
              >
                {pages.map(p => (
                  <option key={p.pdfPage} value={p.pdfPage}>
                    Page {p.pdfPage}{p.headings?.[0] ? ` — ${p.headings[0].slice(0, 38)}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* Document Content (Sage Green Reading Surface) */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 'clamp(14px, 3vw, 28px)',
            lineHeight: 1.7,
            fontSize: 15,
            background: 'var(--sage-bg)',
          }}
        >
          {loading ? (
            <div style={{ textAlign: 'center', padding: '48px 16px', color: 'var(--text-muted)' }}>
              <Loader2 size={24} style={{ animation: 'sams-action-spin .8s linear infinite', margin: '0 auto 10px' }} />
              <div style={{ fontSize: 13 }}>Loading Markdown document…</div>
            </div>
          ) : error ? (
            <div style={{ padding: '24px 12px', display: 'grid', gap: 12, justifyItems: 'start' }}>
              <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 14 }}>{error}</p>
              <button
                type="button"
                className="v-pill-btn v-pill-btn-accent"
                disabled={reExtracting}
                onClick={() => void handleReExtract()}
                style={{ padding: '8px 14px', fontSize: 13 }}
              >
                {reExtracting ? 'Extracting Markdown…' : 'Run Markdown Extraction'}
              </button>
            </div>
          ) : !markdown.trim() ? (
            <div style={{ padding: '32px 12px', color: 'var(--text-muted)', fontSize: 14 }}>
              No Markdown content has been extracted yet. Click <strong>Re-extract</strong> above to generate it from the PDF.
            </div>
          ) : viewMode === 'source' ? (
            <pre
              style={{
                margin: 0,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                fontFamily: 'ui-monospace, Consolas, monospace',
                fontSize: 13,
                lineHeight: 1.65,
                color: 'var(--text-primary)',
              }}
            >
              {markdown}
            </pre>
          ) : (
            <article
              style={{
                maxWidth: 760,
                margin: '0 auto',
                width: '100%',
                background: 'var(--surface)',
                border: '1px solid var(--sage-border)',
                borderRadius: 14,
                padding: 'clamp(16px, 3vw, 26px)',
              }}
            >
              <FormattedMessage content={renderedMarkdown || markdown} />
            </article>
          )}
        </div>
      </div>
    </div>
  );
}
