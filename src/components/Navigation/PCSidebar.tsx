'use client';

import React from 'react';
import {
  BarChart3, BookOpen, CalendarDays, CalendarRange, LayoutDashboard,
  ListChecks, NotebookPen, Plus, Settings, StickyNote, Tag,
} from 'lucide-react';
import type { TabType } from './PhoneTabBar';

interface PCSidebarProps {
  currentTab: TabType;
  onSelectTab: (tab: TabType) => void;
  onOpenAIChat?: () => void;
}

const NAV_GROUPS: { label: string; items: { id: TabType; icon: React.ReactNode; label: string; shortcut: string }[] }[] = [
  {
    label: 'Plan',
    items: [
      { id: 'todo', icon: <ListChecks size={17} />, label: 'To-Do list', shortcut: '1' },
      { id: 'plan', icon: <LayoutDashboard size={17} />, label: 'Day planner', shortcut: '2' },
      { id: 'weekly', icon: <CalendarRange size={17} />, label: 'Weekly plan', shortcut: '3' },
      { id: 'monthly', icon: <CalendarDays size={17} />, label: 'Monthly plan', shortcut: '4' },
    ],
  },
  {
    label: 'Organize',
    items: [
      { id: 'add_task', icon: <Plus size={17} />, label: 'Add a task', shortcut: '5' },
      { id: 'note', icon: <StickyNote size={17} />, label: 'Notes', shortcut: '6' },
      { id: 'diary', icon: <NotebookPen size={17} />, label: 'Diary', shortcut: 'D' },
      { id: 'category', icon: <Tag size={17} />, label: 'Categories', shortcut: '7' },
      { id: 'books', icon: <BookOpen size={17} />, label: 'Book planner', shortcut: '9' },
    ],
  },
  {
    label: 'Review',
    items: [
      { id: 'analytics', icon: <BarChart3 size={17} />, label: 'Analytics', shortcut: '8' },
      { id: 'settings', icon: <Settings size={17} />, label: 'Settings', shortcut: '0' },
    ],
  },
];

export function PCSidebar({ currentTab, onSelectTab, onOpenAIChat }: PCSidebarProps) {
  return (
    <aside className="workspace-sidebar" aria-label="Workspace navigation">
      <nav className="workspace-nav" aria-label="Main navigation">
        {NAV_GROUPS.map((group) => (
          <div className="workspace-nav__group" key={group.label} role="group" aria-label={group.label}>
            <p className="workspace-nav__label">{group.label}</p>
            <div className="workspace-nav__items">
              {group.items.map(({ id, icon, label, shortcut }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectTab(id)}
                  className="workspace-nav__item"
                  title={`${label} · ${shortcut}`}
                  aria-label={`${label}, shortcut ${shortcut}`}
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
          onClick={onOpenAIChat}
          aria-label="Open Sam's AI assistant"
          title="Open Sam's AI assistant"
        >
          <img src="/icons/icon-192.png" alt="" aria-hidden="true" />
          <span className="workspace-sidebar__assistant-copy">
            <span>Ask Sam</span>
            <small>Planning assistant</small>
          </span>
        </button>
      </div>
    </aside>
  );
}
