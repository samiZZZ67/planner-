'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Lock, Eye, EyeOff, ArrowRight, ShieldCheck, AlertTriangle, WifiOff, CheckCircle2 } from 'lucide-react';
import { apiFetch, storeSessionToken } from '@/lib/api/apiClient';
import {
  loadOfflinePasswordVerifier,
  syncOfflinePasswordVerifier,
  verifyOfflinePassword,
} from '@/lib/auth/offlineAuth';

interface MasterLockScreenProps {
  onUnlock: (options?: { offline?: boolean }) => void;
}

export function MasterLockScreen({ onUnlock }: MasterLockScreenProps) {
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [offlineReady, setOfflineReady] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Brief delay so the mount animation has started before we focus
    const tid = setTimeout(() => inputRef.current?.focus(), 150);
    let cancelled = false;
    void loadOfflinePasswordVerifier().then(verifier => {
      if (!cancelled) setOfflineReady(Boolean(verifier));
    });

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      cancelled = true;
      clearTimeout(tid);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  async function tryOfflineUnlock(candidate: string, unreachableMessage?: string): Promise<boolean> {
    const result = await verifyOfflinePassword(candidate);
    if (result.ok) {
      onUnlock({ offline: true });
      return true;
    }
    if (result.reason === 'not_configured') {
      setError(
        unreachableMessage ||
          'Offline password is not synced on this device yet. Connect online once and unlock to enable offline login.'
      );
    } else {
      setError('Invalid master password.');
      inputRef.current?.select();
    }
    return false;
  }

  async function handleUnlock(e?: React.FormEvent) {
    e?.preventDefault();
    const trimmed = password.trim();
    if (!trimmed || loading) return;
    setLoading(true);
    setError('');
    try {
      const online = typeof navigator === 'undefined' ? true : navigator.onLine;
      if (!online) {
        await tryOfflineUnlock(trimmed);
        return;
      }

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 6000);
      try {
        const res = await apiFetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: trimmed }),
          signal: controller.signal,
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data?.token) {
          storeSessionToken(data.token);
          await syncOfflinePasswordVerifier(trimmed);
          setOfflineReady(true);
          onUnlock({ offline: false });
          return;
        }
        if (res.status >= 500) {
          await tryOfflineUnlock(
            trimmed,
            data?.error || 'Server temporarily unavailable and no offline password is synced on this device.'
          );
          return;
        }
        setError(data?.error || 'Invalid master password.');
        inputRef.current?.select();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await tryOfflineUnlock(
          trimmed,
          offlineReady ? msg : 'Unable to reach server and offline password is not synced yet. Try again when online.'
        );
      } finally {
        window.clearTimeout(timeoutId);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 100,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 'max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom))',
        background: 'var(--bg-void)',
      }}
    >
      <div className="vision-room-bg" />

      <div
        className="v-card"
        style={{
          width: '100%', maxWidth: 400,
          padding: '40px 32px',
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          position: 'relative', zIndex: 10,
          borderRadius: 18,
          animation: 'vScaleIn 0.28s cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        {/* Logo badge */}
        <div style={{ position: 'relative', marginBottom: 24 }}>
          <div
            style={{
              width: 76, height: 76, borderRadius: '50%', overflow: 'hidden', padding: 4,
              background: 'var(--sage-surface)',
              border: '2px solid var(--sage-border-strong)',
              boxShadow: 'var(--shadow-card)',
            }}
          >
            <img
              src="/icons/icon-192.png"
              alt="Sam'Space"
              style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }}
            />
          </div>
          {/* Lock badge */}
          <div
            style={{
              position: 'absolute', bottom: -4, right: -4,
              width: 26, height: 26, borderRadius: '50%',
              background: 'var(--action-primary)',
              border: '2px solid var(--surface)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: 'var(--shadow-btn)',
            }}
          >
            <Lock size={13} style={{ color: 'var(--action-ink)' }} />
          </div>
        </div>

        {/* Title */}
        <h1
          style={{
            fontSize: 26, fontWeight: 700, letterSpacing: '0.03em',
            margin: '0 0 6px', color: 'var(--text-primary)', textAlign: 'center',
            fontFamily: 'var(--font-heading)',
          }}
        >
          Sam&rsquo;Space
        </h1>
        <p
          style={{
            fontSize: 13, color: 'var(--text-muted)', textAlign: 'center',
            margin: '0 0 12px', maxWidth: '28ch', lineHeight: 1.5,
          }}
        >
          Protected workspace · Enter your master password
        </p>

        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 12px',
            borderRadius: 999,
            marginBottom: 20,
            fontSize: 11.5,
            fontWeight: 600,
            background: 'var(--sage-bg)',
            border: '1px solid var(--sage-border)',
            color: 'var(--text-secondary)',
          }}
        >
          {!isOnline ? (
            <>
              <WifiOff size={12} style={{ color: 'var(--sage-text)', flexShrink: 0 }} />
              <span>
                {offlineReady
                  ? 'Offline mode · Synced password unlock ready'
                  : 'Offline mode · Unlock online once to sync password'}
              </span>
            </>
          ) : (
            <>
              <CheckCircle2 size={12} style={{ color: 'var(--sage-text)', flexShrink: 0 }} />
              <span>
                {offlineReady
                  ? 'Offline password synced · 5h saved session'
                  : 'Online unlock will sync offline password'}
              </span>
            </>
          )}
        </div>

        {/* Error */}
        {error && (
          <div
            id="lock-error"
            role="alert"
            style={{
              width: '100%', padding: '10px 14px', borderRadius: 12, marginBottom: 18,
              background: 'var(--action-primary-soft)',
              border: '1px solid var(--action-primary-border)',
              color: 'var(--action-primary-text)', fontSize: 12.5, fontWeight: 600,
              display: 'flex', alignItems: 'center', gap: 8,
            }}
          >
            <AlertTriangle size={14} style={{ flexShrink: 0 }} />
            {error}
          </div>
        )}

        {/* Form */}
        <form
          onSubmit={handleUnlock}
          style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 14 }}
          aria-label="Unlock form"
        >
          <div style={{ position: 'relative', width: '100%' }}>
            <input
              ref={inputRef}
              type={showPwd ? 'text' : 'password'}
              value={password}
              onChange={e => { setPassword(e.target.value); if (error) setError(''); }}
              placeholder="Master password…"
              className="v-input"
              style={{ fontSize: 14, padding: '12px 44px 12px 16px', minHeight: 48 }}
              disabled={loading}
              autoComplete="current-password"
              aria-label="Master password"
              aria-describedby={error ? 'lock-error' : undefined}
            />
            <button
              type="button"
              onClick={() => setShowPwd(p => !p)}
              style={{
                position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)',
                background: 'none', border: 'none', color: 'var(--text-muted)',
                cursor: 'pointer', padding: 6, display: 'flex',
              }}
              aria-label={showPwd ? 'Hide password' : 'Show password'}
            >
              {showPwd ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>

          <button
            type="submit"
            disabled={!password.trim() || loading}
            className="v-pill-btn v-pill-btn-primary"
            style={{ width: '100%', padding: '13px', fontSize: 14, fontWeight: 700, gap: 8, minHeight: 48 }}
            aria-busy={loading}
          >
            {loading ? (
              <>
                <span
                  style={{
                    width: 15, height: 15, borderRadius: '50%',
                    border: '2px solid color-mix(in srgb, var(--ink) 35%, transparent)', borderTopColor: 'var(--ink)',
                    display: 'inline-block', animation: 'spin 0.7s linear infinite',
                    flexShrink: 0,
                  }}
                />
                Verifying…
              </>
            ) : (
              <>
                <ShieldCheck size={16} />
                Unlock Workspace
                <ArrowRight size={15} />
              </>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
