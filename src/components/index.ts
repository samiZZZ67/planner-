/**
 * Sam'Space Component Barrel
 * ──────────────────────────
 * Public exports for the component library.
 * Import from here for clean paths: import { Header } from '@/components'
 *
 * NOTE: Heavy screen components (TodoList, Books, Analytics, FreeLLM, etc.)
 * are intentionally NOT exported here — they are loaded lazily via React.lazy
 * in page.tsx to keep the initial bundle small.
 */

// ── Navigation ──────────────────────────────────────────────────
export { Header }                   from './Header';
export { PCSidebar }                from './Navigation/PCSidebar';
export { PhoneTabBar }              from './Navigation/PhoneTabBar';
export { UpdateBanner }             from './Navigation/UpdateBanner';
export type { TabType }             from './Navigation/PhoneTabBar';

// ── Auth ────────────────────────────────────────────────────────
export { MasterLockScreen }         from './Auth/MasterLockScreen';

// ── Shared Primitives ───────────────────────────────────────────
export { ErrorBoundary }            from './Shared/ErrorBoundary';
export { ScreenSkeleton, InlineSkeleton } from './Shared/ScreenSkeleton';
export { ActionFeedbackHost }       from './Shared/ActionFeedbackHost';

// ── Modals ──────────────────────────────────────────────────────
export { LoginModal }               from './Modals/LoginModal';
