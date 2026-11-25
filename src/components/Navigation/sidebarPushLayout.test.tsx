import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PCSidebar } from './PCSidebar';

vi.mock('@/lib/db', () => ({
  db: {
    aiConversations: { toArray: async () => [] },
    aiMessages: { where: () => ({ equals: () => ({ toArray: async () => [] }) }) },
  },
  getAIConversations: async () => [
    { id: 'conv-1', title: 'Secret Old Chat', createdAt: 1000, updatedAt: 1000 },
  ],
  createAIConversation: async () => ({ id: 'conv-new', title: 'New Chat', createdAt: 2000, updatedAt: 2000 }),
  updateAIConversationTitle: async () => null,
  deleteAIConversation: async () => {},
  getAIMessages: async () => [],
  saveAIMessage: async () => {},
}));

vi.mock('@/lib/api/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('Hover-to-Expand Push-and-Resize Sidebar & AI Chat Sidebar Audit', () => {
  it('PCSidebar renders slot and expandable nav within layout flow without absolute positioning', () => {
    const htmlCollapsed = renderToStaticMarkup(
      <PCSidebar
        currentTab="todo"
        onSelectTab={() => {}}
        onOpenAIChat={() => {}}
        isPinned={false}
        onTogglePin={() => {}}
      />
    );
    expect(htmlCollapsed).toContain('workspace-sidebar-slot');
    expect(htmlCollapsed).toContain('workspace-sidebar__hamburger');
    expect(htmlCollapsed).not.toContain('workspace-sidebar-slot is-expanded');

    const htmlPinned = renderToStaticMarkup(
      <PCSidebar
        currentTab="todo"
        onSelectTab={() => {}}
        onOpenAIChat={() => {}}
        isPinned={true}
        onTogglePin={() => {}}
      />
    );
    expect(htmlPinned).toContain('workspace-sidebar-slot is-expanded is-pinned');
  });

  it('AIChatPanel renders in-flow on desktop, starts collapsed hiding history/search/new-chat while keeping its hamburger icon', async () => {
    const { AIChatPanel } = await import('@/components/Chat/AIChatPanel');

    const htmlDesktopOpen = renderToStaticMarkup(
      <AIChatPanel
        isOpen={true}
        onClose={() => {}}
        currentDate="2026-11-25"
        isPhone={false}
        theme="dark"
      />
    );

    // Docked inline card (not fixed overlay!)
    expect(htmlDesktopOpen).toContain('chat-panel-docked');
    expect(htmlDesktopOpen).not.toContain('chat-panel-mobile-backdrop');

    // Hamburger button remains while collapsed
    expect(htmlDesktopOpen).toContain('workspace-sidebar__hamburger');

    // Chat sidebar is collapsed by default
    expect(htmlDesktopOpen).toContain('chat-sidebar');
    expect(htmlDesktopOpen).not.toContain('chat-sidebar-slot is-expanded');

    // Chat history, New Chat, and Search must be completely hidden when collapsed
    expect(htmlDesktopOpen).not.toContain('Secret Old Chat');
    expect(htmlDesktopOpen).not.toContain('Previous Chats');
    expect(htmlDesktopOpen).not.toContain('Search chats');
    expect(htmlDesktopOpen).not.toContain('chat-sidebar__new-btn');
  });

  it('globals.css implements Flexbox push-and-resize flow without absolute/overlay tricks for both sidebars', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/app/globals.css'), 'utf8');

    // Workspace Flexbox layout & compression rules
    const workspaceBlock = css.slice(css.indexOf('.app-workspace {'), css.indexOf('.workspace-sidebar__header {'));
    expect(workspaceBlock).toContain('display: flex;');
    expect(workspaceBlock).toContain('overflow-x: clip;');
    expect(workspaceBlock).toContain('.workspace-sidebar-slot.is-expanded');
    expect(workspaceBlock).toContain('flex: 0 0 224px;');
    expect(workspaceBlock).not.toContain('z-index: 55');
    expect(workspaceBlock).not.toContain('overflow: visible');

    // Main content flex shrink + container query
    const contentBlock = css.slice(css.indexOf('.app-content-window {'), css.indexOf('.app-screen-heading {'));
    expect(contentBlock).toContain('flex: 1 1 0%;');
    expect(contentBlock).toContain('min-width: 0;');
    expect(contentBlock).toContain('container-type: inline-size;');
    expect(contentBlock).toContain('.workspace-chat-slot.is-open');

    // Chat sidebar uses pure Flexbox flow (no position: absolute / z-index overlay!)
    const chatSidebarBlock = css.slice(css.indexOf('/* Chat expandable/pinnable sidebar'), css.indexOf('.chat-sidebar__actions {'));
    expect(chatSidebarBlock).toContain('flex: 0 0 48px;');
    expect(chatSidebarBlock).toContain('.chat-sidebar-slot.is-expanded');
    expect(chatSidebarBlock).toContain('flex: 0 0 224px;');
    expect(chatSidebarBlock).toContain('position: static;');
    expect(chatSidebarBlock).not.toContain('position: absolute');
    expect(chatSidebarBlock).not.toContain('z-index: 40');
  });
});
