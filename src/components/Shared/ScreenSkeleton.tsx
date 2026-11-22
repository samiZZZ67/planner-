'use client';

/**
 * Reusable loading skeleton — shown while a screen is hydrating or fetching data.
 * Uses the CSS animation from globals.css.
 */

import React from 'react';

interface SkeletonProps {
  /** Width (CSS value or number of px). Defaults to '100%'. */
  w?: string | number;
  /** Height in px. Defaults to 16. */
  h?: number;
  /** Border-radius. Defaults to 8. */
  r?: number;
  /** Additional inline styles. */
  style?: React.CSSProperties;
}

function Bone({ w = '100%', h = 16, r = 8, style }: SkeletonProps) {
  return (
    <div
      style={{
        width: typeof w === 'number' ? w : w,
        height: h,
        borderRadius: r,
        background: 'linear-gradient(90deg, var(--surface-elevated) 0%, var(--surface-hover) 50%, var(--surface-elevated) 100%)',
        backgroundSize: '200% 100%',
        animation: 'skeletonShimmer 1.6s infinite ease-in-out',
        flexShrink: 0,
        ...style,
      }}
      aria-hidden
    />
  );
}

interface ScreenSkeletonProps {
  rows?: number;
  showHeader?: boolean;
}

export function ScreenSkeleton({ rows = 4, showHeader = true }: ScreenSkeletonProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} aria-label="Loading…" role="status">
      <style>{`
        @keyframes skeletonShimmer {
          0%   { background-position: 200% 0; }
          100% { background-position: -200% 0; }
        }
      `}</style>

      {showHeader && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 8 }}>
          <Bone w={28} h={28} r={50} />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Bone w="45%" h={14} />
            <Bone w="30%" h={10} />
          </div>
        </div>
      )}

      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          style={{
            padding: '14px 16px',
            borderRadius: 16,
            border: '1px solid var(--surface-border)',
            background: 'var(--v-glass-bg-subtle)',
            display: 'flex', flexDirection: 'column', gap: 10,
          }}
        >
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Bone w={18} h={18} r={4} />
            <Bone w={`${55 + ((i * 17) % 35)}%`} h={13} />
            <Bone w={36} h={13} style={{ marginLeft: 'auto' }} />
          </div>
          {i % 2 === 0 && <Bone w={`${40 + ((i * 11) % 25)}%`} h={10} />}
        </div>
      ))}
    </div>
  );
}

/** Compact single-line skeleton bar for inline use */
export function InlineSkeleton({ w = '100%', h = 12 }: { w?: string | number; h?: number }) {
  return <Bone w={w} h={h} />;
}
