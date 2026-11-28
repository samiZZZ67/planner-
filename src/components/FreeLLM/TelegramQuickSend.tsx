'use client';

import { useEffect, useState } from 'react';
import { Camera, Image as ImageIcon, Mic, Send, X, Clock } from 'lucide-react';
import { apiFetch } from '@/lib/api/apiClient';
import { BriefSchedulingModal } from '../Telegram/BriefSchedulingModal';
import { CameraCaptureModal } from '@/components/Common/CameraCaptureModal';

export function TelegramQuickSend({
  isPhone = false,
  anchor,
  showTrigger = true,
  isDragging = false,
  onTriggerPointerDown,
  shouldSuppressTriggerClick,
}: {
  isPhone?: boolean;
  anchor?: { x: number; y: number } | null;
  showTrigger?: boolean;
  isDragging?: boolean;
  onTriggerPointerDown?: (event: React.PointerEvent<HTMLButtonElement>) => void;
  shouldSuppressTriggerClick?: () => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [media, setMedia] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [isBriefModalOpen, setIsBriefModalOpen] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  const panelAboveAnchor = Boolean(anchor && anchor.y > viewportHeight * 0.55);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 7000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function sendMessage() {
    if ((!text.trim() && !media) || sending) return;
    if (media && text.length > 1024) {
      setError('Telegram image and voice captions are limited to 1,024 characters.');
      return;
    }
    setSending(true);
    setNotice('');
    setError('');
    try {
      const body = media ? new FormData() : JSON.stringify({ text });
      if (body instanceof FormData) {
        body.set('text', text);
        body.set('media', media!, media!.name);
      }
      const response = await apiFetch('/api/telegram/send', {
        method: 'POST',
        ...(body instanceof FormData ? {} : { headers: { 'Content-Type': 'application/json' } }),
        body,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Telegram could not send this message.');
      setText('');
      setMedia(null);
      setNotice(`Telegram accepted the ${data.kind === 'photo' ? 'image' : data.kind === 'voice' ? 'voice message' : 'message'} for ${data.channel}. Message ID: ${data.messageId}${data.receiptId ? ` · Receipt: ${data.receiptId}` : ''}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Telegram could not send this message.');
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      {open && <section
        role="dialog"
        aria-label="Send a message to the Telegram channel"
        style={{
          position: 'fixed',
          ...(anchor
            ? {
                left: Math.max(12, Math.min(anchor.x + 52 - 380, (typeof window === 'undefined' ? 0 : window.innerWidth) - 392)),
                ...(panelAboveAnchor
                  ? { bottom: Math.max(12, viewportHeight - anchor!.y + 8), maxHeight: Math.max(180, anchor!.y - 20) }
                  : { top: anchor.y + 60, maxHeight: Math.max(180, viewportHeight - anchor.y - 72) }),
              }
            : { right: isPhone ? 12 : 20, bottom: isPhone ? 154 : 88 }),
          zIndex: 91,
          width: isPhone ? 'min(360px, calc(100vw - 24px))' : 'min(380px, calc(100vw - 40px))',
          padding: 16,
          display: 'grid',
          overflowY: 'auto',
          gap: 12,
          borderRadius: 20,
          color: 'var(--text-primary)',
          background: 'var(--surface)',
          border: '1.5px solid var(--surface-border-bright)',
          boxShadow: 'var(--shadow-spatial)',
        }}
      >
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div><strong style={{ fontSize: 14 }}>Send to Telegram</strong><div style={{ color: 'var(--text-muted)', fontSize: 11, marginTop: 3 }}>Your bot posts text, images, and voice files to its configured channel.</div></div>
          <button type="button" onClick={() => setOpen(false)} aria-label="Close Telegram message" className="v-circle-btn" style={{ width: 26, height: 26 }}><X size={14} /></button>
        </header>

        {/* Auto Brief Scheduling Trigger & 1-Click Task Digest Quick Actions */}
        <button
          type="button"
          onClick={() => setIsBriefModalOpen(true)}
          className="v-pill-btn"
          style={{
            fontSize: 11,
            padding: '6px 12px',
            gap: 6,
            width: '100%',
            justifyContent: 'center',
            background: 'var(--sage-surface)',
            borderColor: 'var(--sage-border)',
            color: 'var(--sage-text)',
            fontWeight: 600,
          }}
        >
          <Clock size={12} color="var(--sage-accent)" />
          <span>⏰ Auto Brief Schedule (08:00 & 20:00 EAT)</span>
        </button>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={sending}
            onClick={async () => {
              setSending(true);
              setError('');
              setNotice('');
              try {
                const res = await apiFetch('/api/telegram/task-alerts', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'morning_briefing' }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Failed to send morning briefing');
                setNotice(`🌅 Morning briefing sent to ${data.channel || '@SamSpac'}! (ID: ${data.messageId})`);
              } catch (e: any) {
                setError(e?.message || 'Could not send morning briefing');
              } finally {
                setSending(false);
              }
            }}
            className="v-pill-btn"
            style={{ fontSize: 11, padding: '4px 10px', gap: 4 }}
          >
            🌅 Send Morning Briefing
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={async () => {
              setSending(true);
              setError('');
              setNotice('');
              try {
                const res = await apiFetch('/api/telegram/task-alerts', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ action: 'evening_review' }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Failed to send evening review');
                setNotice(`🌙 Evening review sent to ${data.channel || '@SamSpac'}! (ID: ${data.messageId})`);
              } catch (e: any) {
                setError(e?.message || 'Could not send evening review');
              } finally {
                setSending(false);
              }
            }}
            className="v-pill-btn"
            style={{ fontSize: 11, padding: '4px 10px', gap: 4 }}
          >
            🌙 Send Evening Review
          </button>
        </div>

        <textarea
          autoFocus
          value={text}
          maxLength={media ? 1024 : 3500}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void sendMessage(); } }}
          placeholder={media ? 'Optional caption for the attachment…' : 'Type the exact message to post…'}
          aria-label={media ? 'Optional Telegram caption' : 'Telegram message text'}
          style={{ width: '100%', minHeight: 118, maxHeight: 280, resize: 'vertical', borderRadius: 12, border: '1.5px solid var(--surface-border)', padding: 11, background: 'var(--surface-elevated)', color: 'var(--text-primary)', fontFamily: 'inherit', fontSize: 13, lineHeight: 1.5, outline: 'none' }}
        />
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 7 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 11px', borderRadius: 10, border: '1px solid var(--sage-border)', background: 'var(--sage-bg)', color: 'var(--sage-text)', fontSize: 12, cursor: 'pointer' }}>
            <ImageIcon size={14} /> Add image
            <input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden onChange={event => { setMedia(event.target.files?.[0] || null); setError(''); event.currentTarget.value = ''; }} />
          </label>
          <button
            type="button"
            onClick={() => setIsCameraOpen(true)}
            disabled={sending}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 11px', borderRadius: 10, border: '1px solid var(--sage-border)', background: 'var(--sage-bg)', color: 'var(--sage-text)', fontSize: 12, cursor: 'pointer' }}
          >
            <Camera size={14} /> Use Camera
          </button>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 11px', borderRadius: 10, border: '1px solid var(--sage-border)', background: 'var(--sage-bg)', color: 'var(--sage-text)', fontSize: 12, cursor: 'pointer' }}>
            <Mic size={14} /> Add voice
            <input type="file" accept="audio/ogg,audio/mpeg,audio/mp4,audio/x-m4a,.ogg,.mp3,.m4a" hidden onChange={event => { setMedia(event.target.files?.[0] || null); setError(''); event.currentTarget.value = ''; }} />
          </label>
          {media && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, maxWidth: '100%', color: 'var(--text-primary)', fontSize: 11, overflowWrap: 'anywhere' }}><b>{media.type.startsWith('image/') ? 'Image:' : 'Voice:'}</b> {media.name}<button type="button" aria-label="Remove attachment" onClick={() => { setMedia(null); setError(''); }} style={{ border: 0, background: 'transparent', color: 'var(--text-muted)', padding: 2, cursor: 'pointer' }}><X size={13} /></button></span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>{text.length}/{media ? 1024 : 3500} characters · Ctrl+Enter to send</span>
          <button type="button" onClick={() => void sendMessage()} disabled={(!text.trim() && !media) || sending} className="v-pill-btn v-pill-btn-primary" style={{ padding: '7px 14px', minHeight: 36, fontSize: 12 }}><Send size={13} />{sending ? 'Sending…' : media?.type.startsWith('image/') ? 'Send image' : media ? 'Send voice' : 'Send'}</button>
        </div>
        {notice && <p role="status" style={{ margin: 0, color: 'var(--text-primary)', fontSize: 12 }}>{notice}</p>}
        {error && <p role="alert" style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 12 }}>{error}</p>}
      </section>}
      {showTrigger && <button
        type="button"
        onPointerDown={onTriggerPointerDown}
        onClick={event => { if (isDragging || shouldSuppressTriggerClick?.()) { event.preventDefault(); return; } setOpen(value => !value); setError(''); }}
        aria-label={open ? 'Close Telegram message button' : 'Open Telegram message button'}
        aria-expanded={open}
        title="Send a message to Telegram"
        className="freellm-telegram-trigger"
        style={{
          position: 'fixed',
          ...(anchor
            ? { left: anchor.x + 29, top: anchor.y + 28 }
            : { right: isPhone ? 98 : 110, bottom: isPhone ? 106 : 50 }),
          zIndex: 90,
          width: 48,
          height: 48,
          borderRadius: '50%',
          border: '1.5px solid var(--action-primary-border-strong)',
          background: 'var(--action-primary)',
          color: 'var(--action-ink)',
          boxShadow: 'var(--shadow-btn)',
          fontSize: 11,
          fontWeight: 800,
          cursor: isDragging ? 'grabbing' : 'pointer',
          padding: 0,
          display: 'grid',
          placeItems: 'center',
          touchAction: 'none',
        }}
      ><Send size={18} aria-hidden="true" /></button>}

      <BriefSchedulingModal
        isOpen={isBriefModalOpen}
        onClose={() => setIsBriefModalOpen(false)}
        isPhone={isPhone}
      />

      <CameraCaptureModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        title="Capture Photo for Telegram"
        confirmLabel="Attach Photo"
        onCapture={file => {
          setMedia(file);
          setError('');
        }}
      />
    </>
  );
}
