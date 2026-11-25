# Sam'Space (NightPlanner) — Comprehensive System Documentation & AI Knowledge Base

> **Purpose:** Single source of truth for understanding, navigating, debugging, and extending **Sam'Space** (internally nicknamed **NightPlanner** / **Moon** in legacy modules). Designed so future AI coding sessions can pinpoint relevant files, understand exact contracts and invariants, and avoid re-scanning the entire repository.
>
> **Note for Next.js 16:** Per [`AGENTS.md`](AGENTS.md), this repo runs **`next@16.4.0`** with breaking changes (`src/proxy.ts` instead of `middleware.ts`, async dynamic route `params`, `cacheComponents: true`, `partialPrefetching: true`, `export const instant = false`). Always check `node_modules/next/dist/docs/` before modifying Next.js runtime/App Router code.

---

## AI DEVELOPMENT GUIDELINES

Mandatory rules for every AI coding agent working in this repository:

1. **Always read `SYSTEM_DOCUMENTATION.md` before modifying the project.** Treat it as your primary index of architecture, contracts, invariants, and gotchas.
2. **Use the [AI-Oriented File Navigation Map](#ai-oriented-file-navigation-map)** below to inspect **only** the files relevant to your requested task.
3. **Read the documented dependencies and related implementations before making changes** (for example, check both Dexie `src/lib/db/index.ts`, `src/lib/sync/syncEngine.ts`, `src/lib/server/neon.ts`, and `src/lib/server/localDb.ts` when changing a synced entity).
4. **Avoid scanning the entire repository unless the task genuinely requires a cross-cutting refactor.** Skip `node_modules/`, `.next/`, `.data/books/`, and `mobile_app/.dart_tool/` unless explicitly needed.
5. **Preserve existing architecture, naming conventions, design patterns, and functionality:**
   - Keep core planning **offline-first** (Dexie IndexedDB on web, SQLite `sqflite` on Flutter mobile).
   - Keep `server_seq` monotonic delta sync, tombstones/soft-deletes, clock-epoch timers, and Ethiopia timezone (`Africa/Addis_Ababa`, optional 06:00 traditional day rollover) intact.
   - Keep UI chrome (`PCSidebar`, `AIChatPanel`, `PhoneTabBar`, modals, flat monochrome/sage theme tokens) and existing user workflows working across both desktop and phone viewports.
6. **Never duplicate existing functionality without checking the documented implementation.** Reuse `apiFetch`, `db`, `syncEngine`, `mergeDayUpdate`, `executeAIRequestWithFallback`, `getSessionUser`/`verifySession`, and the custom window event helpers. (Note: several legacy duplicates already exist — see [Known Issues](#known-issues--technical-debt).)
7. **Update `SYSTEM_DOCUMENTATION.md` whenever architecture, features, APIs, database schemas, environment variables, or critical workflows change.** Update the [Version & Verification Status](#version--verification-status) footer on every edit.
8. **Verify documentation claims against the actual source code before relying on them**, especially in rapidly evolving areas (Book pipeline, Telegram scheduler, and `mobile_app/`). Never assume other docs (`ARCHITECTURE.md`, `MOBILE_MIGRATION_PLAN.md`, `README.md`) are current where they conflict with source files.

---

## 1. System Overview

### 1.1 Product Purpose & Major Features
**Sam'Space** is a private, single-owner, offline-first personal productivity PWA, study companion, AI workspace, and Telegram automation platform with a companion Flutter mobile client. Major capabilities:
- **Offline-First Daily Planning:** To-Do list, 6 AM–10 PM time-blocking Day Planner with conflict detection, Automated Yesterday-Carryover Day Plan ("Auto-Plan"), Weekly Plans & AI Weekly Reports, Monthly Plans (AASTU & Video Editing priorities), Task Categories/Sections with daily targets, Rich Notes & 1-Minute Evening Review, Private Diary (text + offline photo upload queue), and Execution Analytics (`Recharts`).
- **Ethiopian Calendar & Clock Support:** Native 13-month Ethiopian calendar math and 06:00 Dawn (`12:00` Qen / `Mata`) `Africa/Addis_Ababa` day rollover (toggleable between Ethiopian and Gregorian via `localStorage['np_calendar_mode']`).
- **Clock-Epoch Pomodoro Timer:** Focus (`25m`) / Break (`5m`) timer anchored to wall-clock `Date.now()`, surviving reloads, screen locks, and sleep, writing `TimeLog` entries on completion.
- **Book Planner, Markdown Extraction & Quiz System:** Upload up to 100 MB PDFs, extract reading-order Markdown (`book.md`) and images (`images/`) via Python `extract_order_pdf.py` (`markdownExtractor.ts`), read documents seamlessly in `BookMarkdownModal.tsx` and `BookAnalyticsModal.tsx`, split readings into multi-day assignments (`readingPlan.ts`), generate concise conceptual study notes & 7-part Post-Reading Analysis (`dayN.md` Markdown + analysis), auto/manual publish to Telegram, and take adaptive 8-dimension quizzes on `/quiz` enriched optionally by Wikipedia, Wikiquote, ZenQuotes, Gutendex, YouTube, and Podcast Index.
- **Sam's AI Assistant & Text-Selection Integration:** Context-aware chat (`AIChatPanel.tsx`) powered by multi-key Groq/Gemini rotation + deterministic Book/Telegram tools (`moonBookTools.ts`) + JSON `ACTIONS:` planner commands + prompt-based Planning Interview Copilot + continuous duplex voice call mode + floating circular `SelectionAIButton` to send any selected/hovered text directly into the chat composer.
- **Telegram Ecosystem:** Channel publishing (`dayN.md` documents, quiz links, scheduled morning/evening briefs, custom scheduled messages, direct text/image/voice), private interactive Telegram bot chat (`/start`, `/model`, `/new`, `/history`, `/help`), and Telegram Mini App (`/mini-app`) verified with Telegram WebApp HMAC `initData`.
- **Voice & Speech Synthesis:** Multi-provider TTS failover chain (`elevenlabs` -> `piper` -> `openai` -> `free_tts` Google Translate fallback) plus browser `speechSynthesis` and dictation.
- **Companion Flutter Mobile Client (`mobile_app/`):** Native Dart/Flutter app sharing the same Next.js backend authentication, `/api/sync` delta protocol, Books, Quiz, Sam's AI, and Telegram endpoints.

### 1.2 Tech Stack & Runtime
| Layer | Technologies | Notes |
|---|---|---|
| **Web Framework** | Next.js `16.4.0` (App Router), React `19.3.0`, TypeScript `5` | `cacheComponents: true`, `partialPrefetching: true`, Tailwind CSS v4 + `@tailwindcss/turbopack` |
| **Custom Server & Real-Time** | Node.js `http`, `server.js`, `Socket.IO 4.8.4`, `node-cron 4.6.0` | Custom entrypoint (`npm start`) handles fast `/health`, CORS, Socket.IO, Next handler, and initializes `src/instrumentation.ts` cron |
| **Client Storage (Web)** | `dexie 4.4.6`, `dexie-react-hooks 4.4.0` | IndexedDB database `'NightPlannerDB'` (v1–v4) + `localStorage` / `sessionStorage` + Service Worker (`public/sw.js`) |
| **Cloud / Server Storage** | `@neondatabase/serverless 1.2.0` (Neon PostgreSQL) OR local JSON files in `.data/` / `BOOK_DATA_DIR` | Automatic fallback to `.data/server_db.json` and `.data/*.json` when `DATABASE_URL` is absent |
| **Media & Documents** | `cloudinary 2.11.0`, Python `extract_order_pdf.py` (`pymupdf`, `pillow`), `marked 18.1.0` | Cloudinary for diary photo uploads; PDF bytes, generated Markdown (`book.md`), and extracted image assets stored on disk (`BOOK_DATA_DIR`) & replicated to Neon (`book_files`, `book_markdown`, `book_assets`) |
| **AI & Voice** | Direct REST calls to Groq, Google Gemini, OpenAI TTS, ElevenLabs, Piper TTS, legacy FreeLLM Render gateway | Server-side key pools & cooldowns; client uses `marked 18.1.0` & `recharts 3.10.1` |
| **Mobile App (`mobile_app/`)** | Flutter (`3.47.9`), `flutter_riverpod 3.5.0`, `go_router 18.1.4`, `dio 5.11.1`, `sqflite 2.4.6`, `flutter_secure_storage 11.2.0` | Connects to `https://planner-26cd.onrender.com` (default build define) |
| **Testing & Linting** | `vitest 5.0.3` (`node` env), `eslint 9` (`eslint-config-next 16.4.0`) | `fileParallelism: false` in Vitest |

---

## 2. Project Structure

```text
c:\Users\yosee\Documents\planner\
├── server.js                      # Custom Node HTTP + Socket.IO production server (`npm start`); fast `/health` & CORS
├── next.config.ts                 # Next 16 config (`serverExternalPackages`, `cacheComponents`, `partialPrefetching`, Turbopack CSS)
├── schema.sql                     # Reference Neon Postgres DDL (partially out of sync with runtime DDL migrations)
├── render.yaml                    # Render cron service (`nightplanner-delivery-trigger` every 15m via `npm run cron:trigger`)
├── vitest.config.mts              # Vitest Node test environment (`@/*` alias, sequential files)
├── eslint.config.mjs              # Flat ESLint config (ignores vendored `pdf.js-extract/**`)
├── .env.example                   # Template env var reference (contains some stale names vs code — see Configuration)
├── .github/workflows/
│   ├── ci.yml                     # Node 22: `npm ci`, `npm test`, `npm run build` on `main` (no `npm run lint`)
│   └── books-cron.yml             # Backup GitHub Actions cron waking server & calling `POST /api/cron/books` every 15m
├── public/
│   ├── sw.js                      # Service worker (`sams-space-v2.0.0`): app shell precache, offline nav fallback, never caches `/api/`
│   ├── manifest.json              # PWA standalone manifest (`#11120f`)
│   ├── fonts/                     # Optional local fonts (`Demon Slave.ttf`, `handlove/`)
│   └── icons/                     # App icons (`icon-192.png` default Sam's AI avatar, etc.)
├── scripts/
│   ├── start-next.mjs             # Alternate `next start` spawner without `server.js` Socket.IO / `/health`
│   ├── trigger-scheduled-delivery.mjs # Used by Render Cron & CI to wake `/health` & POST `/api/cron/books`
│   ├── generate-lifetime-token.mjs # CLI helper to mint non-expiring (`expiresAt: 0`) HMAC session token
│   ├── generate-icons.js / build-icons.js # Icon generators (`build-icons.js` imports missing `sharp`)
├── src/
│   ├── instrumentation.ts         # Next Node runtime hook: calls `initScheduler()` + auto-registers Telegram webhook & menu button in prod
│   ├── proxy.ts                   # Next 16 CORS/preflight handler matching `/api/:path*` and `/health` (does NOT enforce auth)
│   ├── types/index.ts             # Canonical domain interfaces (`Task`, `Section`, `Day`, `WeeklyPlan`, `MonthlyPlan`, `OfflineMediaItem`, `SyncOperation`, `SyncPayload`, `RouteContext`, etc.)
│   ├── app/
│   │   ├── layout.tsx             # Root HTML shell (`data-theme="dark"`), mounts `<SmoothScrollProvider />` & `<ScrollRevealController />`
│   │   ├── globals.css            # Flat charcoal/paper CSS tokens, push-resize flexbox layout, modal/responsive styles, scroll-reveal `@keyframes`
│   │   ├── page.tsx               # Main SPA shell: auth/idle lock gate, URL deep links, lazy tabs, header, sidebars, timer shortcuts, `SelectionAIButton`
│   │   ├── books/page.tsx         # Server redirect (`/books?...` -> `/?tab=books&...`, `instant = false`)
│   │   ├── quiz/page.tsx          # Standalone adaptive Book Quiz page (`localStorage` answers + `#separate-answer-key` + confetti)
│   │   ├── mini-app/page.tsx      # Telegram Mini App wrapper -> `<TelegramMiniAppClient />`
│   │   ├── health/route.ts        # Duplicate of `/api/health` (intercepted by `server.js` under `npm start`)
│   │   └── api/                   # 51 API Route Handler files (auth, sync, tasks, files, ai, voice, books, quiz, telegram, cron, health)
│   ├── components/
│   │   ├── Header.tsx             # Top bar: mobile menu button, sync status pill (`useSync()`), Pomodoro widget, theme toggle, settings, lock
│   │   ├── Auth/MasterLockScreen.tsx # Fullscreen password unlock screen (`POST /api/login`)
│   │   ├── Navigation/            # `PCSidebar.tsx` (hover/pin push dock), `PhoneTabBar.tsx`, `useExpandableSidebar.ts`, `UpdateBanner.tsx`
│   │   ├── Layout/                # `SmoothScrollProvider.tsx` (damped stepped-wheel scroll), `ScrollRevealController.tsx` (IO/MutationObserver reveals)
│   │   ├── Shared/                # `ErrorBoundary.tsx`, `ScreenSkeleton.tsx`, `ActionFeedbackHost.tsx`
│   │   ├── Chat/                  # `AIChatPanel.tsx` (active Sam's AI drawer/modal + history sidebar + live voice call), `FormattedMessage.tsx`, `SelectionAIButton.tsx`
│   │   ├── Modals/                # `AIPlanModal.tsx`, `AutoPlanReviewModal.tsx`, `TaskFormModal.tsx`, `ScheduleConflictModal.tsx`, `ManualTimeModal.tsx`, `LoginModal.tsx`, `ImagePreviewModal.tsx`
│   │   ├── TodoList/TodoListScreen.tsx # Active primary To-Do screen
│   │   ├── Plan/                  # `DayPlannerScreen.tsx` + `PlanScreen.tsx` (time blocks, day sheet, auto-plan, conflict modal)
│   │   ├── Weekly/, Monthly/, AddTask/, Category/, Note/, Diary/, Analytics/, Settings/ # Active screens
│   │   ├── Books/                 # `BookPlannerScreen.tsx`, `BookMarkdownModal.tsx`, `BookAnalyticsModal.tsx`, `InteractiveQuizCard.tsx`, `LiveBookDeliveryCountdown.tsx`
│   │   ├── Telegram/              # `TelegramMiniAppClient.tsx`, `BriefSchedulingModal.tsx`
│   │   └── Today/, Todo/, Progress/, FreeLLM/ # Legacy/unmounted screens & FreeLLM UI monolith
│   └── lib/
│       ├── db/index.ts            # Dexie `SamsSpaceDB` (`'NightPlannerDB'` v1–v4), `mergeDayUpdate`, `enqueueSyncOperation`, `getUnsyncedChanges`
│       ├── api/apiClient.ts       # `apiFetch` & `getApiUrl`: attaches Bearer token, `credentials: 'include'`, `np_custom_api_url` override
│       ├── sync/                  # `syncEngine.ts` (4-phase queue/delta sync + backoff), `syncLogic.ts` (merges), `socketClient.ts`, `useSync.ts`
│       ├── data/sampleData.ts     # Default section seeding & partial JSON export/import (4 core tables only)
│       ├── date/                  # `ethiopianCalendar.ts`, `ethiopianTime.ts`, `bookDeliverySchedule.ts`
│       ├── plan/                  # `autoPlan.ts`, `scheduleConflict.ts`, `weeklyPlanUtils.ts`
│       ├── timer/useTimer.ts      # Wall-clock Pomodoro hook -> `db.meta['activeTimer']` & `db.timeLogs`
│       ├── hooks/useDeviceType.ts # Responsive `isPhone` (`<768px`) / `isPC` hook
│       ├── notifications/notificationManager.ts # Web Notification API alerts + Web Audio chime
│       ├── pwa/registerSw.ts      # Registers `/sw.js` & fires update events + `navigator.storage.persist()`
│       ├── utils/                 # `actionFeedback.ts`, `colors.ts`, `image.ts`, `smoothScroll.ts`, `scrollReveal.ts`
│       ├── chat/selectionUtils.ts # Floating AI button placement & prompt formatting helpers
│       ├── voice/                 # `wakeWordMatcher.ts`, `wakeWordManager.ts`, `voiceIntentParser.ts` (browser-side; mostly legacy)
│       ├── books/                 # `types.ts`, `questionStrategy.ts` (8-dimension quiz taxonomy & prompt contracts)
│       ├── freellm/catalog.ts     # Model catalog metadata (shared with server re-export)
│       └── server/                # Node-only backend services:
│           ├── auth.ts, neon.ts, localDb.ts, tasks.ts, files.ts, cloudinary.ts
│           ├── ai/                # `providers.ts`, `prompts.ts`, `copilot.ts`, `interview.ts`, `validator.ts`, `responseInstructions.ts`
│           ├── freellm/           # `gateway.ts`, `multimodal.ts`, `catalog.ts`
│           ├── books.ts, bookAssignments.ts, readingPlan.ts, studyNotes.ts, moonBookTools.ts, autoBookPublishing.ts, bookScheduler.ts
│           ├── books/             # `markdownExtractor.ts`, `learningContent.ts`, `bookQuiz.ts`, `quizShuffle.ts`, `sourceCoverage.ts`
│           ├── sources/           # `index.ts`, `cache.ts`, `enrichment.ts`, `wikipedia.ts`, `wikiquote.ts`, `zenquotes.ts`, `gutendex.ts`, `youtube.ts`, `podcastIndex.ts`
│           ├── telegram.ts, telegramAiChat.ts, telegramFormatter.ts, telegramTaskAlerts.ts, telegramWebAppAuth.ts
│           ├── scheduler/         # `index.ts`, `service.ts`, `briefs.ts`, `scheduledMessages.ts`, `types.ts`
│           └── voice/             # `synthesizer.ts`, `textChunker.ts`, `types.ts`, `providers/{elevenlabs,piper,openaiTts,freeTts}.ts` + `voiceAssistantService.ts`
└── mobile_app/                    # Companion Flutter client (`lib/core/{auth,database,network,sync,storage,timer,date}`, `lib/features/`, `lib/app/`)
```

---

## 3. Architecture & Application Flows

### 3.1 High-Level Component & Service Topology
```text
┌─────────────────────────────┐         ┌────────────────────────────────────────┐
│ Browser / PWA (`src/app`)   │         │ Flutter App (`mobile_app/`)            │
│ • Dexie `NightPlannerDB`    │         │ • SQLite (`sqflite`: `planner_records`) │
│ • `syncEngine` + `apiFetch` │         │ • `SyncService` + `Dio` + `TokenStore` │
└──────┬───────────────┬──────┘         └──────┬─────────────────────────────────┘
       │ HTTPS / REST  │ Socket.IO             │ HTTPS / REST (Bearer JWT/HMAC)
       ▼               ▼                       ▼
┌────────────────────────────────────────────────────────────────────────────────┐
│ `server.js` (HTTP `0.0.0.0:PORT` + Socket.IO `sync:push` -> `sync:remote_update`) │
│  └── `src/proxy.ts` CORS/Preflight ──► Next.js 16 App Router (`/api/**`, pages)│
│  └── `src/instrumentation.ts` ───────► `node-cron * * * * *` Scheduler + Bot   │
└───────┬──────────────────────────┬────────────────────────┬────────────────────┘
        │                          │                        │
        ▼                          ▼                        ▼
┌───────────────────┐    ┌──────────────────┐    ┌───────────────────────────────┐
│ Data Storage      │    │ AI & Voice       │    │ Books, Sources & Telegram     │
│ • Neon PostgreSQL │    │ • Groq / Gemini  │    │ • `BOOK_DATA_DIR`/`.data/`    │
│ • `.data/*.json`  │    │ • FreeLLM gw     │    │ • `extract_order_pdf.py` (.md)│
│ • Cloudinary      │    │ • 11Labs/OAI/Ppr │    │ • Telegram Bot API & Webhook  │
└───────────────────┘    └──────────────────┘    └───────────────────────────────┘
```

### 3.2 Startup Sequences
1. **Server Startup (`npm start` -> `server.js` -> `src/instrumentation.ts`)**:
   - `server.js` binds HTTP + Socket.IO immediately on `0.0.0.0:PORT` so `GET /health` returns `200 OK` during Render cold starts before Next.js finishes preparing (`nextReady = true`).
   - `app.prepare()` triggers `src/instrumentation.ts` `register()` under `NEXT_RUNTIME === 'nodejs'`, which initializes the global `node-cron` scheduler singleton (`Symbol.for('__NIGHTPLANNER_CRON_SCHEDULER__')`, `'* * * * *'` + 3-second initial sweep) and, when `NODE_ENV === 'production' && TELEGRAM_WEBHOOK_SECRET`, asynchronously sets the Telegram bot webhook (`<origin>/api/telegram/webhook`) and bot Menu Button (`"Sam's AI"` -> `/mini-app`).
2. **Web Client Startup (`src/app/layout.tsx` -> `src/app/page.tsx`)**:
   - `layout.tsx` sets `data-theme="dark"` and mounts `<SmoothScrollProvider />` + `<ScrollRevealController />`.
   - `page.tsx` hydrates `isMounted = true`, computes today's planning date via `getTodayDate()` (06:00 `Africa/Addis_Ababa` traditional boundary unless `localStorage['np_calendar_mode'] === 'gregorian'`), handles `?quiz=<id>` redirect to `/quiz` or `?tab=...` deep-link state, calls `registerServiceWorker()`, `requestPersistentStorage()`, and `seedDefaultSectionsIfEmpty()`, restores UI preferences from `localStorage`, and binds custom `window` navigation/timer events.
   - **Auth Gate:** Checks `localStorage['np_session_token']`, `sessionStorage['np_active_tab_session'] === '1'`, and `np_session_last_activity` (`<= 1 hour` idle window), then verifies via `GET /api/auth/verify`. Offline network errors keep existing non-expired sessions unlocked for local-first usage; otherwise `<MasterLockScreen />` prompts for `APP_PASSWORD` (`POST /api/login`).
   - **Post-Auth Activation:** `<Header />` mounts and invokes `useSync()` -> `syncEngine.init()` (connects Socket.IO, schedules 30s/60s sync loops, runs an initial delta sync after 300ms). Active tab screen lazy-loads via `React.lazy` under `<ErrorBoundary>` + `<Suspense fallback={<ScreenSkeleton />}>`. `<SelectionAIButton />` mounts globally alongside the optional draggable AI launcher button and `<AIChatPanel />`.
3. **Standalone Sub-Routes:**
   - `/books` (`src/app/books/page.tsx`): Redirects immediately to `/?tab=books&...` preserving `bookId` / `assignmentId`.
   - `/quiz` (`src/app/quiz/page.tsx`): Wrapped in `<Suspense>`, loads `GET /api/quiz`, restores saved in-progress/submitted state from `localStorage['np_quiz_<id>']`.
   - `/mini-app` (`src/app/mini-app/page.tsx`): `<TelegramMiniAppClient />` loads Telegram's WebApp SDK, exchanges `window.Telegram.WebApp.initData` via `POST /api/telegram/mini-app/auth` for a 12-hour `np_session_token`, syncs theme/viewport variables, and mounts `<AIChatPanel isOpen isPhone />`.

---

## 4. AI-Oriented File Navigation Map

| Feature | Main files | Supporting files | What to read before editing |
|---|---|---|---|
| **App Shell, Routing & Auth Gate** | `src/app/page.tsx`, `src/app/layout.tsx`, `src/components/Auth/MasterLockScreen.tsx`, `src/proxy.ts`, `server.js` | `src/components/Header.tsx`, `src/components/Modals/LoginModal.tsx`, `src/lib/server/auth.ts`, `src/app/api/{login,logout,auth/verify}/route.ts` | Read `page.tsx` auth/idle session logic (`np_active_tab_session`, `SESSION_IDLE_LIMIT_MS`), `auth.ts` HMAC token/rate-limit logic, and `server.js` CORS handling. |
| **Push-and-Resize Navigation & Chat Sidebars** | `src/components/Navigation/{PCSidebar,PhoneTabBar,useExpandableSidebar}.ts(x)`, `src/app/globals.css`, `src/components/Chat/AIChatPanel.tsx` | `src/components/Navigation/sidebarPushLayout.test.tsx`, `src/lib/hooks/useDeviceType.ts` | Inspect `.app-workspace`, `.workspace-sidebar-slot`, `.workspace-chat-slot`, and `.chat-sidebar-slot` Flexbox flow in `globals.css` (`overflow-x: clip`, `flex-basis` transitions). Never switch to `position: absolute` overlays on desktop. |
| **Theme, Scroll Reveal & Smooth Scroll** | `src/app/globals.css`, `src/components/Layout/{SmoothScrollProvider,ScrollRevealController}.tsx` | `src/lib/utils/{smoothScroll,scrollReveal,colors}.ts`, `src/lib/utils/{smoothScroll,scrollReveal}.test.ts` | Inspect CSS token system (`:root` dark charcoal vs `[data-theme="light"]` paper), `isSteppedMouseWheelEvent`, `SCROLL_REVEAL_QUERY`, and `data-reveal-state` transitions. |
| **IndexedDB & Offline-First Sync** | `src/lib/db/index.ts`, `src/lib/sync/syncEngine.ts`, `src/lib/sync/syncLogic.ts`, `src/app/api/sync/route.ts` | `src/lib/sync/{socketClient,useSync}.ts`, `src/lib/server/{neon,localDb}.ts`, `src/types/index.ts`, `src/lib/api/apiClient.ts` | Understand `SamsSpaceDB` v1–v4 stores, `synced === 0` flags, `offlineMedia`, `syncOps` coalescing, 4-phase `triggerSync()`, `server_seq` queries, and `mergeDayRecordsConflictSafe`. |
| **To-Do, Day Planner, Auto-Plan & Time Logs** | `src/components/TodoList/TodoListScreen.tsx`, `src/components/Plan/{DayPlannerScreen,PlanScreen}.tsx`, `src/components/AddTask/AddTaskScreen.tsx`, `src/components/Category/CategoryScreen.tsx` | `src/lib/plan/{autoPlan,scheduleConflict}.ts`, `src/lib/timer/useTimer.ts`, `src/components/Modals/{TaskFormModal,AutoPlanReviewModal,ScheduleConflictModal,ManualTimeModal,AIPlanModal}.tsx`, `src/lib/server/tasks.ts` | Note custom events (`samsspace:*` / `nightplanner:*`), `mergeDayUpdate`, clock-epoch `ActiveTimer`, and `tasks.ts` missing `server_seq` update caveat. |
| **Weekly, Monthly, Notes, Analytics & Settings** | `src/components/Weekly/WeeklyPlanScreen.tsx`, `src/components/Monthly/MonthlyPlanScreen.tsx`, `src/components/Note/{NoteScreen,VisualRichEditor}.tsx`, `src/components/Analytics/{AnalyticsScreen,FullScreenDailyGraphModal}.tsx`, `src/components/Settings/SettingsScreen.tsx` | `src/lib/plan/weeklyPlanUtils.ts`, `src/lib/data/sampleData.ts`, `src/lib/date/{ethiopianCalendar,ethiopianTime}.ts`, `src/app/api/ai/weekly-report/route.ts` | Check `mergeDayUpdate` for notes/review storage in `days.sheetData` / `days.review`, 100-word weekly prompt constraint, and `sampleData.ts` 4-table export limitation. |
| **Private Diary & Photo Uploads** | `src/components/Diary/DiaryScreen.tsx`, `src/app/api/files/route.ts`, `src/app/api/files/[id]/route.ts`, `src/lib/server/{files,cloudinary}.ts` | `src/lib/utils/image.ts`, `src/lib/db/index.ts` (`offlineMedia`, `syncOps`), `src/lib/sync/syncEngine.ts` | Read image compression (`MAX_DIARY_PHOTOS = 8`), `offline-media://<id>` placeholder flow, Cloudinary MIME/size validation, and `operationId` upload idempotency. |
| **Sam's AI Chat, Text Selection & Copilot** | `src/components/Chat/{AIChatPanel,FormattedMessage,SelectionAIButton}.tsx`, `src/app/api/ai/chat/route.ts`, `src/lib/server/ai/{providers,copilot,prompts,interview,validator,responseInstructions}.ts` | `src/lib/chat/selectionUtils.ts`, `src/lib/server/moonBookTools.ts`, `src/app/api/ai/{config,history,plan-interview,generate-day-plan,weekly-report}/route.ts` | Note deterministic pre-LLM intercepts (`moonBookTools`), `ACTIONS:` JSON prompt extraction, `providers.ts` `_1.._3` key rotation vs `gateway.ts`, and `ai/history` localDb-only storage. |
| **Book Upload, Markdown Extraction & Reader** | `src/components/Books/{BookPlannerScreen,BookMarkdownModal,BookAnalyticsModal}.tsx`, `src/lib/server/books.ts`, `src/lib/server/books/markdownExtractor.ts`, `extract_order_pdf.py` | `src/app/api/books/{route,[id]/route,[id]/extract/route,[id]/markdown/route,[id]/assets/[...assetPath]/route,[id]/pages/route,[id]/pdf/route}.ts`, `src/lib/books/types.ts` | Read `BOOK_DATA_DIR` disk + Neon `book_files`/`book_markdown`/`book_assets`/`book_tombstones` persistence, `extract_order_pdf.py` invocation, Markdown section range slicing, and protected image serving. |
| **Reading Plan, Study Notes, Quiz & Enrichment** | `src/lib/server/{readingPlan,studyNotes,bookAssignments,autoBookPublishing,bookScheduler}.ts`, `src/lib/server/books/{learningContent,bookQuiz,quizShuffle,sourceCoverage}.ts`, `src/app/quiz/page.tsx`, `src/app/api/quiz/route.ts` | `src/lib/books/questionStrategy.ts`, `src/lib/server/sources/*`, `src/app/api/books/[id]/assignments/**`, `src/app/api/books/assignment-lookup/route.ts`, `src/lib/date/bookDeliverySchedule.ts`, `src/components/Books/{InteractiveQuizCard,LiveBookDeliveryCountdown}.tsx` | Check source completeness + OCR review guards, `dayN.md` + 7-part Post-Reading Analysis sanitization rules, 8-dimension quiz rules (answer key stripped on `GET /api/quiz`), and `sourceCoverage.ts`. |
| **Telegram Bot, Mini App & Schedulers** | `src/lib/server/{telegram,telegramAiChat,telegramFormatter,telegramTaskAlerts,telegramWebAppAuth}.ts`, `src/lib/server/scheduler/{index,service,briefs,scheduledMessages,types}.ts`, `src/instrumentation.ts` | `src/app/api/telegram/**`, `src/app/api/cron/{books,briefs}/route.ts`, `src/components/Telegram/{TelegramMiniAppClient,BriefSchedulingModal}.tsx`, `src/app/mini-app/page.tsx`, `render.yaml`, `.github/workflows/books-cron.yml`, `scripts/trigger-scheduled-delivery.mjs` | Understand `* * * * *` cycle mutex, `claimDueBookPublishJobs` / `claimBriefDelivery`, `uncertain` delivery retry blocks, `[BookTitle][Day].md` Telegram attachments, webhook allowlist, and `initData` HMAC checks. |
| **Voice / TTS & Legacy FreeLLM** | `src/lib/server/voice/{synthesizer,textChunker,types,providers/*}.ts`, `src/lib/server/voiceAssistantService.ts`, `src/lib/server/freellm/{gateway,multimodal,catalog}.ts` | `src/app/api/voice/{config,synthesize}/route.ts`, `src/app/api/ai/{voice-assistant,freellm/*}/route.ts`, `src/lib/voice/*`, `src/components/FreeLLM/*` | Separate active `/api/voice/*` & `freellm/gateway.ts` server callers from unmounted `FreeLLMAssistant.tsx` / `TelegramQuickSend.tsx` / unused `freellm/{speech,generate-*}` routes. |
| **Flutter Mobile App** | `mobile_app/lib/main.dart`, `mobile_app/lib/app/{router,theme}.dart`, `mobile_app/lib/core/{providers,database/local_database,sync/sync_service,network/api_client,auth/auth_repository,storage/token_store,date/planner_dates}.dart` | `mobile_app/lib/core/models/planner_models.dart`, `mobile_app/lib/features/**`, `mobile_app/pubspec.yaml`, `MOBILE_MIGRATION_PLAN.md`, `MOBILE_SETUP.md`, `TESTING_REPORT.md` | Uses `sqflite` (`planner_records` + `app_meta`) + Riverpod + GoRouter + Dio Bearer auth targeting deployed Next.js backend. |

---

## 5. Comprehensive Feature Documentation

### 5.1 Core Planning, Calendar & Analytics
- **Dates & Ethiopian Rollover (`src/lib/date/ethiopianTime.ts`, `ethiopianCalendar.ts`):** By default, `getTraditionalDayDate()` in `Africa/Addis_Ababa` (UTC+3) treats `00:00–05:59` as belonging to the previous calendar day (`06:00 AM` starts the new day and `12:00 am` Habesha dawn clock). Controlled on client via `localStorage['np_calendar_mode']` (`'ethiopian'` default vs `'gregorian'`). `ethiopianCalendar.ts` converts dates accurately across 13 months via Julian Day Number (`JDN` epoch `1723856`). **Mobile parity:** `mobile_app/lib/core/date/planner_dates.dart` mirrors the same rule.
- **Tasks & Sections (`TodoListScreen.tsx`, `CategoryScreen.tsx`, `AddTaskScreen.tsx`, `TaskFormModal.tsx`):** Every task captures *what* (`title`/`description`), *how* (`strategy`), *how long* (`estimatedMinutes`, `startTime`/`endTime`, `targetMinutes`), and *done means* (`doneMeans`). Tasks mutate Dexie `db.tasks` (`synced: 0`), call `syncEngine.notifyLocalMutation()`, and broadcast `window` events (`samsspace:task-created`, etc., plus `nightplanner:*` compatibility aliases).
- **Day Planner & Auto-Plan (`DayPlannerScreen.tsx`, `PlanScreen.tsx`, `src/lib/plan/autoPlan.ts`, `scheduleConflict.ts`, `AutoPlanReviewModal.tsx`, `ScheduleConflictModal.tsx`):**
  - Displays 6 AM–10 PM hourly slot assignments alongside Meals, Water intake, Exercise, Goals/Calls/Errands, and Notes inside `Day.sheetData`.
  - Auto-Plan scans yesterday's unfinished tasks and evening review (`review.change`) to propose carryover schedules; `scheduleConflict.ts` detects overlapping time windows (`HH:MM`) for conflict confirmation.
- **Weekly & Monthly Plans (`WeeklyPlanScreen.tsx`, `MonthlyPlanScreen.tsx`, `weeklyPlanUtils.ts`):** Stored in `db.weeklyPlans` and `db.monthlyPlans`. Weekly prompts enforce a 100-word requirement and can generate an AI summary via `POST /api/ai/weekly-report`.
- **Notes & Diary (`NoteScreen.tsx`, `VisualRichEditor.tsx`, `DiaryScreen.tsx`):**
  - Notes store rich HTML (`contentEditable` + `execCommand`) inside `Day.sheetData.notes` alongside end-of-day reflection `Day.review` (`worked`, `blocked`, `change`, plus reflection prompts).
  - Diary stores reflection text and up to 8 compressed JPEG photos/day inside `Day.sheetData.diary` via transactional `mergeDayUpdate`. **Note:** Diary records are standard database entries, not client-side encrypted.
- **Analytics (`AnalyticsScreen.tsx`, `FullScreenDailyGraphModal.tsx`):** Computes focus duration vs estimates, period comparisons (`days`, `weeks`, `months`, `year`, `ranking`), and Recharts `ComposedChart`/`BarChart` visualizations client-side directly from Dexie `timeLogs`, `tasks`, and `sections`.
- **Pomodoro Timer (`src/lib/timer/useTimer.ts`, `src/lib/notifications/notificationManager.ts`):** Persists `ActiveTimer` (`startedAt`, `accumulatedMs`, `targetDurationMs`, `mode: 'focus' | 'break'`) in `db.meta['activeTimer']`. Recomputes elapsed time from `Date.now()`, writes `TimeLog` entries on 25-minute focus completion or manual stop, triggers browser notifications + Web Audio chimes, and supports global spacebar/action events.

### 5.2 Offline-First Data & Synchronization (`src/lib/db/index.ts`, `src/lib/sync/`)
- **Write-Local-First:** Every user action updates Dexie (`'NightPlannerDB'`) immediately with `synced: 0` and an `updatedAt = Date.now()` timestamp. No UI action waits on network availability.
- **4-Phase Sync Cycle (`syncEngine.triggerSync()`):** Runs on initial mount (after 300ms via `<Header />` -> `useSync()`), network `online`, tab `focus`/`visibilitychange`, `pagehide`, Socket.IO `sync:remote_update`, `notifyLocalMutation()` (3000ms coalesce + 120s max debounce; note `offlineMedia` triggers immediate sync if online + token present), and 30s/60s intervals:
  1. **Offline Media Queue:** Uploads `db.offlineMedia` items (`pending`/`uploading`/`failed`) to `POST /api/files` with deterministic `operationId`. Replaces `offline-media://<id>` placeholders inside `db.days` transactionally with returned `secureUrl` + `fileId` and marks affected `Day` rows `synced: 0`.
  2. **Sync Operations Queue:** Executes coalesced `db.syncOps` FIFO (`book_delete`, `book_update`, `file_delete` with `?idempotent=1`). Removes completed ops; preserves retryable failures.
  3. **Core Delta Sync (`POST /api/sync`):** Captures `pushedTimestamps` before POSTing dirty rows (`synced === 0`) across 6 collections (`sections`, `tasks`, `timeLogs`, `days`, `weeklyPlans`, `monthlyPlans`), stripping temporary `offline-media://` photo entries via `sanitizeDayForCloudPush` before transit. Marks acknowledged rows `synced: 1` *only if* `latest.updatedAt <= pushedAt`. Prunes uploaded `offlineMedia` rows *only after* the referencing `Day` row confirms `synced: 1`. Merges server delta changes (`server_seq > lastServerSeq`) inside a single Dexie RW transaction using `resolveRecordConflict` and `mergeDayRecordsConflictSafe`.
  4. **Book Snapshot Sync:** Pulls `GET /api/books`, merges remote books + tombstones without overwriting queued `syncOps` edits/deletes.
- **Field-Safe Day Conflict Merge (`src/lib/sync/syncLogic.ts`):** Prevents notes/diary/review/meals/schedule changes on Phone from wiping diary photos/notes edited concurrently on PC. Sequential edits matching `notesBaseUpdatedAt` / `textBaseUpdatedAt` cleanly replace; true concurrent text edits concatenate with `\n\n--- [Other device edit] ---\n` (deduped). Diary photos union by `operationId || fileId || id || url`, prefer remote cloud URLs over `offline-media://`, and subtract the union of `deletedPhotoIds`.
- **Real-Time Socket.IO Push (`server.js`, `socketClient.ts`):** When `triggerSync()` completes, client emits `sync:push`, server broadcasts `sync:remote_update` to peers. *(Caveat: unconditional emit currently creates an echo loop when 2+ peers stay connected — see Known Issues.)*

### 5.3 Sam's AI Chat, Selection Button, Planning Copilot & Voice
- **Sam's AI Chat (`AIChatPanel.tsx`, `/api/ai/chat`, `/api/ai/history`):**
  - Renders inside `.workspace-chat-slot` on desktop (in-flow push-and-resize), as a full modal on phone, and as the root screen on Telegram `/mini-app`.
  - Contains a matching push-and-resize internal conversation history sidebar (`.chat-sidebar-slot`, pinned/hovered via `useExpandableSidebar`, collapsed by default when chat opens).
  - Conversations/messages cache in Dexie (`aiConversations`, `aiMessages`) and persist on server via `/api/ai/history` (**Note:** `/api/ai/history` writes to `localDb` `.data/server_db.json`, NOT Neon `ai_conversations`/`ai_messages`).
  - **Execution Funnel inside `POST /api/ai/chat`:**
    1. Intercepts `"generate ... and send to telegram"` (`detectGenerateAndSendTelegramIntent` -> LLM generate -> `sendTelegramTextToChannel`).
    2. Intercepts deterministic Book & Telegram commands (`detectMoonBookIntent` -> `executeMoonBookIntent` supporting 21 intents such as `today`, `extract`, `plan`, `notes`, `approve`, `publish`, `reschedule`, `pause`, `resume`, `search_gutenberg`, `research_sources`).
    3. Otherwise constructs system prompt incorporating live planner context (`todayTasks`, `activeTimer`, `weeklyPlan`, `monthlyPlan`, `sections`), untrusted Book/Telegram DB context if regex-matched (`getMoonApplicationContext`), `AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS` (`responseInstructions.ts`), and `ACTIONS:` JSON grammar.
    4. Streams SSE or returns JSON via `streamAIRequestWithFallback` / `executeAIRequestWithFallback` (`providers.ts` rotating `groq-1..3` & `gemini-1..3` with 60s rate-limit cooldowns in non-streaming mode, falling back to deterministic `handleFallbackNaturalLanguage` on provider failure/offline).
    5. Parses `ACTIONS:` via `extractActionsAndCleanText` (`copilot.ts`). `create_task` & non-destructive `update_task` execute server-side in `executeServerActions`; all other client actions (`delete_*` with confirmation, timers, sections, plans, navigation) execute in Dexie inside `AIChatPanel.tsx` (`executeLocalAction`).
- **Text Selection AI Button (`SelectionAIButton.tsx`, `selectionUtils.ts`):**
  - Global listener captures non-collapsed text selections (`selectionchange`, `pointerup`, `keyup`) and mouse hovers (`140ms` debounce over readable containers, 12–1500 chars), ignoring form inputs, nav docks, chat header/actions, and `[data-ai-selection-ignore="true"]`.
  - Displays a floating `24px` desktop / `28px` touch circular Sam's AI avatar button beside the selection. Clicking opens the chat panel (`isAIChatOpen = true`) and inserts `Context:\n<exact text>\n\n` into the composer without auto-sending or stripping existing drafts.
- **Planning Copilot (`AIPlanModal.tsx`, `plan-interview`, `generate-day-plan`, `validator.ts`):** Runs a 2–4 question structured interview incorporating weekly/monthly/yesterday context, generates time-blocked tasks (`prompts.ts`), cleans overlaps/durations/budget bounds in `validateAndCleanAIPlan`, and falls back to algorithmic scheduling when offline/unconfigured.
- **Voice & TTS (`src/lib/server/voice/`, `voiceAssistantService.ts`, `/api/voice/*`):**
  - Active `AIChatPanel` uses `GET /api/voice/config`, `POST /api/voice/synthesize`, Web Speech API dictation, and a Continuous Duplex Live Voice Call loop (1500ms silence -> `/api/ai/chat` -> TTS playback).
  - Server `synthesizer.ts` routes across `elevenlabs` (multi-key round-robin rotation + 402 paid-voice auto-heal to Adam) -> `piper` -> `openai` -> `free_tts` (Google Translate TTS 180-char chunks), automatically failing over from `elevenlabs` to `piper` -> `free_tts`.
- **Legacy FreeLLM (`FreeLLMAssistant.tsx`, `gateway.ts`, `/api/ai/freellm/*`):** `FreeLLMAssistant.tsx` and `TelegramQuickSend.tsx` are unmounted from app routes, as are `WakeWordManager` and `/api/ai/voice-assistant`. However, `src/lib/server/freellm/gateway.ts` (`sendChatCompletionWithFallback`, checking `FREE_LLM_API_KEY_1..16`, `GEMINI_API_KEY_1..8`, `GROQ_API_KEY_1..8`) is actively used by `bookQuiz.ts`, `learningContent.ts`, `telegramFormatter.ts`, and `voiceAssistantService.ts`.

### 5.4 Books, Markdown Extraction, Quizzes & External Enrichment
- **Book Upload & Storage (`src/app/api/books/route.ts`, `src/lib/server/books.ts`):** Validates PDF magic header (`%PDF-`), 100 MB ceiling, integer page bounds (`startPage <= currentPage <= endPage`), duration (`1..365`), study minutes (`5..1440`), `postingTime` (`HH:mm`), `startDate`, and IANA timezone. Stores PDFs on disk (`<BOOK_DATA_DIR>/books/<id>.pdf`, defaulting `<BOOK_DATA_DIR>` to `<cwd>/.data`) AND mirrors binary bytes into Neon `book_files` (`BYTEA`) for ephemeral container recovery.
- **Deletion Tombstones (`book_tombstones` / `book-tombstones.json` / Dexie `db.bookTombstones`):** Prevents offline sync or background jobs from resurrecting deleted books.
- **Markdown Extraction Pipeline (`extract_order_pdf.py`, `markdownExtractor.ts`, `/extract`, `/markdown`, `/assets`):**
  - Invokes the repo-root Python extractor `extract_order_pdf.py` (without modifying the Python script; resolves an interpreter with `pymupdf` via `PYTHON_BIN` or standard Python candidates) into `<BOOK_DATA_DIR>/books/<id>/extracted/`, producing `book.md` (`<!-- page N -->` markers, headings, formatting, image refs), `book.json`, `manifest.json`, and `images/*`.
  - Persists `book_markdown` + `book_assets` (`BYTEA`) in Neon Postgres alongside disk storage, syncs `book_pages` directly from `book.md` so downstream consumers share one source of truth, and serves protected Markdown (`GET /api/books/[id]/markdown`) and images (`GET /api/books/[id]/assets/[...assetPath]`) inside `BookMarkdownModal.tsx` and `BookAnalyticsModal.tsx`.
- **Reading Plan, Study Notes & `dayN.md` Document (`readingPlan.ts`, `studyNotes.ts`, `learningContent.ts`, `telegram.ts`):**
  - `generateReadingPlan` segments uncompleted pages across `sectionsPerDay` (`1..10`) starting at `max(currentPage, highestCompletedPage + 1)` without modifying `completed` assignments. Uses chunked AI calls (`<= 8` pages / `22k` chars) with deterministic heading-based fallback.
  - Delivery & Study Materials enforce `sourceCoverage.ts` checks (contiguous page coverage + no unreviewed OCR text pages).
  - Telegram publishing builds `dayN.md` (`createLearningDocumentMarkdownFile`):
    1. `# Reading Information`
    2. `# Original Content` (verbatim `### [PDF Page N]` text sections)
    3. `# Post-Reading Analysis` — 7 strictly validated headings (`Main Idea`, `2–3 Key Concepts`, `Root Cause`, `Practical Action`, `Personal Connection` pulled from `sections`/`tasks`/`days`, `Previous-Day Connection`, `2–3 Reflection Questions`, plus closing `**Next Action Before Next Reading:**`). HTML/tables/MCQ choices/quiz URLs are stripped or rejected (`sanitizeAndValidatePostReadingAnalysis`), capped at 40 MB.
  - Telegram uploads the attachment named via `formatTelegramBookDocumentFilename` (`[PascalCaseTitle][Day].md`) via `sendDocument`, then sends the website quiz link in a separate `sendMessage` (`<origin>/quiz?assignmentId=<id>`).
- **8-Dimension Adaptive Quiz (`/quiz`, `/api/quiz`, `questionStrategy.ts`, `quizShuffle.ts`):**
  - Targets 8 categories (`Knowledge & Recall`, `Conceptual Understanding`, `Root Cause & Analysis`, `Personal Reflection`, `Practical Application`, `Situational Scenarios`, `Critical Thinking`, `Integration`) across 7 formats (`>= 60%` non-MCQ when possible), shuffling MCQ distractors/positions uniformly via Fisher-Yates (`quizShuffle.ts`).
  - `GET /api/quiz` strips `correctOptionIndex`, `sampleAnswer`, `authorPrinciple`, `interpretation`, and `explanation`. `POST /api/quiz` grades objective + written answers (`>= 70%` pass) and reveals `#separate-answer-key`.
  - **Website-only:** `/api/telegram/quiz` returns `410 Gone`; quiz polls on Telegram are disabled (`bookQuiz.ts` stubs throw/no-op).
- **External Enrichment (`src/lib/server/sources/`):** Aggregates Wikipedia, Wikiquote, ZenQuotes, Gutendex (`text/plain`), YouTube Data API v3, and Podcast Index (SHA-1 signed auth) inside `BoundedTtlCache` + `withRetry` for `/api/books/external-sources`, AI research tools, and `researchReadingEnrichment` (`enrichment.ts`). Note that active Telegram book publishing functions accept `_enrichment` without embedding it in `dayN.md`.

### 5.5 Telegram Integration & Background Automation
- **Background Scheduler (`src/lib/server/scheduler/`):**
  - Single-process `node-cron` (`'* * * * *'`, `noOverlap: true`) guarded by module mutex `isCycleRunning` and tracked on `global[Symbol.for('__NIGHTPLANNER_CRON_SCHEDULER__')]`.
  - **6-step `runScheduledDeliveryCycle`:**
    1. Recover stale (`> 10m`) `processing` book jobs/deliveries as `failed`/`uncertain` (`safeToRetry: false`), claim due non-paused `book_publish_jobs`, dispatch `dayN.md` + quiz link via Telegram, advance `book.currentPage`, auto-advance completely blank assignments, retry safe failures (max 5, exponential backoff), or queue Day N+1 on terminal Day N failure.
    2. `prepareAutomaticBookPublishing`: prepares up to 1 book or due draft per tick (extract -> OCR gate -> plan -> shift overdue drafts -> generate notes -> approve -> enqueue `book_publish_jobs`).
    3. Dispatch due `scheduled_messages` (`daily_plan`, `weekly_report`, `book_reading`, `custom_message`).
    4. `processDueBriefs`: single-owner (`'owner'`) daily `morning` (`08:00`) & `evening` (`20:00`) briefs in `Africa/Addis_Ababa`, honoring one-time skips/overrides/custom notes (`BriefSchedulingModal.tsx`), injecting Ethiopian date/clock + today's book load plan + planner tasks/reviews, using idempotency key `${briefType}_${userId}_${today}` (`telegram_brief_deliveries`).
    5. `processTelegramUpdates()` (currently stub no-op).
    6. Count unresolved failed/uncertain deliveries into diagnostic summary.
- **External Cron Keep-Alive:** Render cron (`render.yaml`, minutes `7,22,37,52`) runs `scripts/trigger-scheduled-delivery.mjs` (`MOON_APP_URL`, `BOOKS_CRON_SECRET`) and GitHub Actions (`.github/workflows/books-cron.yml`, minutes `12,27,42,57`) wakes `/health` and POSTs `/api/cron/books` so Render free-tier sleep does not skip deliveries.
- **Telegram Bot Webhook & Mini App (`webhook/route.ts`, `telegramAiChat.ts`, `telegramWebAppAuth.ts`, `mini-app/auth/route.ts`):**
  - Verifies `x-telegram-bot-api-secret-token` against `TELEGRAM_WEBHOOK_SECRET`, restricts private chats to numeric IDs in `TELEGRAM_MINI_APP_ALLOWED_USER_IDS`, serializes per-user updates in `userLocks`, handles `/start`, `/app`, `/ai`, `/model`, `/new`, `/history`, `/help`, inline callbacks (`tgai:*`), and delegates text directly in-process to `handleSamAIChat` (`POST /api/ai/chat`) with a 1-hour `'owner'` token, persisting history in `telegram_ai_chat_state` (Neon) / `server_db.json`.
  - Mini App exchanges Telegram WebApp `initData` (HMAC-SHA256 with `WebAppData` + bot token, `timingSafeEqual`, max 24h `auth_date` age, allowlist check) for a 12-hour `'owner'` session token.

### 5.6 Flutter Companion App (`mobile_app/`)
- Architecture: Riverpod + GoRouter (`ShellRoute` + 5 bottom tabs `/today`, `/plans`, `/add`, `/books`, `/more` plus `/category`, `/analytics`, `/diary`, `/notes`, `/settings`, `/assistant`, `/telegram`, `/quiz`) + Dio (`Authorization: Bearer`, clears token on `401`, rejects non-HTTPS in release builds) + `FlutterSecureStorage` + `sqflite` (`planner_records` & `app_meta`).
- Implements offline delta sync (`/api/sync`), tasks/sections/plans/timeLogs/clock timer, plain-text notes/review, diary text & `image_picker` photo upload (`/api/files`), full collection JSON backup export/import, Books CRUD/extraction/plan/notes/quiz/publish, Sam's AI & Moon AI text chat/history, and Telegram controls.
- **Missing vs Web:** Rich HTML notes, full PDF viewer & OCR page inspection modal, native local push notifications/background timers, wake-word/dictation/TTS playback, image/video generation UI.

---

## 6. Data Management, Storage & Synchronization

### 6.1 Client IndexedDB Schema (`src/lib/db/index.ts` — `'NightPlannerDB'`)
| Version | Table | Indexes / Key | Purpose |
|---|---|---|---|
| **v1** | `sections` | `id, order, updatedAt, deleted, synced, isSample` | Task categories & daily minute targets |
| **v1** | `tasks` | `id, date, sectionId, order, isCompleted, updatedAt, deleted, synced, isSample, mustDo` | Core planner tasks (includes rich formatting, strategy, doneMeans, schedule times) |
| **v1** | `timeLogs` | `id, taskId, date, updatedAt, deleted, synced, isSample` | Focus timer & manual time entries |
| **v1** | `days` | `id, date, updatedAt, deleted, synced, isSample` | `YYYY-MM-DD` container for `freeHours`, `review`, and `sheetData` (`notes`, `diary`, `photos`, `schedule`, meals, water, exercise) |
| **v1** | `meta` | `key` | Stores `'lastServerSeq'`, `'lastSyncedTime'`, `'draftTask'`, `'activeTimer'` |
| **v2** | `weeklyPlans` | `id, startDate, endDate, monthId, status, updatedAt, deleted, synced` | Weekly prompts, goals, commitments, AI weekly report |
| **v2** | `monthlyPlans` | `id, month, status, updatedAt, deleted, synced` | Monthly goals, AASTU & editing priorities |
| **v3** | `aiConversations` | `id, title, createdAt, updatedAt, userId` | Sam's AI cached conversation threads |
| **v3** | `aiMessages` | `id, conversationId, role, timestamp, userId` | Sam's AI cached messages & parsed `actions` |
| **v4** | `books` | `id, userId, status, updatedAt` | Cached `BookRecord` list (without bulky extracted page text) |
| **v4** | `bookTombstones` | `id, deletedAt` | Local deletion markers preventing deleted book resurrection |
| **v4** | `offlineMedia` | `id, operationId, targetDate, status, createdAt, updatedAt` | Queued compressed JPEG `dataUrl` items for diary photos (`offline-media://<id>`) |
| **v4** | `syncOps` | `id, operationId, kind, entityId, status, createdAt, updatedAt` | Coalesced non-delta ops: `'book_update' | 'book_delete' | 'file_delete'` |

### 6.2 Neon PostgreSQL vs Disk JSON Files
- **Routing Strategy by Module:**
  - `/api/sync`: **Exclusive branch** — Neon (`syncBatch`) if `getDb()` returns a client, else `localDb.ts` (`syncBatchLocal`).
  - `tasks.ts`, `files.ts`, `books.ts`, `bookAssignments.ts`, `bookScheduler.ts`, `telegram.ts`, `briefs.ts`, `scheduledMessages.ts`, `bookQuiz.ts`, `telegramAiChat.ts`, `freellm/gateway.ts`: Use Neon SQL when `DATABASE_URL` is configured and mirror or fall back to `.data/` / `BOOK_DATA_DIR` JSON files (watch out for exceptions in Known Issues!).
  - `/api/ai/history`: Reads and writes **only** `localDb.ts` (`.data/server_db.json`) — Neon's `ai_conversations` and `ai_messages` tables are unused!

| Entity / Group | Neon Postgres Table(s) | Where DDL Lives | Local Disk Path (`BOOK_DATA_DIR` or `.data/`) |
|---|---|---|---|
| **Planner Delta Sync** | `server_seq` sequence; `sections`, `tasks`, `time_logs`, `days`, `weekly_plans`, `monthly_plans` | `schema.sql` + `src/lib/server/neon.ts` (`ensureSchema`) *(columns differ!)* | `.data/server_db.json` (fixed `.data/`, ignores `BOOK_DATA_DIR`) |
| **Auth Rate Limit** | `auth_rate_limit` | `schema.sql` only **(unused in code)** | In-memory `Map` (`memoryAttempts`) in `src/lib/server/auth.ts` |
| **Media / Diary Files** | `files` (unique `idx_files_user_operation_id`) | `neon.ts` `ensureSchema` **(omitted from `schema.sql`)** | Metadata in `.data/server_db.json` (`files`); binaries stored on **Cloudinary** |
| **AI Chat History** | `ai_conversations`, `ai_messages` **(created but unused)** | `schema.sql` + `neon.ts` `ensureSchema` | `.data/server_db.json` (`aiConversations`, `aiMessages`, `freellmConversations`) |
| **Telegram AI Bot Chat** | `telegram_ai_chat_state` | `src/lib/server/telegramAiChat.ts` | `.data/server_db.json` (`telegramAiChats`) |
| **AI / Gateway Settings** | `gateway_settings` (`freellm/gateway.ts` only) | `src/lib/server/freellm/gateway.ts` | `.data/ai_config.json`, `.data/freellm_config.json` (ignores `BOOK_DATA_DIR`) |
| **Books, PDFs & Markdown** | `books`, `book_pages`, `book_files` (`BYTEA`), `book_markdown`, `book_assets` (`BYTEA`), `book_tombstones` | `schema.sql` (`books`, `book_pages` partial) + `src/lib/server/books.ts` | `<BOOK_DATA_DIR>/books.json`, `book-tombstones.json`, `books/<id>.pdf`, `books/<id>/pages.json`, `books/<id>/extracted/{book.md,book.json,manifest.json,images/*}`, `books/<id>/day<N>.md` |
| **Book Assignments & Jobs** | `book_assignments`, `book_publish_jobs`, `book_publish_settings` | `schema.sql` + `bookAssignments.ts` / `bookScheduler.ts` | `<BOOK_DATA_DIR>/book-assignments.json`, `book-publish-jobs.json`, `book-publish-settings.json` |
| **Book Quizzes** | `book_quiz_sessions`, `book_quiz_settings`, `book_quiz_poll_map` | `src/lib/server/books/bookQuiz.ts` | `<BOOK_DATA_DIR>/book-quiz-sessions.json`, `book-quiz-settings.json`, `book-quiz-poll-map.json` |
| **Telegram State & Briefs** | `telegram_deliveries`, `telegram_manual_sends`, `telegram_settings`, `telegram_brief_configs`, `telegram_brief_deliveries`, `scheduled_messages` | `schema.sql` (`telegram_deliveries`) + `telegram.ts`, `briefs.ts`, `scheduledMessages.ts` | `<BOOK_DATA_DIR>/telegram-deliveries.json`, `telegram-send-receipts.json`, `telegram-brief-settings.json`, `telegram-brief-deliveries.json`, `scheduled-messages.json` |

### 6.3 Flutter Mobile SQLite Schema (`mobile_app/lib/core/database/local_database.dart`)
- Uses `sqflite` (`planner_records` storing `(collection, id, date_key, updated_at, deleted, synced, data JSON)` for the 6 sync collections + `app_meta` key-value store tracking `lastServerSeq`, `apiBaseUrl`, and timer/preferences) paired with `FlutterSecureStorage` (`TokenStore`) for `np_session_token`.

---

## 7. API Documentation (All Routes)

### Auth, Health, Sync & Core Planner
| Endpoint | Methods | Auth | Responsibilities & Key Shapes |
|---|---|---|---|
| `/health` (`server.js` / `src/app/health/route.ts`) | `GET` | None | `server.js` intercepts in prod for fast Render probes (`{ status: 'ok', service: 'night-planner-backend', scheduler, uptime, port }`); `src/app/health/route.ts` checks Neon/local DB. |
| `/api/health` | `GET` | None | Next.js health check (`{ status: 'ok', service: 'sams-space-backend', database: 'neon_postgres'\|'server_shared_db', uptime, port }`). |
| `/api/login` | `POST` | Password + Rate limit (5/15m) | Validates `{ password }` against `APP_PASSWORD`. Returns `{ ok: true, token }` (100-yr HMAC token) & sets HttpOnly `np_session` cookie (`maxAge: 10y`). |
| `/api/logout` | `POST` | None | Clears `np_session` cookie (`maxAge: 0`). |
| `/api/auth/verify` | `GET` | Session | Validates Bearer / `x-session-token` / `np_session`. Returns `{ authenticated: true, userId }` or `401`. |
| `/api/sync` | `POST` | Session (`401`) | Delta sync: receives `{ lastServerSeq, sections, tasks, timeLogs, days, weeklyPlans, monthlyPlans }`, merges server writes (`updatedAt >=`), returns `{ ok, currentServerSeq, acknowledgedIds, serverChanges, storageEngine }`. |
| `/api/tasks` | `GET, POST` | Session (`401`) | Direct server task CRUD (`action: 'create'\|'update'\|'delete'`, `?date=`). **Warning:** `update`/`delete` do not advance `server_seq`. |
| `/api/files` | `POST, GET` | Session (`401`) | `POST`: multipart upload -> Cloudinary (503 if unconfigured) + `operationId` idempotency (`200 deduplicated` or `201`). `GET`: lists non-deleted files (`resourceType`, `limit`, `offset`). |
| `/api/files/[id]` | `GET, DELETE` | Session (`401`) | Fetches file metadata or deletes from Cloudinary (`invalidate: true`) + soft-deletes DB metadata (`?idempotent=1`). |

### AI & Voice Routes
| Endpoint | Methods | Auth | Responsibilities & Key Shapes |
|---|---|---|---|
| `/api/ai/chat` | `POST` | Session (`401`) | Main Sam's AI endpoint (accepts `{ messages, context, stream, preferredProvider }`). Intercepts Telegram/Book tool intents, streams SSE or returns JSON `{ ok, message, provider, actions }`. Also called in-process by Telegram bot webhook. |
| `/api/ai/config` | `GET, POST` | Session (`401`) | Reads/saves `.data/ai_config.json` (`activeProviderId`, `fallbackEnabled`, `modelOverrides`, masked pool status, verified Gemini/Groq model lists). |
| `/api/ai/history` | `GET, POST` | Session (`401`) | Saves/loads conversations (`?assistant=sams_ai\|freellm`, `action: 'save_conversation'\|'save_message'\|'delete_conversation'\|'sync'`) using `localDb.ts` only. |
| `/api/ai/plan-interview` | `POST` | Session (`401`) | Generates 2–4 JSON planning interview questions (AI -> `generateAlgorithmicPlanInterview` fallback). |
| `/api/ai/generate-day-plan` | `POST` | Session (`401`) | Generates day plan tasks from context + interview answers, validated/cleaned via `validateAndCleanAIPlan` (AI -> algorithmic fallback). |
| `/api/ai/weekly-report` | `POST` | Session (`401`) | Summarizes `weeklyPlan` + task/time metrics (note: calls AI with default `jsonMode: true`; rule-based fallback on error). |
| `/api/ai/voice-assistant` | `OPTIONS, POST` | **Weak (`getSessionUser` defaults `'owner'`)** | Legacy voice command intent parser & executor (`voiceAssistantService.ts`). **Does not reject unauthenticated requests.** |
| `/api/ai/freellm/chat` | `OPTIONS, POST` | Session (`401`) | Legacy FreeLLM multimodal/vision/Moon-intent chat endpoint (still tested in `responseInstructions.test.ts`; UI caller unmounted). |
| `/api/ai/freellm/status` | `OPTIONS, GET, POST` | `GET`: **None**; `POST`: Session | Inspects or updates `.data/freellm_config.json` / `gateway_settings` & gateway model readiness. |
| `/api/ai/freellm/transcribe` | `OPTIONS, POST` | **None** | Legacy multipart audio transcription via Groq `whisper-large-v3-turbo`. |
| `/api/ai/freellm/generate-image` | `OPTIONS, POST` | **None** | Unused proxy to Pollinations image generation. |
| `/api/ai/freellm/generate-video` | `OPTIONS, POST, GET` | **None** | Unused Pollinations video generation/polling proxy. |
| `/api/ai/freellm/speech` | `POST` | **Non-blocking (`_session`)** | Unused duplicate of `/api/voice/synthesize`. |
| `/api/voice/config` | `GET` | **None** | Returns active TTS provider, available voices, and masked ElevenLabs key pool counts. |
| `/api/voice/synthesize` | `POST` | **Non-blocking (`_session`)** | Converts up to 10,000 chars into MP3/WAV via `synthesizer.ts` (`X-Voice-*` headers, `499` on abort). |

### Books, Quizzes & External Sources Routes
| Endpoint | Methods | Auth | Responsibilities & Key Shapes |
|---|---|---|---|
| `/api/books` | `GET, POST` | Session (`401`) | `GET`: lists owned books (`?since=` filters updates + returns `tombstones`). `POST`: multipart PDF upload (`<= 100 MB`, `%PDF-`) creating `BookRecord` + disk/Neon PDF bytes. |
| `/api/books/[id]` | `PATCH, DELETE` | Session (`401`) | Updates book settings/metadata (`title`, `author`, pages, schedule, `autoPublish`, `status`) or deletes book + creates tombstone + cascades assignments/jobs/deliveries (`idempotent` on repeat). |
| `/api/books/[id]/pdf` | `GET` | Session (`401`) | Streams raw PDF binary (`?inline=true` for inline embed) with `X-Content-Type-Options: nosniff`. |
| `/api/books/[id]/extract` | `GET, POST` | Session (`401`) | Inspects or extracts a batch of pages (`batchSize` `1..100`, default `25`, 45s stale lock recovery, OCR fallback). |
| `/api/books/[id]/pages` | `GET, PATCH` | Session (`401`) | `GET`: `?stats=true \| ?pageNumber=N \| ?summaryOnly=true \| ?all=true \| from..to`. `PATCH`: updates page text manually & marks reviewed. |
| `/api/books/[id]/pages/review` | `POST` | Session (`401`) | Marks single `pdfPage` or `{ approveAll: true }` reviewed (`requiresReview = false`, `reviewedByUser = true`), setting book `'completed'` if 0 remain. |
| `/api/books/[id]/pages/[page]/preview` | `GET` | Session (`401`) | Lazily renders/returns JPEG page image (`?format=meta` returns JSON dims). |
| `/api/books/[id]/assignments` | `GET, POST` | Session (`401`) | Lists reading assignments + publish jobs, or runs `generateReadingPlan` (`replaceDraftAssignments`). |
| `/api/books/[id]/assignments/[assignmentId]` | `GET, PATCH` | Session (`401`) | Fetches assignment + original pages + missing/unreviewed checks, or updates assignment fields & reschedules approved job. |
| `/api/books/[id]/assignments/[assignmentId]/schedule` | `PATCH` | Session (`401`) | `action: 'reschedule' \| 'skip' \| 'cancel'`. |
| `/api/books/[id]/assignments/[assignmentId]/notes` | `POST, PATCH` | Session (`401`) | `POST`: generates AI `BookStudyNotes`. `PATCH`: edits/approves notes and upserts `book_publish_jobs`. |
| `/api/books/[id]/assignments/[assignmentId]/learning-package` | `GET, POST` | Session (`401`) | Returns or regenerates study package (`summary` / `examples` / `quiz`), blocked `409` if pages missing or OCR unreviewed. |
| `/api/books/[id]/assignments/[assignmentId]/quiz` | `GET, POST` | Session (`401`) | Inline modal quiz session (`regenerate`, `submit_answer`, `finish_session`). |
| `/api/books/[id]/assignments/[assignmentId]/publish` | `POST` | Session (`401`) | Publishes `dayN.md` + quiz link to Telegram immediately (supports `sendNow`, `override`, `forceRetryBlockedDelivery`, blank-page auto-advance). |
| `/api/books/assignment-lookup` | `GET` | Session (`401`) | Resolves `?assignmentId=` or `?quiz=` across book assignments to link book context for `/quiz`. |
| `/api/books/external-sources` | `GET, POST` | Session (`401`) | Queries or enriches external providers (`wikipedia`, `wikiquote`, `zenquotes`, `gutendex`, `youtube`, `podcast_index`). |
| `/api/quiz` | `GET, POST` | Session (`401`) | Standalone `/quiz` API: `GET` returns sanitized questions (answer key omitted, `?regenerate=1` rebuilds); `POST` grades `{ assignmentId, answers }` and returns key + score. |

### Telegram & Cron Routes
| Endpoint | Methods | Auth | Responsibilities & Key Shapes |
|---|---|---|---|
| `/api/telegram/status` | `GET, POST` | Session (`401`) | Inspects channel bot membership/admin permission (`getMe`, `getChat`, `getChatMember`) or persists `{ botToken, chatId }` to `telegram_settings`. |
| `/api/telegram/send` | `POST` | Session (`401`) | Direct channel send: JSON `{ text }` or multipart JPEG/PNG/WebP photo (`<= 10 MB`) / OGG/MP3/M4A voice (`<= 50 MB`). |
| `/api/telegram/deliveries` | `GET` | Session (`401`) | Lists `telegram_deliveries` history for owner. |
| `/api/telegram/automation` | `GET, POST` | Session (`401`) | Reads or toggles global `{ paused }` flag (`book_publish_settings`) + returns `book_publish_jobs`. |
| `/api/telegram/briefs` | `GET, POST` | Session (`401`) | Inspects morning/evening brief config/previews, updates schedule, triggers `send_now`, or manages one-time `skipNext`/`overrideTime`/`temporaryContent`. |
| `/api/telegram/task-alerts` | `GET, POST` | Session (`401`) | Previews/dispatches `morning_briefing`, `evening_review`, `task_reminder`, or `test_alert`. |
| `/api/telegram/quiz` | `GET, POST` | None | Deprecated: always returns `410 Gone` (`'Book quizzes are available on the website only.'`). |
| `/api/telegram/mini-app/auth` | `POST` | Telegram `initData` HMAC (`timingSafeEqual`) + User ID allowlist | Validates WebApp `initData` (<= 24h) + `TELEGRAM_MINI_APP_ALLOWED_USER_IDS`, returns 12-hour `np_session_token` & sets cookie. |
| `/api/telegram/webhook` | `POST, GET` | `x-telegram-bot-api-secret-token` (`TELEGRAM_WEBHOOK_SECRET`) + allowlist | Handles private bot commands (`/start`, `/model`, `/new`, `/history`, `/help`, `/app`), callbacks (`tgai:*`), and private AI chat (`handleSamAIChat`). Always returns HTTP `200`. |
| `/api/cron/books` | `GET, POST` | `GET`: None; `POST`: `BOOKS_CRON_SECRET` (`timingSafeEqual`) | `GET` ensures scheduler & returns status; `POST` runs `runScheduledDeliveryCycle(now)` (`503` if execution/job failures occur). |
| `/api/cron/briefs` | `GET, POST` | `GET`: None; `POST`: `BOOKS_CRON_SECRET \|\| BRIEFS_CRON_SECRET` *(skipped if both unset!)* | Ensures scheduler and runs `runScheduledDeliveryCycle(now)`, returning HTTP `200`. |

---

## 8. State Management, Events & Storage Keys

### 8.1 Web State Architecture
- **Root Shell State (`src/app/page.tsx`):** Owns `currentTab`, `currentDate`, `theme`, `isAuthenticated`, `isSidebarPinned`, `isAIChatOpen`, `isChatMaximized`, `pendingChatContext`, `selectedAvatar` (custom AI avatar), and `autoPlanPreview` state.
- **Timers & Sync Singletons:**
  - `syncEngine` (`src/lib/sync/syncEngine.ts`): class singleton bridged via `useSync()` (`src/lib/sync/useSync.ts`), keeping state across navigation.
  - `useTimer()` (`src/lib/timer/useTimer.ts`): syncs wall-clock Pomodoro state via `db.meta['activeTimer']` (note: called independently inside `<Header />` and `PhoneTabBar`—keeping `db.meta` as shared persistence).
- **Screen-Local Reactive Data:** Individual tabs poll/query Dexie directly (`TodoListScreen`, `PlanScreen`, `AnalyticsScreen`, etc.) and subscribe to `syncEngine.subscribeSyncStatus` / `subscribeRemoteChanges`.

### 8.2 Browser `localStorage` & `sessionStorage` Registry
| Key | Storage | Purpose |
|---|---|---|
| `np_session_token` | `localStorage` | Signed HMAC session token attached as `Authorization: Bearer` by `apiFetch` (and Mini App) |
| `np_session_last_activity` | `localStorage` | Epoch timestamp updated on interaction; enforces 1-hour idle lock across tabs |
| `np_active_tab_session` | `sessionStorage` | `'1'` marks active browser tab session (re-locks on fresh tab/browser launch) |
| `np_custom_api_url` | `localStorage` | Runtime backend origin override (ignored by `socketClient.ts`!) |
| `np_theme` | `localStorage` | `'dark'` \| `'light'` |
| `np_calendar_mode` | `localStorage` | `'ethiopian'` (06:00 rollover, default) \| `'gregorian'` |
| `np_sidebar_pinned` | `localStorage` | `'true'` \| `'false'` desktop sidebar pin state |
| `np_sams_ai_avatar` | `localStorage` | Custom avatar path or Data URL (defaults to `'/icons/icon-192.png'`) |
| `np_quiz_<id>` | `localStorage` | Persisted quiz selected answers, written responses, and submitted grading results |
| `np_freellm_selected_model` / `np_freellm_*` / `np_voice_wake_*` | `localStorage` | Legacy FreeLLM model (also read by `BookAnalyticsModal.tsx:442`), conversation cache, and unused wake-word preferences |

### 8.3 Custom `window` Events (`dispatchEvent`)
Screens communicate cross-component updates using dual-namespaced events (`samsspace:*` primary + `nightplanner:*` aliases):
- Navigation: `samsspace:navigate`, `nightplanner:navigate`, `np-navigate` (`{ tab, date, focusTaskId }`)
- Tasks & Plans: `samsspace:task-created`, `samsspace:task-updated`, `samsspace:tasks-deleted`, `samsspace:plan-generated`, `samsspace:section-created`, `samsspace:day-updated` (plus `nightplanner:*` mirrors)
- Timer: `samsspace:timer-action`, `nightplanner:timer-action` (`start`, `pause`, `resume`, `stop`, `skip_break`), `samsspace:start-timer`
- UI / PWA Toast: `samsspace-toast` (`ActionFeedbackHost.tsx`), `np-sw-update` (`UpdateBanner.tsx`)

---

## 9. Critical End-to-End Workflows

### 9.1 Task / Note / Plan Edit -> Offline-First Storage -> Multi-Device Sync
1. **User Action:** User edits a task or note (`TodoListScreen.tsx`, `PlanScreen.tsx`, `NoteScreen.tsx`).
2. **Client Storage:** Component writes directly to Dexie (`db.tasks.put` or `mergeDayUpdate(date, updater)` in `src/lib/db/index.ts`) with `synced: 0`, `updatedAt: Date.now()`.
3. **Engine Wake:** Calls `syncEngine.notifyLocalMutation()` (`src/lib/sync/syncEngine.ts`), incrementing pending counts (`useSync()` updates Header status badge).
4. **Cloud Delta Sync (when online):** After `3000ms` coalesce (or on reconnect/focus/interval), `syncEngine.triggerSync()` runs `POST /api/sync` (`src/app/api/sync/route.ts`) with `lastServerSeq` and `synced === 0` rows.
5. **Server Persistence:** Server runs `syncBatch` (`src/lib/server/neon.ts`) or `syncBatchLocal` (`src/lib/server/localDb.ts`), accepting rows where `incoming.updatedAt >= existing.updatedAt`, merging disjoint `days` fields (`mergeServerDayRecord`), bumping monotonic `server_seq`, and returning `acknowledgedIds` + `serverChanges` (`server_seq > clientSeq`).
6. **Client Ack & Broadcast:** `syncEngine` sets `synced: 1` if local row wasn't edited mid-flight, merges `serverChanges` via `resolveRecordConflict` / `mergeDayRecordsConflictSafe`, stores `lastServerSeq`, and emits Socket.IO `sync:push` -> peer devices receive `sync:remote_update` and pull deltas.

### 9.2 Diary Photo Capture -> Offline Queue -> Cloudinary Sync
1. **User Action:** User selects an image in `DiaryScreen.tsx` (max 8 photos/day).
2. **Compression & Queueing:** `compressImage()` (`src/lib/utils/image.ts`) resizes/compresses JPEG (`<= ~200 KB` `dataUrl`); writes `OfflineMediaItem` (`status: 'pending'`, unique `operationId`) into `db.offlineMedia`; appends `{ id, url: 'offline-media://<mediaId>', pending: true, operationId }` to `Day.sheetData.diary.photos` via `mergeDayUpdate`.
3. **Online Upload Phase:** Phase 1 of `syncEngine.triggerSync()` posts `offlineMedia` + `operationId` to `POST /api/files` (`src/app/api/files/route.ts`). Backend checks `operation_id` deduplication before streaming buffer to `cloudinary.ts`, storing metadata in `files` (`201 Created`).
4. **Placeholder Swap & Cleanup:** `syncEngine` transactionally swaps `offline-media://<id>` in `db.days` with `secureUrl` + `fileId` (`synced: 0`), pushes updated `Day` in Phase 3 (`POST /api/sync`), and deletes `db.offlineMedia` rows *only after* `Day` is confirmed `synced: 1`.

### 9.3 Book Upload -> Markdown Extraction -> Telegram `dayN.md` -> Quiz
1. **Upload:** User uploads PDF in `BookPlannerScreen.tsx` -> `POST /api/books` validates `%PDF-`/size/page range, writes `<BOOK_DATA_DIR>/books/<id>.pdf` + Neon `book_files` (`BYTEA`) + `books` metadata (`status: 'draft'`, `extractionStatus: 'pending'`), and immediately triggers extraction.
2. **Markdown Extraction:** `POST /api/books/[id]/extract` invokes `extract_order_pdf.py` via `markdownExtractor.ts` -> stores `book.md`, `book.json`, `manifest.json`, and `images/*` on disk & Neon (`book_markdown`, `book_assets`), syncs `book_pages` directly from `book.md`, and sets `extractionStatus: 'completed'`.
3. **Markdown Reader:** `BookMarkdownModal.tsx` and `BookAnalyticsModal.tsx` fetch `/api/books/[id]/markdown` and render headings, lists, code, tables, and authenticated `/api/books/[id]/assets/images/*` figures through `FormattedMessage.tsx`.
4. **Plan & Notes:** `POST /api/books/[id]/assignments` splits uncompleted pages into daily ranges (`readingPlan.ts`); `POST/PATCH .../notes` generates/approves `BookStudyNotes` and queues `book_publish_jobs`.
5. **Scheduled/Manual Delivery:** `runScheduledDeliveryCycle` (`scheduler/service.ts`) or `POST .../publish` verifies complete pages via `sourceCoverage.ts`, generates 7-part Post-Reading Analysis (`learningContent.ts`), builds `dayN.md` (verbatim pages + analysis, zero quiz answers), uploads via Telegram `sendDocument` as `[PascalCaseBookTitle][Day].md` (`telegram.ts`), and sends `<origin>/quiz?assignmentId=<id>` in a follow-up `sendMessage`. `telegram_deliveries` `UNIQUE(user_id, assignment_id)` prevents duplicates.
6. **Quiz:** User opens `/quiz?assignmentId=<id>` -> `GET /api/quiz` (answers stripped) -> answers MCQs/open-ended questions (`localStorage` backed) -> `POST /api/quiz` grades and unlocks `#separate-answer-key`.

### 9.4 Text Selection -> Sam's AI Composer -> Reply & Planner Mutations
1. **User Action & Detection (`SelectionAIButton.tsx`):** User highlights text or hovers >140ms over readable content (`computeSelectionButtonPosition` in `src/lib/chat/selectionUtils.ts`).
2. **UI Dispatch (`src/app/page.tsx`):** Clicking the floating circular button invokes `handleSendSelectionToAI`, setting `isAIChatOpen(true)` (expanding `.workspace-chat-slot` in Flexbox without closing navigation) and passing `pendingSelectedText` to `AIChatPanel.tsx`, which prepends `Context:\n<exact text>\n\n` into the composer without stripping existing drafts or auto-sending.
3. **API & Business Logic (`POST /api/ai/chat`):** Submitting runs `moonBookTools.ts` deterministic checks, builds live planner/book context + `AI_PROFESSIONAL_RESPONSE_INSTRUCTIONS`, and streams via `providers.ts` (`groq-1..3` / `gemini-1..3`, falling back to `copilot.ts` offline handler).
4. **Persistence & UI Update:** `AIChatPanel.tsx` renders sanitized Markdown (`FormattedMessage.tsx`), persists conversation history via `/api/ai/history` (`localDb.ts`) + Dexie (`aiConversations`, `aiMessages`), and executes parsed `ACTIONS:` in Dexie (`executeLocalAction`) + `syncEngine.notifyLocalMutation()`.

### 9.5 Background Delivery & Morning/Evening Brief Cycle
1. **Trigger:** `node-cron` (`* * * * *` via `src/instrumentation.ts`) OR external Render/GitHub Actions wake -> `POST /api/cron/books` (`BOOKS_CRON_SECRET` Bearer auth).
2. **Orchestration (`runScheduledDeliveryCycle` in `src/lib/server/scheduler/service.ts`):** Acquires `isCycleRunning` mutex -> recovers stale (>10m) processing jobs -> atomically claims due `book_publish_jobs` (`bookScheduler.ts`) -> runs 1 unit of `prepareAutomaticBookPublishing` -> claims due `scheduled_messages` -> runs `processDueBriefs` (`briefs.ts` + `telegramTaskAlerts.ts` with Ethiopian clock & daily book load context).
3. **Delivery & Idempotency:** Uploads `dayN.md` & sends quiz/brief HTML messages via Telegram Bot API (`telegram.ts`), persisting state in `telegram_deliveries` / `telegram_brief_deliveries` (`uncertain` network failures block unsafe duplicate retries).

### 9.6 Auth Gate, Idle Lock & Telegram Mini App Launch
1. **Web Unlock (`MasterLockScreen.tsx` -> `POST /api/login` -> `src/lib/server/auth.ts`):** Password verified against `APP_PASSWORD` (5-attempt / 15-min rate limit) -> returns 100-year HMAC token stored in `localStorage['np_session_token']` + `np_session` HttpOnly cookie; `page.tsx` enforces `sessionStorage['np_active_tab_session']` and a 1-hour idle timeout (`POST /api/logout`).
2. **Telegram Mini App (`/mini-app` -> `TelegramMiniAppClient.tsx` -> `POST /api/telegram/mini-app/auth`):** Validates Telegram WebApp `initData` HMAC-SHA256 (`<= 24h`, `telegramWebAppAuth.ts`) + `TELEGRAM_MINI_APP_ALLOWED_USER_IDS` allowlist -> mints 12-hour `'owner'` session token -> mounts `<AIChatPanel isOpen isPhone />`.

---

## 10. UI, Layout Architecture & Styling Conventions

- **In-Flow Push-and-Resize Flexbox Layout (`globals.css`, `page.tsx`, `PCSidebar.tsx`, `AIChatPanel.tsx`):**
  - `.app-workspace` (`width: min(calc(100% - 48px), 1440px)`, `overflow-x: clip`, `display: flex`) contains three siblings on desktop (`>= 768px`):
    1. `.workspace-sidebar-slot` (`position: sticky; top: 20px; flex: 0 0 64px` collapsed -> `224px` when hovered/pinned via `useExpandableSidebar`).
    2. `.app-content-window` (`flex: 1 1 0%; min-width: 0; container-type: inline-size`) — dynamically shrinks/expands cleanly as sidebars open/collapse, and collapses to `0px` when `.is-chat-maximized` is active.
    3. `.workspace-chat-slot` (`position: sticky; top: 20px; flex: 0 0 0px; opacity: 0; pointer-events: none` collapsed -> `.is-open` `clamp(360px, 36vw, 540px)` -> `.is-chat-maximized` `100%`). Inside `AIChatPanel`, `.chat-sidebar-slot` repeats the exact push-and-resize pattern (`48px` -> `224px`).
- **Mobile Breakpoint (`< 768px`, `useDeviceType.ts`):** Hides `.workspace-sidebar-slot` and `.workspace-chat-slot`; switches to stacked padding (`padding: 4px 12px 128px`), bottom `<PhoneTabBar />` (`.phone-nav-shell`, `z-index: 50`), slide-out mobile nav drawer (`z-index: 95`), and fullscreen mobile chat backdrop (`z-index: 90`).
- **Theme System (`globals.css`):** Flat charcoal dark mode (`--bg-void: #11120f`, `--surface: #191b17`, `--text-primary: #f2f1e9`, `--accent: #c8dda0`) and flat paper light mode (`--bg-void: #f2f1e9`, `--surface: #fffefa`, `--text-primary: #191c15`, `--accent: #465b31`). Monochrome color overrides suppress legacy bright Tailwind utilities (`globals.css:893-915`). `backdrop-filter: none` is enforced on `.v-card`.
- **Global Scroll UX:**
  - `SmoothScrollProvider.tsx` applies exponential damping (`dampingRate = 12`) to discrete mouse wheels while preserving native touchpad/touch scrolling and respecting `prefers-reduced-motion: reduce`.
  - `ScrollRevealController.tsx` sets `html[data-scroll-reveal-active="true"]`, observes targets (`#main-content`, `#screen-content`, `.quiz-page`, `.v-modal-backdrop`, `.v-modal-dialog`, `[data-reveal-root="true"]`) via `IntersectionObserver` + `MutationObserver` + capture scroll sweeps, applying staggered `@keyframes` fade-up/media-enter animations before cleaning transforms at `data-reveal-state="done"`.
- **Key Layering (`z-index`):** `.app-header` (`40`), floating draggable AI avatar (`45`), `.phone-nav-shell` / `UpdateBanner` (`50`), standard task/plan modals (`60`), `.v-modal-backdrop` / `LoginModal` (`80`), mobile chat (`90`), mobile nav drawer / `ScheduleConflictModal` (`95`), `.selection-ai-button` (`98`), `MasterLockScreen` / Splash / `AIPlanModal` (`100`), `.skip-link` (`200`), `ActionFeedbackHost` (`2000`).

---

## 11. Authentication & Security Model

- **Single-Owner Session Mechanism (`src/lib/server/auth.ts`):**
  - Password checked in `POST /api/login` (`APP_PASSWORD`). Produces `<base64url({ authenticated: true, userId: 'owner', issuedAt, expiresAt })>.<hex(HMAC-SHA256)>` signed with `SESSION_SECRET`.
  - `getSessionUser(req)` inspects: (1) `Authorization: Bearer`, (2) `x-session-token`, (3) `np_session` HttpOnly cookie.
  - **Lifetimes:** Login token `100 years` (`np_session` cookie `maxAge: 10 years`); Telegram Mini App `12 hours`; Telegram webhook internal token `1 hour`; client UI `sessionStorage` + `1 hour` idle timeout (`SESSION_IDLE_LIMIT_MS`); CLI lifetime script `expiresAt: 0`.
- **XSS / Content Sanitization:** `FormattedMessage.tsx` runs `marked.lexer`, strips `<script>`/`<style>`/raw HTML tags, and restricts link schemes to `http:`, `https:`, `mailto:`, `#`. Book PDF downloads set `X-Content-Type-Options: nosniff`. Context injected into AI prompts marks source text as untrusted data.
- **Telegram Verification:** Webhook requires `x-telegram-bot-api-secret-token` (`TELEGRAM_WEBHOOK_SECRET`); Mini App verifies `initData` HMAC-SHA256 via `crypto.timingSafeEqual` (`<= 24h`); both enforce numeric user ID allowlists (`TELEGRAM_MINI_APP_ALLOWED_USER_IDS`).

---

## 12. Configuration & Environment Variables

*(Variable names and purposes verified in source; values are intentionally never documented here.)*

| Variable(s) | Used By | Purpose |
|---|---|---|
| `PORT`, `NODE_ENV`, `NEXT_RUNTIME` | `server.js`, `scripts/start-next.mjs`, `instrumentation.ts`, auth cookies | Server port (default `3000`), prod flags, Node instrumentation guard |
| `CLIENT_URL`, `NEXT_PUBLIC_API_URL`, `APP_URL`, `NEXT_PUBLIC_APP_URL`, `MOON_APP_URL`, `RENDER_EXTERNAL_URL`, `RENDER_EXTERNAL_HOSTNAME`, `VERCEL_URL` | `server.js`, `src/proxy.ts`, `apiClient.ts`, `socketClient.ts`, `telegram.ts`, `trigger-scheduled-delivery.mjs` | CORS origins, cross-domain `SameSite=None` cookies, frontend REST/Socket base URL, Telegram links & cron target URL (`MOON_APP_URL`) |
| `DATABASE_URL` | `src/lib/server/neon.ts`, `server.js` | Neon Postgres connection string (`sslmode=require`); falls back to `.data/server_db.json` when unset |
| `BOOK_DATA_DIR`, `PYTHON_BIN`, `PDF_OCR_MODE`, `PDF_OCR_LANGS`, `TESSERACT_CMD`, `PDF_EXTRACT_WORKERS` | `books.ts`, `markdownExtractor.ts`, `bookAssignments.ts`, `bookScheduler.ts`, `bookQuiz.ts`, `briefs.ts`, `scheduledMessages.ts`, `telegram.ts` | Persistent disk root (default `<cwd>/.data`; Render `/var/data`), Python binary override (with `pymupdf`), and optional `extract_order_pdf.py` OCR/worker flags |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | `src/lib/server/cloudinary.ts` | Media upload/delete credentials for `/api/files` (`503` if unset) |
| `APP_PASSWORD`, `SESSION_SECRET` | `api/login/route.ts`, `lib/server/auth.ts`, `generate-lifetime-token.mjs` | Master owner password and HMAC-SHA256 signing key |
| `GEMINI_API_KEY`, `GEMINI_API_KEY_1..8`, `GEMINI_MODEL`, `GROQ_API_KEY`, `GROQ_API_KEY_1..8`, `GROQ_MODEL` | `ai/providers.ts` (`_1.._3`), `freellm/gateway.ts` (`_1.._8`), `freellm/multimodal.ts` (`_1.._3`) | AI chat/planning/OCR-review keys and default model overrides (`gemini-3.5-flash`, `openai/gpt-oss-20b`) |
| `FREELLM_API_BASE_URL` / `FREE_LLM_API_URL` (+ aliases), `FREELLM_API_KEY` / `FREE_LLM_API_KEY_1..16`, `FREE_LLM_MODEL` | `src/lib/server/freellm/gateway.ts` | Legacy FreeLLM Render gateway base URL, key rotation pool, and default model (`auto`) |
| `TTS_PROVIDER`, `ELEVENLABS_API_KEY` / `_KEYS` / `_1..N`, `ELEVENLABS_VOICE_ID` / `_IDS` / `_1..N`, `ELEVENLABS_MODEL_ID`, `OPENAI_API_KEY`, `OPENAI_TTS_MODEL`, `PIPER_TTS_URL`, `PIPER_VOICE` | `src/lib/server/voice/*` | Speech synthesis provider priority, key pools, voice selection, and endpoints |
| `YOUTUBE_API_KEY`, `PODCAST_INDEX_API_KEY`, `PODCAST_INDEX_API_SECRET`, `ZENQUOTES_API_KEY`, `WIKIPEDIA_USER_AGENT` | `src/lib/server/sources/*`, `api/books/external-sources` | External book enrichment API credentials and Wikimedia compliant User-Agent |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_MINI_APP_URL`, `TELEGRAM_MINI_APP_ALLOWED_USER_IDS`, `BOOKS_CRON_SECRET`, `BRIEFS_CRON_SECRET` | `telegram.ts`, `telegramWebAppAuth.ts`, `instrumentation.ts`, `api/telegram/webhook`, `api/cron/{books,briefs}`, `server.js`, `trigger-scheduled-delivery.mjs` | Telegram Bot credentials, webhook secret, HTTPS Mini App override, numeric user ID allowlist, and cron Bearer secrets |
| `VITEST`, `RUN_PDF_OCR_INTEGRATION` | Test guards across `freellm/gateway.ts`, `bookQuiz.ts`, `learningContent.ts`, `readingPlan.ts`, `enrichment.ts`, `telegram.ts`, `pdfExtraction.test.ts` | Suppresses external API/disk/DB side effects during automated Vitest runs |

---

## 13. Known Issues & Technical Debt

### A. Security & Auth Weaknesses (Verified)
1. **Unauthenticated / Weakly Protected Endpoints:**
   - `POST /api/ai/voice-assistant` calls `getSessionUser` but defaults `userId = session?.userId || 'owner'` instead of rejecting unauthenticated callers (`401`), exposing owner tasks, books, and Telegram triggers.
   - `POST /api/ai/freellm/{transcribe,generate-image,generate-video}` have **zero auth checks**, exposing Groq Whisper and upstream proxy quotas publicly.
   - `POST /api/voice/synthesize` and `POST /api/ai/freellm/speech` execute `const _session = await getSessionUser(...)` **without blocking unauthenticated callers** (exposing ElevenLabs/OpenAI TTS quotas).
   - `GET /api/ai/freellm/status` and `GET /api/voice/config` are unauthenticated (`POST /api/ai/freellm/status` is protected).
   - `POST /api/cron/briefs` runs `initScheduler()` before checking auth, skips authentication entirely when both `BOOKS_CRON_SECRET` and `BRIEFS_CRON_SECRET` are unset, uses `!==` instead of `timingSafeEqual`, and always returns HTTP `200` even on failures (unlike `POST /api/cron/books` which enforces `BOOKS_CRON_SECRET`, `timingSafeEqual`, and `503`).
2. **Hardcoded Fallback Credentials in Source Code (Do not rely on defaults in prod):**
   - `src/lib/server/auth.ts` and `scripts/generate-lifetime-token.mjs` hardcode fallback dev signing secrets (`SESSION_SECRET` fallback makes env checks non-fatal).
   - `src/app/api/login/route.ts` hardcodes a fallback password when `APP_PASSWORD` is unset (making its `!expectedPassword` guard unreachable dead code).
   - `src/lib/server/freellm/gateway.ts` exports a hardcoded fallback `DEFAULT_FREELLM_API_KEY`.
   - `src/lib/server/telegram.ts` defines fallback `DEFAULT_TELEGRAM_BOT_TOKEN` & `DEFAULT_TELEGRAM_CHAT_ID` outside Vitest whenever env/DB settings are empty.
3. **Non-Constant-Time Checks & Ephemeral Rate Limit:** `auth.ts` signature compare and `login/route.ts` password check use `===`/`!==` rather than `crypto.timingSafeEqual`. Rate limiting lives solely in volatile process memory (`memoryAttempts`, trusting `x-forwarded-for`), while `schema.sql`'s `auth_rate_limit` table is uncreated and unqueried.
4. **Bearer Token in `localStorage`:** `np_session_token` is stored in XSS-readable `localStorage` alongside the HttpOnly `np_session` cookie.

### B. Data, Sync & Concurrency Bugs
5. **Socket.IO Sync Echo Loop:** `syncEngine.triggerSync()` calls `notifySyncUpdate()` (`socket.emit('sync:push')`) unconditionally at the end of every sync—even when triggered by receiving `sync:remote_update`. Two open tabs/devices can ping-pong sync cycles continuously. Also `socketClient.ts` ignores `localStorage['np_custom_api_url']`, and `server.js` Socket.IO CORS ignores `isOriginAllowed() === false` and allows anyway.
6. **`tasks.ts` Misses `server_seq` Bump:** `updateTaskInDb`, `deleteTaskInDb`, and `deleteAllTasksInDb` in `src/lib/server/tasks.ts` mutate Neon `tasks` without updating `server_seq = nextval('server_seq')`. Clients syncing incrementally via `POST /api/sync` (`server_seq > lastServerSeq`) miss task edits/deletes performed through `/api/tasks`, Telegram bot tools, or AI chat server actions! Also `getTasksFromDb` omits rich-style columns (`isBold`, `isUnderline`, `isStrikethrough`, `targetMinutes`, `expectedCompletionTime`).
7. **Dead Neon `ai_conversations`/`ai_messages` Tables & `localDb.ts` Volatility:** `neon.ts` creates `ai_conversations` and `ai_messages`, yet `/api/ai/history` reads/writes **only** `.data/server_db.json` via `localDb.ts` (ephemeral on Render free tier unless persistent disk is used—plus `localDb.ts`, `ai/providers.ts`, and `freellm/gateway.ts` hardcode `process.cwd()/.data`, ignoring `BOOK_DATA_DIR`). Similarly, `telegramTaskAlerts.ts` reads `days` only from `getLocalDb()`, missing Neon-synced `day` records!
8. **Schema Divergence & Cold-Start DDL Race:** `schema.sql` omits `files`, 13 `tasks` columns, `book_files`, `book_previews`, `book_tombstones`, and `book_pages.visual_preview` added in code; `neon.ts` `ensureSchema()` omits `auth_rate_limit` and `schema.sql` indexes and guards cold-start DDL with a plain boolean rather than an in-flight Promise. `syncBatch()` runs non-transactional per-row SQL queries. `localDb.ts` `saveDb()` writes `server_db.json` without temp-file atomic rename.
9. **Sync Edge Cases:** `seedDefaultSectionsIfEmpty()` creates `default-sec-1..6` on first mount with `synced: 0` and fresh `updatedAt: Date.now()` *before* initial pull completes, risking overwriting older default section customizations on Neon. `sampleData.ts` export/import only exports 4 tables (`sections`, `tasks`, `timeLogs`, `days`) and omits `weeklyPlans` & `monthlyPlans`. `syncEngine.init()` intervals are never torn down; `calculateBackoffDelay()` comment promises jitter but returns exact exponential backoff.

### C. UI, Feature, AI & Book Bugs
10. **Attachment Drop & Split AI Pools:** `AIChatPanel.tsx` (`handleSendMessage`) builds `fullPromptText` with `attachedFiles` but then sends plain `content` without attachments to `POST /api/ai/chat`. `providers.ts` rotates only `_1.._3` (ignoring `_4.._8`) and `streamAIRequestWithFallback` never records `429` cooldowns, while `gateway.ts` checks `_1.._8` / `FREE_LLM_API_KEY_1..16`.
11. **`weekly-report` JSON-Mode Mismatch & Plan Validator Quirk:** `/api/ai/weekly-report` calls `executeAIRequestWithFallback(prompt)` without `{ jsonMode: false }`, forcing JSON mode despite requesting Markdown text. `validator.ts` caches `startMin`/`endMin` before repairing negative duration/overlap shifts, leaving stale computed `duration`, and warns on `existingTasks` overlaps without rescheduling.
12. **Day Planner Non-Functional Task Modal Callback:** `DayPlannerScreen.tsx:44` passes a no-op `onOpenTaskModal={() => ...}` to `PlanScreen`, leaving task modal triggers inside `PlanScreen` inert.
13. **Timezone & Date Discrepancies:** `POST /api/books` defaults `timezone` to `'Africa/Nairobi'` while UI/schedulers default to `'Africa/Addis_Ababa'`. `ManualTimeModal.tsx` and `useTimer.ts:81` compute today via Gregorian UTC/local strings instead of `getTodayDate()` (ignoring the 06:00 Ethiopian rollover).
14. **Book/Telegram UI & Storage Mismatches:**
    - `BriefSchedulingModal.tsx` still displays "Interactive Book Quiz Mode" controls calling `/api/telegram/quiz` (`410 Gone`).
    - `BookPlannerScreen.tsx` banner states Telegram posts include a page image, whereas active publishers pass `image: undefined`.
    - `saveBookPages` in `books.ts` resets `reviewed_by_user = FALSE` on `ON CONFLICT` re-extraction of already reviewed pages.
    - `voiceAssistantService.ts` does not handle `tasks.generate_plan`, `books.reschedule`, or `briefs.reschedule` from `voiceIntentParser.ts`, hardcodes `8 * 60` for `tasks.budget`, and targets only `books[0]` for book voice actions.

### D. Unused / Duplicate Code, Config & Documentation Drift
15. **Dead / Unmounted Components & Routes:** `TodayScreen.tsx`, `TodoScreen.tsx`, `ProgressScreen.tsx`, `FreeLLMAssistant.tsx` (5,090 lines, duplicates `FreeLLM/types.ts` & `utils.ts` inline), `TelegramQuickSend.tsx`, `/api/ai/freellm/{speech,generate-image,generate-video}`, and `bookQuiz.ts` Telegram poll handlers / `processTelegramUpdates` stub. `freellm/catalog.ts` exists in both `src/lib/freellm/` and `src/lib/server/freellm/` (re-export), with duplicate `gemini-3.5-flash` entries. `cleanMarkdownForSpeech` is duplicated 3x.
16. **Env & Origin Drift:** `render.yaml`, `books-cron.yml`, `trigger-scheduled-delivery.mjs`, and `telegram.ts` read **`MOON_APP_URL`**, whereas `.env.example` and `DEPLOY.md` document unused **`NIGHTPLANNER_URL`**. Under split Vercel (`CLIENT_URL`) + Render deployment without `MOON_APP_URL`/`APP_URL`/`TELEGRAM_MINI_APP_URL`, `getAppOrigin()` can register Telegram webhooks against Vercel instead of Render.
17. **Duplicate Health Routes & Font/SW Asset Drift:** `src/app/health/route.ts` and `src/app/api/health/route.ts` are duplicates (with `server.js` shadowing `/health`). `public/sw.js` attempts to precache missing `/fonts/BloodyHell.woff2`, while `globals.css` references `SpaceGrotesk` font faces and `SettingsScreen.tsx` labels themes `"Obsidian Dark Glass"` / `"High-Contrast White Glass"` even though `backdrop-filter: none` is active. `scripts/build-icons.js` requires missing `sharp`.
18. **Doc Drift in Older `.md` Files:** `ARCHITECTURE.md` falsely lists non-existent Dexie `notes`/`diaryEntries` stores, claims 15s sync debounce (actually 120s), says diary is encrypted, and omits routes/stores; `MOBILE_MIGRATION_PLAN.md` says 10 tabs and `PlanScreen` unwired (actually 11 tabs); `README.md` describes legacy `ProgressScreen` analytics and mislinks `.github/workflows/book-delivery-cron.yml` (actual: `books-cron.yml`).
19. **Leaked Test Artifacts & Broken/Unlinted Checks:**
    - `scheduler.test.ts`, `bookAnalytics.test.ts`, and `quizApi.test.ts` write test PDFs/JSON/tombstones into workspace `.data/books/` and `.data/books.json` without isolating `BOOK_DATA_DIR` to `os.tmpdir()` (22 leaked 4-byte test PDFs + 25 test records observed).
    - `src/app/api/telegram/webhook/route.test.ts:59` still asserts legacy `'Chat with Moon here'` while `webhook/route.ts:31` sends `'Chat with Sam’s AI here'`. `offlineSyncAudit.test.ts:176` mocks `'lastSyncedAt'` instead of `'lastSyncedTime'`.
    - `.github/workflows/ci.yml` omits `npm run lint`; ~195 pre-existing ESLint issues exist across Book modules (`BookPlannerScreen.tsx`, `BookReviewModal.tsx`, `BookAnalyticsModal.tsx`, `pdfExtraction.ts`, `bookQuiz.ts`, etc.).
    - Flutter `mobile_app/` verification (`TESTING_REPORT.md`, 2026-11-12) was blocked from `flutter analyze` / `flutter test` / APK builds by `pub.dev` network errors (`image_picker`) and missing Android SDK.
    - Note on `cacheComponents: true`: `/api/cron/books` & `/api/cron/briefs` call `initScheduler()` in `GET` handlers (which reads `Date.now()`), warranting care during `next build` route evaluation.

---

## Version & Verification Status

- **Last Documentation Update:** `2026-11-25`
- **Documented System Areas:** Full Next.js `16.4.0` App Router web application (`src/app`, `src/components`, `src/lib`, `src/types`), custom `server.js` + Socket.IO, `src/proxy.ts`, `src/instrumentation.ts`, all 51 `/api/**` route handlers plus `src/app/health/route.ts`, Neon Postgres + local JSON `.data/` persistence + Dexie `NightPlannerDB` v1–v4 + Flutter SQLite schema, AI/Voice/FreeLLM providers, Books PDF/OCR/Quiz/External Sources, Telegram Bot/Mini App/Cron schedulers, PWA assets, Render/GitHub Actions CI configs, and `mobile_app/` Flutter architecture.
- **Areas Not Fully Verified at Runtime in This Documentation Session:**
  - `.env` secret values were intentionally never read (security policy).
  - Live runtime behavior against Neon Postgres, Cloudinary, Telegram Bot API, Groq/Gemini/ElevenLabs, Render hosting, and Flutter `mobile_app/` runtime/Android builds was not executed in this documentation pass (sourced from inspected code and `TESTING_REPORT.md`).
  - Line-by-line internals of secondary UI screen components (`AnalyticsScreen.tsx`, `CategoryScreen.tsx`, `NoteScreen.tsx`, `MonthlyPlanScreen.tsx`, `SettingsScreen.tsx`) and full Vitest execution of `webhook/route.test.ts` were summarized from static inspection rather than full runtime execution in this pass.
- **Important Changes Made to Documentation:**
  - Created `SYSTEM_DOCUMENTATION.md` as the consolidated, authoritative codebase reference, superseding fragmented and partially stale documentation in `ARCHITECTURE.md`, `MOBILE_MIGRATION_PLAN.md`, and `README.md` without modifying any application source files.
