'use client';

import React from 'react';
import {
  ListChecks, BarChart3, Settings, Play, Pause, Square, Plus,
  StickyNote, NotebookPen, Tag, CalendarRange, CalendarDays,
  BookOpen, LayoutDashboard,
} from 'lucide-react';
import { useTimer } from '@/lib/timer/useTimer';

export type TabType =
  | 'todo' | 'plan' | 'weekly' | 'monthly' | 'add_task'
  | 'note' | 'diary' | 'category' | 'books' | 'analytics' | 'settings';

interface PhoneTabBarProps {
  currentTab: TabType;
  onSelectTab: (tab: TabType) => void;
}

const TABS: { id: TabType; label: string; icon: React.ReactNode }[] = [
  { id: 'todo',      label: 'To-Do',    icon: <ListChecks size={18} /> },
  { id: 'plan',      label: 'Day Plan', icon: <LayoutDashboard size={18} /> },
  { id: 'weekly',    label: 'Weekly',   icon: <CalendarRange size={18} /> },
  { id: 'monthly',   label: 'Monthly',  icon: <CalendarDays size={18} /> },
  { id: 'add_task',  label: 'Add',      icon: <Plus size={18} /> },
  { id: 'note',      label: 'Note',     icon: <StickyNote size={18} /> },
  { id: 'diary',     label: 'Diary',    icon: <NotebookPen size={18} /> },
  { id: 'category',  label: 'Category', icon: <Tag size={18} /> },
  { id: 'books',     label: 'Books',    icon: <BookOpen size={18} /> },
  { id: 'analytics', label: 'Stats',    icon: <BarChart3 size={18} /> },
  { id: 'settings',  label: 'Settings', icon: <Settings size={18} /> },
];

export function PhoneTabBar({ currentTab, onSelectTab }: PhoneTabBarProps) {
  const {
    activeTimer, formattedCountdown, isFocus,
    isTimerRunning, pauseTimer, resumeTimer, stopTimer,
  } = useTimer();

  return (
    <div
      style={{
        position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 50,
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 8px)',
        paddingInline: 8,
        gap: 6,
        pointerEvents: 'none',
      }}
    >
      {/* Floating Pomodoro Timer Pill */}
      {activeTimer && (
        <div
          className="v-pill-btn"
          style={{
            pointerEvents: 'auto',
            padding: '8px 14px',
            background: isFocus ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.08)',
            borderColor: isFocus ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.16)',
            display: 'flex', alignItems: 'center', gap: 10,
            maxWidth: 'min(92vw, 420px)',
            boxShadow: '0 8px 30px rgba(0,0,0,0.5)',
            flexShrink: 0,
          }}
        >
          {/* Pulse dot */}
          <span
            style={{
              width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
              background: isFocus ? '#fff' : 'var(--text-muted)',
              animation: 'timerPulse 1.4s ease-in-out infinite',
            }}
          />
          {/* Task name */}
          <span
            style={{
              fontSize: 12, fontWeight: 600, color: 'var(--text-primary)',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
              maxWidth: 120, flexShrink: 1,
            }}
          >
            {activeTimer.taskTitle}
          </span>
          {/* Countdown */}
          <span
            style={{
              fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 800,
              color: isFocus ? 'var(--text-primary)' : 'var(--text-secondary)',
              flexShrink: 0,
            }}
          >
            {isFocus ? '🎯' : '☕'} {formattedCountdown}
          </span>
          {/* Controls */}
          <div style={{ display: 'flex', gap: 4, flexShrink: 0, marginLeft: 'auto' }}>
            <button
              type="button"
              onClick={isTimerRunning ? pauseTimer : resumeTimer}
              className="v-circle-btn"
              style={{ width: 28, height: 28 }}
              aria-label={isTimerRunning ? 'Pause Pomodoro' : 'Resume Pomodoro'}
            >
              {isTimerRunning ? <Pause size={12} /> : <Play size={12} />}
            </button>
            <button
              type="button"
              onClick={stopTimer}
              className="v-circle-btn"
              style={{ width: 28, height: 28 }}
              aria-label="Stop Pomodoro"
            >
              <Square size={12} />
            </button>
          </div>
        </div>
      )}

      {/* Floating Capsule Dock */}
      <nav
        className="v-dock"
        aria-label="Phone Navigation"
        style={{
          width: '100%',
          maxWidth: 480,
          height: 62,
          display: 'flex',
          alignItems: 'center',
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
          scrollbarWidth: 'none',
          padding: '0 6px',
          gap: 2,
          pointerEvents: 'auto',
        }}
      >
        {TABS.map(({ id, label, icon }) => {
          const isActive = currentTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
              style={{
                display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center',
                gap: 3, padding: '6px 10px',
                borderRadius: 14,
                border: isActive
                  ? '1.5px solid rgba(255,255,255,0.32)'
                  : '1px solid transparent',
                background: isActive ? 'rgba(255,255,255,0.10)' : 'transparent',
                color: isActive ? 'var(--text-primary)' : 'var(--text-muted)',
                cursor: 'pointer',
                transition: 'background 0.15s ease, color 0.15s ease, border-color 0.15s ease',
                minWidth: 56, flexShrink: 0,
                outline: 'none',
                WebkitTapHighlightColor: 'transparent',
              }}
            >
              {icon}
              <span
                style={{
                  fontSize: 10, fontWeight: isActive ? 700 : 600,
                  letterSpacing: '0.02em', lineHeight: 1,
                }}
              >
                {label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
