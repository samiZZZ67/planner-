'use client';

import React from 'react';
import {
  BarChart3, BookOpen, CalendarDays, CalendarRange, LayoutDashboard,
  ListChecks, Menu, NotebookPen, Pin, PinOff, Plus, Settings, StickyNote, Tag,
} from 'lucide-react';
import type { TabType } from './PhoneTabBar';
import { useExpandableSidebar } from './useExpandableSidebar';

interface PCSidebarProps {
  currentTab: TabType;
  onSelectTab: (tab: TabType) => void;
  onOpenAIChat?: () => void;
  isPinned: boolean;
  onTogglePin: () => void;
}

export const NAV_GROUPS: { label: string; items: { id: TabType; icon: React.ReactNode; label: string; shortcut: string }[] }[] = [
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

export function PCSidebar({
  currentTab,
  onSelectTab,
  onOpenAIChat,
  isPinned,
  onTogglePin,
}: PCSidebarProps) {
  const {
    asideRef,
    isExpanded,
    handlePointerEnter,
    handlePointerLeave,
    handleHamburgerPointerDown,
    handleHamburgerClick,
    handlePinButtonClick,
    collapseAfterAction,
  } = useExpandableSidebar({ isPinned, onTogglePin });

  const handleSelectRoute = (tab: TabType) => {
    onSelectTab(tab);
    collapseAfterAction();
  };

  return (
    <div className={`workspace-sidebar-slot${isExpanded ? ' is-expanded' : ''}${isPinned ? ' is-pinned' : ''}`}>
      <aside
        ref={asideRef}
        className={`workspace-sidebar${isExpanded ? ' is-expanded' : ''}${isPinned ? ' is-pinned' : ''}`}
        aria-label="Workspace navigation"
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
      >
        <div className="workspace-sidebar__header">
          <button
            type="button"
            className="workspace-sidebar__hamburger"
            onPointerDown={handleHamburgerPointerDown}
            onClick={handleHamburgerClick}
            aria-expanded={isExpanded}
            aria-label={isExpanded ? 'Navigation menu expanded' : 'Expand navigation menu'}
            title={isPinned ? 'Menu pinned open' : 'Menu (hover to expand, click on touch)'}
          >
            <Menu size={18} aria-hidden="true" />
            <span className="workspace-sidebar__hamburger-label">Menu</span>
          </button>

          {isExpanded && (
            <button
              type="button"
              className={`workspace-sidebar__pin${isPinned ? ' is-pinned' : ''}`}
              onClick={handlePinButtonClick}
              aria-pressed={isPinned}
              aria-label={isPinned ? 'Unpin menu' : 'Pin menu open'}
              title={isPinned ? 'Unpin menu (restore hover-to-expand)' : 'Pin menu permanently'}
            >
              {isPinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
              <span>{isPinned ? 'Unpin' : 'Pin'}</span>
            </button>
          )}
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
                    onClick={() => handleSelectRoute(id)}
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
            onClick={() => {
              onOpenAIChat?.();
              collapseAfterAction();
            }}
            aria-label="Open Sam's AI assistant, shortcut A"
            title="Toggle Sam's AI assistant · A"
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
  );
}
