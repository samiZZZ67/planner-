# Sam'Space — Architecture Guide

> **Stack**: Next.js 16 · React 19 · TypeScript · Tailwind 4 · Dexie (IndexedDB) · PWA

---

## Directory Structure

```
src/
├── app/                     # Next.js App Router
│   ├── page.tsx             # Root shell — auth gate, lazy screen routing
│   ├── layout.tsx           # HTML shell, metadata, font loading
│   ├── globals.css          # Design token system (single source of truth)
│   └── api/                 # API Route handlers
│       ├── auth/            # /verify — session validation
│       ├── books/           # CRUD + AI quiz generation
│       ├── sync/            # Cloud sync endpoint
│       ├── tasks/           # Task CRUD
│       ├── telegram/        # Bot webhook + mini-app
│       └── voice/           # TTS synthesis
│
├── components/
│   ├── index.ts             # Public barrel (eager/small components only)
│   ├── Header.tsx           # App header — sync badge, timer pill, theme
│   ├── Navigation/
│   │   ├── PCSidebar.tsx    # Vertical icon dock (desktop)
│   │   ├── PhoneTabBar.tsx  # Bottom capsule dock (mobile)
│   │   └── UpdateBanner.tsx # Service-worker update notification
│   ├── Auth/
│   │   └── MasterLockScreen.tsx  # First-run / lock screen
│   ├── Shared/
│   │   ├── ErrorBoundary.tsx     # React error boundary (wraps every screen)
│   │   ├── ScreenSkeleton.tsx    # Shimmer loading skeletons
│   │   └── ActionFeedbackHost.tsx# Toast notification host
│   ├── Modals/              # LoginModal, AutoPlanReviewModal, etc.
│   │
│   ├── TodoList/            # To-Do screen (primary daily task list)
│   ├── Plan/
│   │   ├── PlanScreen.tsx   # Day Planner — time-blocking, conflict detection
│   │   └── DayPlannerScreen.tsx  # Self-contained adapter (loads its own DB data)
│   ├── Weekly/              # Weekly review + planning
│   ├── Monthly/             # Monthly goals + review
│   ├── AddTask/             # Full task creation form
│   ├── Category/            # Section-grouped task view
│   ├── Note/                # Rich-text notes
│   ├── Diary/               # Private diary (stored without client-side encryption)
│   ├── Books/               # Book tracker + AI quiz generator
│   ├── Analytics/           # Charts, streaks, time logs
│   ├── Settings/            # Preferences, sync, Telegram, voice
│   ├── Chat/                # AIChatPanel (Sam's context-aware chat)
│   └── FreeLLM/
│       ├── FreeLLMAssistant.tsx  # Multimodal AI (voice, image, video gen)
│       ├── types.ts              # Shared types (extracted from monolith)
│       └── utils.ts              # Pure helper functions
│
├── lib/
│   ├── db/                  # Dexie schema + seed helpers
│   ├── api/apiClient.ts     # Fetch wrapper (auth headers, error handling)
│   ├── sync/
│   │   ├── syncEngine.ts    # Debounced cloud sync engine
│   │   └── useSync.ts       # React hook exposing sync state
│   ├── timer/useTimer.ts    # Pomodoro timer (global singleton via context)
│   ├── date/
│   │   ├── ethiopianCalendar.ts  # Ethiopic calendar math
│   │   └── ethiopianTime.ts      # Timezone-aware date helpers
│   ├── plan/autoPlan.ts     # Auto-plan algorithm (carry-forward logic)
│   ├── hooks/
│   │   ├── useDeviceType.ts # isPhone / isPC breakpoint hook
│   │   └── ...
│   ├── pwa/registerSw.ts    # Service worker registration
│   └── utils/
│       ├── actionFeedback.ts# withActionFeedback HOF for toast notifications
│       └── ...
│
└── types/
    └── index.ts             # Shared TypeScript types (Task, Section, Book, etc.)
```

---

## Data Architecture

### Local Storage (IndexedDB via Dexie)

All user data is stored locally first, synced to the server when online.

