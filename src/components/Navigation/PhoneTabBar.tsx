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
  const activeButtonRef = React.useRef<HTMLButtonElement>(null);
  const {
    activeTimer, formattedCountdown, isFocus,
    isTimerRunning, pauseTimer, resumeTimer, stopTimer,
  } = useTimer();

  React.useEffect(() => {
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    activeButtonRef.current?.scrollIntoView({ behavior, block: 'nearest', inline: 'nearest' });
  }, [currentTab]);

  return (
    <div className="phone-nav-shell">
      {/* Floating Pomodoro Timer Pill */}
      {activeTimer && (
        <div
          className="v-pill-btn phone-nav-timer"
          role="group"
          aria-label={`Pomodoro timer for ${activeTimer.taskTitle}`}
          style={{ padding: '7px 10px', gap: 8, maxWidth: 'min(92vw, 420px)', flexShrink: 0 }}
        >
          {/* Pulse dot */}
          <span
            style={{
              width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
              background: isFocus ? 'var(--accent)' : 'var(--text-muted)',
            }}
            aria-hidden="true"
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
            role="timer"
            aria-live="off"
            aria-label={`${isFocus ? 'Focus' : 'Break'} timer, ${formattedCountdown} remaining`}
          >
            {formattedCountdown}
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
      <nav className="v-dock phone-tab-bar" aria-label="Main navigation">
        {TABS.map(({ id, label, icon }) => {
          const isActive = currentTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              className="phone-tab-button"
              ref={isActive ? activeButtonRef : undefined}
              aria-label={label}
              aria-current={isActive ? 'page' : undefined}
              title={label}
            >
              <span aria-hidden="true">{icon}</span>
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
