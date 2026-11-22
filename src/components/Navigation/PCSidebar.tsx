'use client';

import React from 'react';
import {
  ListChecks, BarChart3, Settings, Plus, StickyNote,
  NotebookPen, Tag, CalendarRange, CalendarDays, BookOpen,
  LayoutDashboard,
} from 'lucide-react';
import type { TabType } from './PhoneTabBar';

interface PCSidebarProps {
  currentTab: TabType;
  onSelectTab: (tab: TabType) => void;
  onOpenAIChat?: () => void;
}

const TOP_NAV: { id: TabType; icon: React.ReactNode; label: string; shortcut: string }[] = [
  { id: 'todo',     icon: <ListChecks size={20} />,     label: 'To-Do List',  shortcut: '1' },
  { id: 'plan',     icon: <LayoutDashboard size={20} />, label: 'Day Planner', shortcut: '2' },
  { id: 'weekly',   icon: <CalendarRange size={20} />,  label: 'Weekly Plan', shortcut: '3' },
  { id: 'monthly',  icon: <CalendarDays size={20} />,   label: 'Monthly Plan',shortcut: '4' },
  { id: 'add_task', icon: <Plus size={20} />,           label: 'Add Task',    shortcut: '5' },
  { id: 'note',     icon: <StickyNote size={20} />,     label: 'Note',        shortcut: '6' },
  { id: 'diary',    icon: <NotebookPen size={20} />,    label: 'Diary',       shortcut: 'D' },
  { id: 'category', icon: <Tag size={20} />,            label: 'Category',    shortcut: '7' },
  { id: 'books',    icon: <BookOpen size={20} />,       label: 'Book Planner',shortcut: '9' },
];

const BTM_NAV: { id: TabType; icon: React.ReactNode; label: string; shortcut: string }[] = [
  { id: 'analytics', icon: <BarChart3 size={20} />, label: 'Analytics', shortcut: '8' },
  { id: 'settings',  icon: <Settings size={20} />,  label: 'Settings',  shortcut: '0' },
];

const divider = (
  <div style={{ width: 32, height: 1, background: 'var(--surface-border)', margin: '2px 0', borderRadius: 2 }} />
);

export function PCSidebar({ currentTab, onSelectTab, onOpenAIChat }: PCSidebarProps) {
  return (
    <aside
      className="v-dock"
      style={{
        width: 68,
        padding: '20px 8px',
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', gap: 14,
        flexShrink: 0,
        height: 'fit-content',
        position: 'sticky', top: 28, zIndex: 30,
        marginRight: 24,
      }}
      aria-label="Navigation Dock"
    >
      {/* App Logo / AI Chat Trigger */}
      <button
        type="button"
        onClick={onOpenAIChat}
        style={{
          width: 48, height: 48, borderRadius: '50%',
          background: 'var(--surface)',
          border: '1.5px solid var(--surface-border-bright)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          boxShadow: 'var(--shadow-btn), 0 0 20px var(--accent-glow)',
          cursor: 'pointer',
          transition: 'transform 0.2s ease, box-shadow 0.2s ease',
          overflow: 'hidden', padding: 3, flexShrink: 0,
          outline: 'none',
        }}
        title="Open Sam's AI"
        aria-label="Open Sam's AI"
        onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = 'scale(1.08)'; }}
        onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = 'scale(1)'; }}
      >
        <img
          src="/icons/icon-192.png"
          alt="Sam's AI"
          style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }}
        />
      </button>

      {divider}

      {/* Top Navigation Icons */}
      <nav
        style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}
        aria-label="Main navigation"
      >
        {TOP_NAV.map(({ id, icon, label, shortcut }) => (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            className={`v-circle-btn${currentTab === id ? ' active' : ''}`}
            title={`${label}  ·  ${shortcut}`}
            aria-label={label}
            aria-current={currentTab === id ? 'page' : undefined}
          >
            {icon}
          </button>
        ))}
      </nav>

      {divider}

      {/* Bottom Navigation Icons */}
      <nav
        style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}
        aria-label="Secondary navigation"
      >
        {BTM_NAV.map(({ id, icon, label, shortcut }) => (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            className={`v-circle-btn${currentTab === id ? ' active' : ''}`}
            title={`${label}  ·  ${shortcut}`}
            aria-label={label}
            aria-current={currentTab === id ? 'page' : undefined}
          >
            {icon}
          </button>
        ))}
      </nav>
    </aside>
  );
}