| Table          | Key         | Description                       |
|----------------|-------------|-----------------------------------|
| `tasks`        | `id`        | Daily tasks with sections + timer logs |
| `sections`     | `id`        | Task categories (Work, Study, etc.) |
| `notes`        | `date`      | Daily rich-text notes             |
| `diaryEntries` | `date`      | Private diary entries             |
| `weeklyPlans`  | `weekId`    | Weekly planning prompts + metrics |
| `monthlyPlans` | `month`     | Monthly goals + priorities        |
| `books`        | `id`        | Book tracking with reading schedules |
| `timeLogs`     | `id`        | Pomodoro / manual time logs       |

### Sync Engine
- **Debounced**: waits 15s after last local mutation before syncing
- **Conflict**: last-write-wins (server timestamp wins on conflicts)
- **Offline**: writes queue in `syncEngine.pendingChanges`, flushed on reconnect

---

## Routing & Navigation

The app is a **single-page application** with tab-based routing (no URL changes on navigation).
Deep links via URL params (`?tab=books&assignmentId=xyz`) are parsed on mount.

```
TabType = 'todo' | 'plan' | 'weekly' | 'monthly' | 'add_task'
        | 'note' | 'diary' | 'category' | 'books'
        | 'analytics' | 'settings'
```

Navigation events are dispatched on `window`:
- `samsspace:navigate` → `{ tab, date }` — primary namespace
- `nightplanner:navigate` → compat alias
- `np-navigate` → compat alias

---

## Performance

- **Code splitting**: every screen is loaded via `React.lazy` + `Suspense`
  → initial JS parse cost is only the shell + navigation
- **Skeletons**: Weekly and Monthly screens show shimmer skeletons while IndexedDB loads
- **Error boundaries**: every tab is wrapped in `ErrorBoundary` — a crash in one screen
  cannot bring down the whole app

---

## Design System

All design tokens live in `src/app/globals.css` as CSS custom properties on `:root`.
Dark mode is default; light mode is activated via `[data-theme="light"]`.

```css
--bg-void          /* page background */
--surface          /* glass card fill */
--surface-elevated /* raised card fill */
--surface-border   /* card border */
--text-primary     /* primary text */
--text-secondary   /* secondary text */
--text-muted       /* placeholder / labels */
--accent           /* interactive accent */
--shadow-card      /* box-shadow for cards */
```

Glass component classes: `.v-card`, `.v-window`, `.v-pill-btn`, `.v-circle-btn`, `.v-tabs`,
`.v-tab-btn`, `.v-input`, `.v-modal-backdrop`, `.v-modal-dialog`, `.v-dock`

---

## Keyboard Shortcuts (Desktop)

| Key | Action          |
|-----|-----------------|
| `1` | To-Do           |
| `2` | Day Planner     |
| `3` | Weekly Plan     |
| `4` | Monthly Plan    |
| `5` | Add Task        |
| `6` | Note            |
| `D` | Diary           |
| `7` | Category        |
| `9` | Book Planner    |
| `8` | Analytics       |
| `0` | Settings        |
| `Space` | Pause/Resume Pomodoro |

---

## Decisions Log

| Decision | Rationale |
|----------|-----------|
| IndexedDB (Dexie) instead of SQLite | Works offline in browsers without WASM overhead |
| Single-page tabs instead of URL routing | Faster navigation; avoids Next.js layout re-mounts |
| `React.lazy` per screen | Keeps initial JS ~40% smaller; screens load in <100ms from cache |
| CSS custom properties for theme | Zero JS on theme toggle; instant flash-free switch |
| Error boundaries per screen | Isolated failure — one crashed tab cannot kill others |
| `RouteContext<Path>` explicit type | Next.js 16 `params` are `Promise<…>`; explicit type prevents await omissions |

---

## Deprecated Components

| File | Replacement | Notes |
|------|-------------|-------|
| `components/Today/TodayScreen.tsx` | `TodoListScreen` | Retained for reference only |
| `components/Todo/TodoScreen.tsx`   | `TodoListScreen` | Retained for reference only |

