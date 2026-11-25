'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Lock, Eye, EyeOff, ArrowRight, ShieldCheck, AlertTriangle } from 'lucide-react';
import { apiFetch } from '@/lib/api/apiClient';

interface MasterLockScreenProps {
  onUnlock: () => void;
  theme?: 'dark' | 'light';
}

export function MasterLockScreen({ onUnlock }: MasterLockScreenProps) {
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    // Brief delay so the mount animation has started before we focus
    const tid = setTimeout(() => inputRef.current?.focus(), 150);
    return () => clearTimeout(tid);
  }, []);

  async function handleUnlock(e?: React.FormEvent) {
    e?.preventDefault();
    if (!password.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.token) {
        localStorage.setItem('np_session_token', data.token);
        onUnlock();
      } else {
        setError(data?.error || 'Invalid master password.');
        inputRef.current?.select();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg || 'Connection error. Please try again.');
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
        backgroundImage: 'radial-gradient(ellipse at 50% -20%, rgba(200,221,160,0.055), transparent 50%)',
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
              background: 'var(--surface-elevated)',
              border: '1.5px solid var(--surface-border-bright)',
              boxShadow: '0 0 32px var(--accent-glow)',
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
              background: 'var(--text-primary)',
              border: '2px solid var(--bg-void)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: '0 2px 10px rgba(0,0,0,0.5)',
            }}
          >
            <Lock size={13} style={{ color: 'var(--ink)' }} />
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
            margin: '0 0 28px', maxWidth: '28ch', lineHeight: 1.5,
          }}
        >
          Protected workspace · Enter your master password
        </p>

        {/* Error */}
        {error && (
          <div
            id="lock-error"
            role="alert"
            style={{
              width: '100%', padding: '10px 14px', borderRadius: 12, marginBottom: 18,
              background: 'var(--surface-elevated)',
              border: '1px solid var(--surface-border-bright)',
              color: 'var(--text-primary)', fontSize: 12.5,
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
