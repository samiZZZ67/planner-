'use client';

import React, {
  useState, useEffect, useRef, useCallback, lazy, Suspense,
} from 'react';
import { seedDefaultSectionsIfEmpty, requestPersistentStorage } from '@/lib/db';
import { registerServiceWorker } from '@/lib/pwa/registerSw';
import { useDeviceType } from '@/lib/hooks/useDeviceType';
import { useKeyboardShortcuts } from '@/lib/hooks/useKeyboardShortcuts';
import { useTimer } from '@/lib/timer/useTimer';
import { getTraditionalDayDate } from '@/lib/date/ethiopianTime';
import { apiFetch } from '@/lib/api/apiClient';
import {
  SESSION_LOCKED_KEY,
  SESSION_LOGOUT_SIGNAL_KEY,
  clearSavedSessionState,
  clearStoredSessionToken,
  getLastActivityTimestamp,
  getStoredSessionToken,
  hasSessionIdleExpired,
  isOfflineSessionActive,
  isSessionLocked,
  markSessionLocked,
  markSessionUnlocked,
  recordSessionActivity,
  resolveStartupAuthState,
} from '@/lib/auth/offlineAuth';
import { disconnectSocket, refreshSocketAuthorization } from '@/lib/sync/socketClient';
import { syncEngine } from '@/lib/sync/syncEngine';

/* ── Navigation (eager — tiny, needed immediately) ── */
import { X } from 'lucide-react';
import { Header } from '@/components/Header';
import { PCSidebar, NAV_GROUPS } from '@/components/Navigation/PCSidebar';
import { PhoneTabBar, type TabType } from '@/components/Navigation/PhoneTabBar';
import { UpdateBanner } from '@/components/Navigation/UpdateBanner';
import { MasterLockScreen } from '@/components/Auth/MasterLockScreen';
import { LoginModal } from '@/components/Modals/LoginModal';
import { ActionFeedbackHost } from '@/components/Shared/ActionFeedbackHost';
import { ErrorBoundary } from '@/components/Shared/ErrorBoundary';
import { ScreenSkeleton } from '@/components/Shared/ScreenSkeleton';
import { SelectionAIButton } from '@/components/Chat/SelectionAIButton';

/* ── Screens (lazy — split at route level) ── */
const TodoListScreen    = lazy(() => import('@/components/TodoList/TodoListScreen').then(m => ({ default: m.TodoListScreen })));
const DayPlannerScreen  = lazy(() => import('@/components/Plan/DayPlannerScreen').then(m => ({ default: m.DayPlannerScreen })));
const WeeklyPlanScreen  = lazy(() => import('@/components/Weekly/WeeklyPlanScreen').then(m => ({ default: m.WeeklyPlanScreen })));
const MonthlyPlanScreen = lazy(() => import('@/components/Monthly/MonthlyPlanScreen').then(m => ({ default: m.MonthlyPlanScreen })));
const AddTaskScreen     = lazy(() => import('@/components/AddTask/AddTaskScreen').then(m => ({ default: m.AddTaskScreen })));
const NoteScreen        = lazy(() => import('@/components/Note/NoteScreen').then(m => ({ default: m.NoteScreen })));
const DiaryScreen       = lazy(() => import('@/components/Diary/DiaryScreen').then(m => ({ default: m.DiaryScreen })));
const CategoryScreen    = lazy(() => import('@/components/Category/CategoryScreen').then(m => ({ default: m.CategoryScreen })));
const BookPlannerScreen = lazy(() => import('@/components/Books/BookPlannerScreen').then(m => ({ default: m.BookPlannerScreen })));
const AnalyticsScreen   = lazy(() => import('@/components/Analytics/AnalyticsScreen').then(m => ({ default: m.AnalyticsScreen })));
const SettingsScreen    = lazy(() => import('@/components/Settings/SettingsScreen').then(m => ({ default: m.SettingsScreen })));
const AIChatPanel       = lazy(() => import('@/components/Chat/AIChatPanel').then(m => ({ default: m.AIChatPanel })));

/* ─────────────────────────────────────────────────── */

