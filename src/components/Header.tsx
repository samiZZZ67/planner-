'use client';

import React from 'react';
import { useSync } from '@/lib/sync/useSync';
import { useTimer } from '@/lib/timer/useTimer';
import {
  WifiOff, RefreshCw, CheckCircle2, Clock, AlertTriangle,
  Moon, Sun, Lock, Play, Pause, Square, Save, Settings,
} from 'lucide-react';

interface HeaderProps {
  onOpenLogin: () => void;
  isPC: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenAIChat?: () => void;
  onLockSession?: () => void;
  onOpenSettings?: () => void;
}

/** Format seconds as "1m 30s" or "45s" */
function fmtSeconds(sec?: number) {
  if (!sec || sec <= 0) return '0s';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

/** Format a timestamp as "HH:MM" */
function fmtTime(ts: number | null) {
  if (!ts) return 'Never';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function SyncBadge({
  sync,
  onOpenLogin,
}: {
  sync: ReturnType<typeof useSync>;
  onOpenLogin: () => void;
}) {
  const isAuthError =
    sync.status === 'auth_required' ||
    (sync.errorMessage &&
      (sync.errorMessage.toLowerCase().includes('login') ||
        sync.errorMessage.toLowerCase().includes('auth')));

  if (isAuthError) {
    return (
      <button
        type="button"
        onClick={onOpenLogin}
        className="v-pill-btn v-pill-btn-accent"
        style={{ padding: '5px 13px', fontSize: 11, minHeight: 32, gap: 5 }}
        title="Log in to enable cloud sync"
        aria-label="Log in to sync"
      >
        <Lock size={12} />
        Login to Sync
      </button>
    );
  }

  if (sync.warningIfStale || sync.errorMessage) {
    return (
      <div style={{ display: 'flex', gap: 6 }}>
        <div
          className="v-pill-btn"
          style={{
            padding: '5px 11px', fontSize: 11, minHeight: 32,
            borderColor: 'rgba(255,255,255,0.32)', gap: 4,
            animation: 'timerPulse 2s ease-in-out infinite',
          }}
          title={sync.errorMessage || 'Save error — click Retry'}
        >
          <AlertTriangle size={11} />
          Error saving
        </div>
        <button
          type="button"
          onClick={() => sync.triggerSync()}
          className="v-pill-btn v-pill-btn-primary"
          style={{ padding: '5px 11px', fontSize: 11, minHeight: 32, gap: 4 }}
          aria-label="Retry sync"
        >
          <Save size={11} />
          Retry
        </button>
      </div>
    );
  }

  if (sync.status === 'offline') {
    return (
      <div
        className="v-pill-btn"
        style={{ padding: '5px 11px', fontSize: 11, minHeight: 32, color: 'var(--text-muted)', gap: 4 }}
        title="You're offline — data saved locally"
      >
        <WifiOff size={11} />
        Offline
      </div>
    );
  }

  if (sync.status === 'syncing') {
    return (
      <div
        className="v-pill-btn"
        style={{ padding: '5px 13px', fontSize: 11, minHeight: 32, gap: 5 }}
        aria-label="Saving…"
      >
        <RefreshCw size={11} style={{ animation: 'spin 1s linear infinite' }} />
        Saving…
      </div>
    );
  }

  if (sync.status === 'changes_waiting') {
    return (
      <div style={{ display: 'flex', gap: 6 }}>
        <div
          className="v-pill-btn"
          style={{ padding: '5px 11px', fontSize: 11, minHeight: 32, color: 'var(--text-secondary)', gap: 4 }}
          title={`Auto-saves in ${fmtSeconds(sync.secondsUntilSync)}`}
        >
          <Clock size={11} />
          Unsaved · {fmtSeconds(sync.secondsUntilSync)}
        </div>
        <button
          type="button"
          onClick={() => sync.triggerSync()}
          className="v-pill-btn v-pill-btn-primary"
          style={{ padding: '5px 11px', fontSize: 11, minHeight: 32, gap: 4, fontWeight: 700 }}
          title="Save now"
          aria-label="Save now"
        >
          <Save size={11} />
          Save
        </button>
      </div>
    );
  }

  // idle / synced
  return (
    <div
      className="v-pill-btn"
      style={{ padding: '5px 13px', fontSize: 11, minHeight: 32, gap: 4 }}
      title={sync.lastSyncedAt ? `Last saved: ${fmtTime(sync.lastSyncedAt)}` : 'All changes saved'}
    >
      <CheckCircle2 size={11} />
      Saved
    </div>
  );
}

export function Header({
  onOpenLogin, isPC, theme, onToggleTheme,
  onOpenAIChat, onLockSession, onOpenSettings,
}: HeaderProps) {
  const [avatarUrl, setAvatarUrl] = React.useState('/icons/icon-192.png');

  React.useEffect(() => {
    const saved = localStorage.getItem('np_sams_ai_avatar');
    if (saved) setAvatarUrl(saved);
  }, []);

  const sync = useSync();
  const { activeTimer, formattedCountdown, isFocus, isTimerRunning, pauseTimer, resumeTimer, stopTimer } = useTimer();

  return (
    <header
      style={{
        width: '100%',
        maxWidth: 980,
        margin: '0 auto',
        padding: isPC ? '20px 24px 10px' : '12px 16px 6px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        position: 'relative',
        zIndex: 40,
        flexWrap: 'wrap',
      }}
    >
      {/* ── Logo / AI Chat Trigger ── */}
      <button
        type="button"
        onClick={onOpenAIChat}
        className="v-pill-btn"
        style={{ padding: '6px 16px', minHeight: 38, cursor: 'pointer', gap: 10 }}
        title="Open Sam's AI"
        aria-label="Open Sam's AI"
      >
        <span
          style={{
            width: 22, height: 22, borderRadius: '50%', overflow: 'hidden', flexShrink: 0,
            border: '1.5px solid var(--surface-border-bright)',
            boxShadow: '0 0 10px var(--accent-glow)',
          }}
        >
          <img
            src={avatarUrl}
            alt=""
            aria-hidden
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            onError={() => setAvatarUrl('/icons/icon-192.png')}
          />
        </span>
        <span style={{ fontSize: 16, fontWeight: 700, letterSpacing: '0.03em', fontFamily: 'var(--font-heading)' }}>
          Sam&rsquo;Space
        </span>
      </button>

      {/* ── Active Pomodoro Pill (PC) ── */}
      {activeTimer && (
        <div
          className="v-pill-btn"
          style={{
            padding: '6px 12px 6px 10px', minHeight: 38,
            borderColor: isFocus ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.14)',
            background: isFocus ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.055)',
            gap: 8, flexWrap: 'nowrap',
          }}
          aria-label={`Pomodoro timer: ${activeTimer.taskTitle}`}
        >
          <span
            style={{
              width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
              background: isFocus ? '#fff' : 'var(--text-muted)',
              animation: 'timerPulse 1.4s ease-in-out infinite',
            }}
          />
          <span
            style={{
              fontSize: 12, fontWeight: 600, maxWidth: 110,
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              color: 'var(--text-primary)',
            }}
          >
            {activeTimer.taskTitle}
          </span>
          <span
            style={{
              fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 800, flexShrink: 0,
              color: isFocus ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            {isFocus ? '🎯' : '☕'} {formattedCountdown}
          </span>
          <div style={{ display: 'flex', gap: 4, flexShrink: 0, marginLeft: 2 }}>
            <button
              type="button"
              onClick={isTimerRunning ? pauseTimer : resumeTimer}
              className="v-circle-btn"
              style={{ width: 26, height: 26 }}
              aria-label={isTimerRunning ? 'Pause timer' : 'Resume timer'}
            >
              {isTimerRunning ? <Pause size={11} /> : <Play size={11} />}
            </button>
            <button
              type="button"
              onClick={stopTimer}
              className="v-circle-btn"
              style={{ width: 26, height: 26 }}
              aria-label="Stop timer"
            >
              <Square size={11} />
            </button>
          </div>
        </div>
      )}

      {/* ── Right Controls ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
        <SyncBadge sync={sync} onOpenLogin={onOpenLogin} />

        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="v-circle-btn"
            style={{ width: 36, height: 36 }}
            aria-label="Settings"
            title="Settings"
          >
            <Settings size={14} />
          </button>
        )}

        <button
          type="button"
          onClick={onLockSession ?? onOpenLogin}
          className="v-circle-btn"
          style={{ width: 36, height: 36 }}
          aria-label="Lock session"
          title="Lock"
        >
          <Lock size={14} />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="v-circle-btn"
          style={{ width: 36, height: 36 }}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
        >
          {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </div>
    </header>
  );
}


