'use client';

import React from 'react';
import { X } from 'lucide-react';

interface ImagePreviewModalProps {
  imageUrl: string | null;
  title: string;
  onClose: () => void;
}

export function ImagePreviewModal({ imageUrl, title, onClose }: ImagePreviewModalProps) {
  if (!imageUrl) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 70,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'rgba(24, 32, 25, 0.42)',
      }}
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${title}`}
    >
      <div
        className="g-card sage-media-frame"
        style={{
          maxWidth: '90vw',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          position: 'relative',
          padding: 8,
          background: 'var(--sage-bg)',
        }}
        onClick={e => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          className="g-icon-btn"
          style={{ position: 'absolute', top: 14, right: 14, zIndex: 10, width: 34, height: 34 }}
          aria-label="Close image preview"
        >
          <X size={15} />
        </button>

        <img
          src={imageUrl}
          alt={title}
          style={{ maxHeight: '78vh', width: 'auto', objectFit: 'contain', margin: '0 auto', borderRadius: 10 }}
        />

        <div style={{ padding: '10px 16px', marginTop: 8, borderRadius: 10, background: 'var(--sage-surface)', border: '1px solid var(--sage-border)', textAlign: 'center' }}>
          <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--sage-text)' }}>{title}</p>
        </div>
      </div>
    </div>
  );
}
