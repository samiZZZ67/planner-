'use client';

import React from 'react';
import { useSync } from '@/lib/sync/useSync';
import { useTimer } from '@/lib/timer/useTimer';
import {
  WifiOff, RefreshCw, CheckCircle2, Clock, AlertTriangle,
  Moon, Sun, Lock, Play, Pause, Square, Save, Settings, Menu, X,
} from 'lucide-react';

interface HeaderProps {
  onOpenLogin: () => void;
  isPC: boolean;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenAIChat?: () => void;
  onLockSession?: () => void;
  onOpenSettings?: () => void;
  showMenuButton?: boolean;
  isMenuOpen?: boolean;
  onToggleMenu?: () => void;
  menuControlsId?: string;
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
            borderColor: 'var(--surface-border-bright)', gap: 4,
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
  showMenuButton, isMenuOpen, onToggleMenu, menuControlsId,
}: HeaderProps) {
  const [avatarUrl, setAvatarUrl] = React.useState('/icons/icon-192.png');

  React.useEffect(() => {
    const saved = localStorage.getItem('np_sams_ai_avatar');
    if (saved) setAvatarUrl(saved);
  }, []);

  const sync = useSync();
  const { activeTimer, formattedCountdown, isFocus, isTimerRunning, pauseTimer, resumeTimer, stopTimer } = useTimer();

  return (
    <header className={`app-header ${isPC ? 'is-desktop' : 'is-mobile'}`}>
      {/* ── Logo / AI Chat Trigger ── */}
      <div className="app-header__identity">
        {showMenuButton && onToggleMenu && (
          <button
            type="button"
            onClick={onToggleMenu}
            className={`v-circle-btn header-nav-toggle${isMenuOpen ? ' active' : ''}`}
            style={{ width: 38, height: 38 }}
            aria-expanded={Boolean(isMenuOpen)}
            aria-controls={menuControlsId}
            aria-label={isMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            title={isMenuOpen ? 'Close menu' : 'Navigation menu'}
          >
            {isMenuOpen ? <X size={17} aria-hidden="true" /> : <Menu size={17} aria-hidden="true" />}
          </button>
        )}
        <button
          type="button"
          onClick={onOpenAIChat}
          className="app-brand"
          title="Open Sam's AI"
          aria-label="Open Sam's AI"
        >
          <span className="app-brand__avatar">
            <img
              src={avatarUrl}
              alt=""
              aria-hidden
              onError={() => setAvatarUrl('/icons/icon-192.png')}
            />
          </span>
          <span className="app-brand__copy">
            <span className="app-brand__name">Sam&rsquo;Space</span>
            <span className="app-brand__tagline">Personal workspace</span>
          </span>
        </button>

        {/* ── Active Pomodoro Pill (PC) ── */}
        {isPC && activeTimer && (
          <div className="app-header__timer">
            <span className={`timer-state-dot${isFocus ? '' : ' is-break'}`} aria-hidden="true" />
            <span className="app-header__timer-label">{activeTimer.taskTitle}</span>
            <span
              className="app-header__timer-count"
              role="timer"
              aria-live="off"
              aria-label={`${isFocus ? 'Focus' : 'Break'} timer, ${formattedCountdown} remaining`}
            >
              {formattedCountdown}
            </span>
            <div className="app-header__timer-controls">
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
      </div>

      {/* ── Right Controls ── */}
      <div className="app-header__controls">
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