function getTodayDate(): string {
  if (typeof window === 'undefined') return '';
  const mode = localStorage.getItem('np_calendar_mode');
  return mode === 'gregorian'
    ? new Date().toLocaleDateString('en-CA')
    : getTraditionalDayDate(new Date(), 'Africa/Addis_Ababa');
}

const VALID_TABS: TabType[] = [
  'todo', 'plan', 'weekly', 'monthly', 'add_task',
  'note', 'diary', 'category', 'books', 'analytics', 'settings',
];

const TAB_LABELS: Record<TabType, string> = {
  todo: 'To-Do List', plan: 'Day Planner', weekly: 'Weekly Plan', monthly: 'Monthly Plan',
  add_task: 'Add Task', note: 'Notes', diary: 'Diary', category: 'Categories',
  books: 'Book Planner', analytics: 'Analytics', settings: 'Settings',
};

const TABS_WITH_SCREEN_HEADING = new Set<TabType>(['diary', 'analytics', 'settings']);

/* Spinner shown while a lazy chunk loads */
function TabSpinner() {
  return (
    <div style={{ padding: '32px 0' }}>
      <ScreenSkeleton rows={3} showHeader={false} />
    </div>
  );
}

/* ─────────────────────────────────────────────────── */

export default function SamsSpaceApp() {
  const { isPhone, isPC } = useDeviceType();
  const {
    isTimerRunning, pauseTimer, resumeTimer,
    startTimer, stopTimer, activeTimer,
  } = useTimer();

  /* ── App State ── */
  const [isMounted,       setIsMounted]       = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean | null>(null);
  const [currentTab,      setCurrentTab]      = useState<TabType>('todo');
  const [currentDate,     setCurrentDate]     = useState<string>('');
  const [focusTaskId,     setFocusTaskId]     = useState<string | null>(null);
  const [isLoginOpen,     setIsLoginOpen]     = useState(false);
  const [isAIChatOpen,       setIsAIChatOpen]       = useState(false);
  const [isChatMaximized,    setIsChatMaximized]    = useState(false);
  const [pendingChatContext, setPendingChatContext] = useState<{ id: number; text: string } | null>(null);
  const contextSeqRef = useRef(0);
  const [isSidebarPinned,    setIsSidebarPinned]    = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [avatarUrl,       setAvatarUrl]       = useState('/icons/icon-192.png');
  const [returnBookId,    setReturnBookId]    = useState<string | null>(null);
  const [returnAssignId,  setReturnAssignId]  = useState<string | null>(null);

  const lockAuthSession = useCallback((broadcast: boolean = true) => {
    if (broadcast) {
      markSessionLocked();
    }
    disconnectSocket();
    setIsAuthenticated(false);
  }, []);

  const clearAuthSession = useCallback((revokeSharedCredentials: boolean) => {
    disconnectSocket();
    setIsAuthenticated(false);
    if (!revokeSharedCredentials) return;

    const token = getStoredSessionToken();
    clearSavedSessionState();
    void apiFetch('/api/logout', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).catch(() => undefined);
  }, []);

  const beginAuthSession = useCallback((options?: { offline?: boolean }) => {
    markSessionUnlocked({ offline: options?.offline });
    setIsAuthenticated(true);
    if (typeof navigator === 'undefined' || navigator.onLine) {
      refreshSocketAuthorization();
      void syncEngine.triggerSync();
    }
  }, []);

  /* ── Draggable AI Button ── */
  const [btnPos,    setBtnPos]    = useState<{ x: number; y: number } | null>(null);
  const [isDragging,setIsDragging]= useState(false);
  const dragRef = useRef<{
    startX: number; startY: number; origX: number; origY: number; moved: boolean;
  } | null>(null);

  const clamp = useCallback((x: number, y: number) => {
    const size = 50, m = 12;
    return {
      x: Math.max(m, Math.min(window.innerWidth  - size - m, x)),
      y: Math.max(m, Math.min(window.innerHeight - size - m, y)),
    };
  }, []);

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const pos = btnPos ?? clamp(
      window.innerWidth  - (isPhone ? 64 : 76),
      window.innerHeight - (isPhone ? 132 : 76),
    );
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y, moved: false };

    const onMove = (ev: PointerEvent) => {
      if (!dragRef.current || ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX - dragRef.current.startX;
      const dy = ev.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) {
        dragRef.current.moved = true;
        setIsDragging(true);
        setBtnPos(clamp(dragRef.current.origX + dx, dragRef.current.origY + dy));
      }
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      cleanup();
      setIsDragging(false);
      if (dragRef.current && !dragRef.current.moved) setIsAIChatOpen(true);
      dragRef.current = null;
    };
    const onCancel = () => { cleanup(); setIsDragging(false); dragRef.current = null; };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup',   onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onCancel);
    };
    window.addEventListener('pointermove',   onMove);
    window.addEventListener('pointerup',     onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onCancel);
  }, [btnPos, clamp, isPhone]);

  /* ── Init ── */
  useEffect(() => {
    setIsMounted(true);
    setCurrentDate(getTodayDate());

    const onResize = () => setBtnPos(p => p ? clamp(p.x, p.y) : null);
    window.addEventListener('resize', onResize);

    /* Deep-link params */
    const params = new URLSearchParams(window.location.search);
    const quizId      = params.get('quiz');
    const tabParam    = params.get('tab');
    const bookId      = params.get('bookId');
    const assignId    = params.get('assignmentId');

    if (quizId) {
      const clean = new URL(window.location.href);
      clean.searchParams.delete('quiz');
      window.history.replaceState({}, '', clean.pathname + (clean.search || ''));
      const returnTo = `/?tab=books&assignmentId=${encodeURIComponent(quizId)}`;
      window.location.replace(`/quiz?assignmentId=${encodeURIComponent(quizId)}&returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }

    if (tabParam === 'books' && assignId) {
      if (bookId) setReturnBookId(bookId);
      setReturnAssignId(assignId);
    }
    if (tabParam && VALID_TABS.includes(tabParam as TabType)) {
      setCurrentTab(tabParam as TabType);
    }

    registerServiceWorker();
    requestPersistentStorage();
    seedDefaultSectionsIfEmpty();

    setIsSidebarPinned(localStorage.getItem('np_sidebar_pinned') === 'true');

    const savedAvatar = localStorage.getItem('np_sams_ai_avatar');
    if (savedAvatar) setAvatarUrl(savedAvatar);

    /* Navigation events (both namespaces for compat) */
    const handleNav = (e: Event) => {
      const { tab, date } = (e as CustomEvent)?.detail ?? {};
      if (tab && VALID_TABS.includes(tab)) setCurrentTab(tab as TabType);
      if (date) setCurrentDate(date);
    };
    const handleTimer = (e: Event) => {
      const d = (e as CustomEvent)?.detail;
      if (!d) return;
      if (d.action === 'start')  startTimer(d.taskId, d.taskTitle, d.minutes ?? 25);
      if (d.action === 'pause')  pauseTimer();
      if (d.action === 'stop')   stopTimer();
    };

    const handleAskAi = (e: Event) => {
      const prompt = (e as CustomEvent)?.detail?.prompt;
      if (typeof prompt === 'string' && prompt.trim()) {
        contextSeqRef.current += 1;
        setPendingChatContext({ id: contextSeqRef.current, text: prompt.trim() });
      }
      setIsAIChatOpen(true);
    };

    const NAV_EVENTS   = ['samsspace:navigate', 'nightplanner:navigate', 'np-navigate'] as const;
    const TIMER_EVENTS = ['samsspace:timer-action', 'nightplanner:timer-action'] as const;
    NAV_EVENTS  .forEach(ev => window.addEventListener(ev, handleNav));
    TIMER_EVENTS.forEach(ev => window.addEventListener(ev, handleTimer));
    window.addEventListener('samsspace:ask-ai', handleAskAi);

    /* Auth check */
    (async () => {
      const token = getStoredSessionToken();
      const locked = isSessionLocked();
      const offlineActive = isOfflineSessionActive();
      const lastActivity = getLastActivityTimestamp();
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;

      const resolution = resolveStartupAuthState({
        hasToken: Boolean(token),
        locked,
        offlineSessionActive: offlineActive,
        lastActivityMs: lastActivity,
        online: isOnline,
      });

      if (!resolution.authenticated) {
        if (resolution.reason === 'idle_expired') {
          // Preserve saved session token across the 5-hour auto-lock without revoking on server.
          lockAuthSession(true);
        } else {
          setIsAuthenticated(false);
        }
        return;
      }

      if (!resolution.shouldVerifyOnline) {
        recordSessionActivity();
        setIsAuthenticated(true);
        return;
      }

      const verifyController = new AbortController();
      const verifyTimeout = window.setTimeout(() => verifyController.abort(), 4500);
      try {
        const res = await apiFetch('/api/auth/verify', {
          method: 'GET',
          signal: verifyController.signal,
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.authenticated) {
            recordSessionActivity();
            setIsAuthenticated(true);
            return;
          }
        }
        if (res.status === 401 || res.status === 403) {
          clearStoredSessionToken();
          lockAuthSession(true);
          return;
        }
        // Transient server/proxy errors preserve the active 5-hour local session.
        recordSessionActivity();
        setIsAuthenticated(true);
      } catch {
        const currentActivity = getLastActivityTimestamp();
        if (!hasSessionIdleExpired(currentActivity)) {
          recordSessionActivity();
          setIsAuthenticated(true); // Keep active local session available offline.
        } else {
          lockAuthSession(true);
        }
      } finally {
        window.clearTimeout(verifyTimeout);
      }
    })();

    return () => {
      window.removeEventListener('resize', onResize);
      NAV_EVENTS  .forEach(ev => window.removeEventListener(ev, handleNav));
      TIMER_EVENTS.forEach(ev => window.removeEventListener(ev, handleTimer));
      window.removeEventListener('samsspace:ask-ai', handleAskAi);
    };
  }, [lockAuthSession]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isAuthenticated) return;

    let lastLocalActivity = getLastActivityTimestamp();
    let lastPersistedActivity = lastLocalActivity;

    const checkSessionActivity = (recordActivity: boolean) => {
      const now = Date.now();
      const sharedActivity = getLastActivityTimestamp();
      const latestActivity = Math.max(lastLocalActivity, sharedActivity);
      if (hasSessionIdleExpired(latestActivity, now)) {
        lockAuthSession(true);
        return;
      }

      if (recordActivity) lastLocalActivity = now;
      if (now - lastPersistedActivity >= 15_000 || recordActivity) {
        const activityAt = Math.max(lastLocalActivity, sharedActivity);
        recordSessionActivity(activityAt);
        lastPersistedActivity = activityAt;
      }
    };

    const handleActivity = () => checkSessionActivity(true);
    const handleResume = () => checkSessionActivity(true);
    const handleVisibility = () => {
      if (!document.hidden) checkSessionActivity(true);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === SESSION_LOGOUT_SIGNAL_KEY && event.newValue) {
        clearAuthSession(false);
      } else if (event.key === SESSION_LOCKED_KEY && event.newValue === '1') {
        lockAuthSession(false);
      }
    };

    const idleCheck = window.setInterval(() => checkSessionActivity(false), 15_000);
    window.addEventListener('pointerdown', handleActivity, { passive: true });
    window.addEventListener('keydown', handleActivity);
    window.addEventListener('touchstart', handleActivity, { passive: true });
    window.addEventListener('scroll', handleActivity, { passive: true });
    window.addEventListener('focus', handleResume);
    window.addEventListener('storage', handleStorage);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(idleCheck);
      window.removeEventListener('pointerdown', handleActivity);
      window.removeEventListener('keydown', handleActivity);
      window.removeEventListener('touchstart', handleActivity);
      window.removeEventListener('scroll', handleActivity);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('storage', handleStorage);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isAuthenticated, clearAuthSession, lockAuthSession]);

  /* ── Navigation Helpers ── */
  const toggleSidebarPin = useCallback(() => {
    setIsSidebarPinned(prev => {
      const next = !prev;
      localStorage.setItem('np_sidebar_pinned', String(next));
      return next;
    });
  }, []);

  const handleSendSelectionToAI = useCallback((selectedText: string) => {
    const cleanText = selectedText.replace(/^\s+|\s+$/g, '');
    if (!cleanText) return;
    contextSeqRef.current += 1;
    setPendingChatContext({ id: contextSeqRef.current, text: cleanText });
    setIsAIChatOpen(true);
  }, []);

  const effectiveMobileNavOpen = isPhone && isMobileNavOpen;

  useEffect(() => {
    if (!effectiveMobileNavOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveMobileNavOpen]);

  /* ── Logout ── */
  const handleLogout = useCallback(async () => {
    clearAuthSession(true);
  }, [clearAuthSession]);

  /* ── Keyboard Shortcuts (centralised) ── */
  useKeyboardShortcuts({
    isAuthenticated,
    isLoginOpen,
    isPC,
    currentTab,
    setCurrentTab,
    isAIChatOpen,
    setIsAIChatOpen,
    isChatMaximized,
    setIsChatMaximized,
    isTimerRunning,
    activeTimer,
    pauseTimer,
    resumeTimer,
  });

  useEffect(() => {
    if (!isMounted || !isAuthenticated) return;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    document.getElementById('main-content')?.focus({ preventScroll: true });
  }, [currentTab, isAuthenticated, isMounted]);

  /* ── Loading Splash ── */
  if (!isMounted || isAuthenticated === null) {
    return (
      <div style={{
        position: 'fixed', inset: 0, zIndex: 100,
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        background: 'var(--bg-void)', gap: 20,
      }}>
        <style>{`
          @keyframes splashPulse {
            0%,100% { opacity:1; transform:scale(1); }
            50%      { opacity:.65; transform:scale(.94); }
          }
        `}</style>
        <div style={{
          width: 72, height: 72, borderRadius: '50%',
          overflow: 'hidden', padding: 3,
          background: 'var(--surface-elevated)',
          border: '1px solid var(--surface-border-bright)',
          boxShadow: '0 0 32px var(--accent-glow)',
          animation: 'splashPulse 2s ease-in-out infinite',
        }}>
          <img
            src="/icons/icon-192.png"
            alt="Sam'Space"
            style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }}
          />
        </div>
        <span style={{
          color: 'var(--text-muted)', fontSize: 12,
          fontWeight: 600, letterSpacing: '0.12em', textTransform: 'uppercase',
        }}>
          Loading…
        </span>
      </div>
    );
  }

  /* ── Auth Gate ── */
  if (!isAuthenticated) {
    return <MasterLockScreen onUnlock={beginAuthSession} />;
  }

  /* ── Active AI Chat (full-screen on mobile, in-flow push panel on PC) ── */
  const aiChatNode = isAIChatOpen ? (
    <Suspense fallback={null}>
      <AIChatPanel
        isOpen={isAIChatOpen}
        onClose={() => {
          setIsAIChatOpen(false);
          setIsChatMaximized(false);
        }}
        currentDate={currentDate}
        isPhone={isPhone}
        isMaximized={isChatMaximized}
        onToggleMaximize={() => setIsChatMaximized(prev => !prev)}
        pendingSelectedText={pendingChatContext}
        onConsumeSelectedText={(consumedId) => {
          setPendingChatContext(prev => (prev && prev.id === consumedId ? null : prev));
        }}
      />
    </Suspense>
  ) : null;

  /* ── Main App ── */
  return (
    <div className="app-root">
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <ActionFeedbackHost />
      <div className="vision-room-bg" />
      <UpdateBanner />

      {/* Header */}
      <Header
        onOpenLogin={() => setIsLoginOpen(true)}
        onLockSession={() => lockAuthSession(true)}
        isPC={isPC}
        onOpenAIChat={() => setIsAIChatOpen(true)}
        onOpenSettings={() => setCurrentTab('settings')}
        showMenuButton={isPhone}
        isMenuOpen={effectiveMobileNavOpen}
        onToggleMenu={() => setIsMobileNavOpen(prev => !prev)}
        menuControlsId="primary-navigation-drawer"
      />

      {/* Mobile Hamburger Navigation Drawer */}
      {effectiveMobileNavOpen && (
        <div
          className="mobile-nav-backdrop"
          onClick={() => setIsMobileNavOpen(false)}
          role="presentation"
        >
          <aside
            id="primary-navigation-drawer"
            className="mobile-nav-drawer"
            aria-label="Workspace navigation"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mobile-nav-drawer__header">
              <span className="mobile-nav-drawer__title">Navigation</span>
              <button
                type="button"
                className="v-circle-btn"
                style={{ width: 38, height: 38 }}
                onClick={() => setIsMobileNavOpen(false)}
                aria-label="Close navigation menu"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <nav className="workspace-nav" aria-label="Main navigation">
              {NAV_GROUPS.map((group) => (
                <div className="workspace-nav__group" key={group.label} role="group" aria-label={group.label}>
                  <p className="workspace-nav__label">{group.label}</p>
                  <div className="workspace-nav__items">
                    {group.items.map(({ id, icon, label, shortcut }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setCurrentTab(id);
                          setIsMobileNavOpen(false);
                        }}
                        className="workspace-nav__item"
                        aria-current={currentTab === id ? 'page' : undefined}
                      >
                        <span className="workspace-nav__item-icon" aria-hidden="true">{icon}</span>
                        <span className="workspace-nav__item-label">{label}</span>
                        <kbd aria-hidden="true">{shortcut}</kbd>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </nav>

            <div className="workspace-sidebar__footer">
              <button
                type="button"
                className="workspace-sidebar__assistant"
                onClick={() => {
                  setIsMobileNavOpen(false);
                  setIsAIChatOpen(true);
                }}
                aria-label="Open Sam's AI assistant"
              >
                <img src="/icons/icon-192.png" alt="" aria-hidden="true" />
                <span className="workspace-sidebar__assistant-copy">
                  <span>Ask Sam</span>
                  <small>Planning assistant</small>
                </span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Workspace */}
      <div
        className={`app-workspace${isPC && isSidebarPinned ? ' is-sidebar-pinned' : ''}${isPC && isAIChatOpen ? ' is-chat-open' : ''}${isPC && isAIChatOpen && isChatMaximized ? ' is-chat-maximized' : ''}`}
      >
        {/* PC Expandable Hamburger Sidebar */}
        {isPC && (
          <PCSidebar
            currentTab={currentTab}
            onSelectTab={setCurrentTab}
            onOpenAIChat={() => setIsAIChatOpen(true)}
            isPinned={isSidebarPinned}
            onTogglePin={toggleSidebarPin}
          />
        )}

        {/* Main workspace */}
        <main
          id="main-content"
          className="app-content-window"
          aria-label={TAB_LABELS[currentTab]}
          tabIndex={-1}
        >
          {!TABS_WITH_SCREEN_HEADING.has(currentTab) && (
            <h1 className="app-screen-heading">{TAB_LABELS[currentTab]}</h1>
          )}
          {/* Screen Content */}
          <div
            id="screen-content"
            className="app-screen-content"
          >
            <ErrorBoundary fallbackLabel={`${TAB_LABELS[currentTab]} encountered an error`}>
              <Suspense fallback={<TabSpinner />}>

                {currentTab === 'todo' && (
                  <TodoListScreen
                    currentDate={currentDate}
                    onChangeDate={setCurrentDate}
                    isPhone={isPhone}
                    onOpenTaskInCategory={(taskId) => {
                      setFocusTaskId(taskId);
                      setCurrentTab('category');
                    }}
                    onNavigateToAddTask={() => setCurrentTab('add_task')}
                  />
                )}

                {currentTab === 'plan' && (
                  <DayPlannerScreen
                    currentDate={currentDate}
                    onChangeDate={setCurrentDate}
                    isPhone={isPhone}
                  />
                )}

                {currentTab === 'weekly' && (
                  <WeeklyPlanScreen
                    currentDate={currentDate}
                    isPhone={isPhone}
                  />
                )}

                {currentTab === 'monthly' && (
                  <MonthlyPlanScreen
                    currentDate={currentDate}
                    isPhone={isPhone}
                  />
                )}

                {currentTab === 'add_task' && (
                  <AddTaskScreen
                    currentDate={currentDate}
                    onChangeDate={setCurrentDate}
                    isPhone={isPhone}
                    onTaskAdded={() => setCurrentTab('todo')}
                  />
                )}

                {currentTab === 'note' && (
                  <NoteScreen
                    currentDate={currentDate}
                    onChangeDate={setCurrentDate}
                    isPhone={isPhone}
                  />
                )}

                {currentTab === 'diary' && (
                  <DiaryScreen
                    currentDate={currentDate}
                    onChangeDate={setCurrentDate}
                    isPhone={isPhone}
                    onOpenLogin={() => setIsLoginOpen(true)}
                  />
                )}

                {currentTab === 'category' && (
                  <CategoryScreen
                    currentDate={currentDate}
                    onChangeDate={setCurrentDate}
                    isPhone={isPhone}
                    focusTaskId={focusTaskId}
                    onClearFocus={() => setFocusTaskId(null)}
                  />
                )}

                {currentTab === 'books' && (
                  <BookPlannerScreen
                    initialBookId={returnBookId ?? undefined}
                    initialAssignmentId={returnAssignId ?? undefined}
                  />
                )}

                {currentTab === 'analytics' && (
                  <AnalyticsScreen isPhone={isPhone} />
                )}

                {currentTab === 'settings' && (
                  <SettingsScreen
                    onOpenLogin={() => setIsLoginOpen(true)}
                    onLogout={handleLogout}
                    isPhone={isPhone}
                  />
                )}

              </Suspense>
            </ErrorBoundary>
          </div>
        </main>

        {/* Desktop AI Chat Panel in-flow (completely collapsed until triggered via AI controls) */}
        {isPC && (
          <div
            className={`workspace-chat-slot${isAIChatOpen ? ' is-open' : ''}${isAIChatOpen && isChatMaximized ? ' is-maximized' : ''}`}
            aria-hidden={!isAIChatOpen}
          >
            {aiChatNode}
          </div>
        )}
      </div>

      {/* Phone Tab Bar */}
      {isPhone && <PhoneTabBar currentTab={currentTab} onSelectTab={setCurrentTab} />}

      {/* Login Modal */}
      <LoginModal isOpen={isLoginOpen} onClose={() => setIsLoginOpen(false)} />

      {/* Draggable AI Avatar Button */}
      {!isAIChatOpen && (
        <button
          type="button"
          onPointerDown={handlePointerDown}
          aria-label="Open Sam's AI — drag to reposition"
          style={{
            position: 'fixed',
            ...(btnPos
              ? { left: btnPos.x, top: btnPos.y, right: 'auto', bottom: 'auto' }
              : { right: isPhone ? 16 : 28, bottom: isPhone ? 84 : 28 }),
            zIndex: 45,
            width: 50, height: 50,
            borderRadius: '50%',
            padding: 2,
            background: 'var(--sage-surface)',
            border: '2px solid var(--action-primary)',
            boxShadow: isDragging
              ? 'var(--shadow-spatial), 0 0 0 4px var(--action-primary-glow)'
              : 'var(--shadow-card)',
            cursor: isDragging ? 'grabbing' : 'grab',
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            transition: isDragging ? 'none' : 'box-shadow 0.2s ease',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            outline: 'none',
          }}
        >
          <img
            src={avatarUrl}
            alt="Sam's AI"
            style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', pointerEvents: 'none' }}
            onError={() => setAvatarUrl('/icons/icon-192.png')}
          />
        </button>
      )}

      {/* Floating Text-Selection AI Integration */}
      <SelectionAIButton
        avatarUrl={avatarUrl}
        onAvatarError={() => setAvatarUrl('/icons/icon-192.png')}
        onSelectTextForAI={handleSendSelectionToAI}
      />

      {/* Mobile AI Chat Modal */}
      {isPhone && aiChatNode}
    </div>
  );
}
