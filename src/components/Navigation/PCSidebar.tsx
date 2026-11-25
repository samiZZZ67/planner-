'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3, BookOpen, CalendarDays, CalendarRange, LayoutDashboard,
  ListChecks, Menu, NotebookPen, Pin, PinOff, Plus, Settings, StickyNote, Tag,
} from 'lucide-react';
import type { TabType } from './PhoneTabBar';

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
  const asideRef = useRef<HTMLElement>(null);
  const lastPointerTypeRef = useRef<string>('mouse');
  const [isHovered, setIsHovered] = useState(false);
  const [isToggledOpen, setIsToggledOpen] = useState(false);

  const isExpanded = isPinned || isHovered || isToggledOpen;

  useEffect(() => {
    if (!isToggledOpen || isPinned) return;

    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (asideRef.current && !asideRef.current.contains(e.target as Node)) {
        setIsToggledOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsToggledOpen(false);
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isToggledOpen, isPinned]);

  const handlePointerEnter = (e: React.PointerEvent<HTMLElement>) => {
    lastPointerTypeRef.current = e.pointerType;
    if (e.pointerType !== 'touch') {
      setIsHovered(true);
    }
  };

  const handlePointerLeave = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'touch') {
      setIsHovered(false);
      setIsToggledOpen(false);
    }
  };

  const handleHamburgerClick = () => {
    if (isPinned) return;
    if (lastPointerTypeRef.current === 'touch' || !isHovered) {
      setIsToggledOpen(prev => !prev);
      return;
    }
    setIsToggledOpen(prev => !prev);
  };

  const handleSelectRoute = (tab: TabType) => {
    onSelectTab(tab);
    if (!isPinned) {
      setIsToggledOpen(false);
    }
  };

  return (
    <div className="workspace-sidebar-slot">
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
            onPointerDown={(e) => {
              lastPointerTypeRef.current = e.pointerType;
            }}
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
              onClick={() => {
                onTogglePin();
                setIsToggledOpen(false);
              }}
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
              if (!isPinned) setIsToggledOpen(false);
            }}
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
    </div>
  );
}
