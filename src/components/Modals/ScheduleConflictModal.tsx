'use client';

import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Sparkles, X, ArrowRight, ShieldCheck } from 'lucide-react';
import type { Task } from '@/types';
import {
  detectScheduleConflicts,
  autoResolveScheduleConflicts,
  ScheduleConflictAnalysis,
  AutoResolveResult,
} from '@/lib/plan/scheduleConflict';
import { db } from '@/lib/db';
import { syncEngine } from '@/lib/sync/syncEngine';

interface ScheduleConflictModalProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: Task[];
  freeHours?: number;
  onApplied?: (updatedTasks: Task[]) => void;
}

export function ScheduleConflictModal({
  isOpen,
  onClose,
  tasks,
  freeHours = 8,
  onApplied,
}: ScheduleConflictModalProps) {
  const [isApplying, setIsApplying] = useState(false);
  const [appliedSuccess, setAppliedSuccess] = useState(false);

  if (!isOpen) return null;

  const analysis: ScheduleConflictAnalysis = detectScheduleConflicts(tasks, freeHours);
  const resolveResult: AutoResolveResult = autoResolveScheduleConflicts(tasks, freeHours);

  const handleApplyResolution = async () => {
    setIsApplying(true);
    try {
      for (const t of resolveResult.updatedTasks) {
        await db.tasks.put({ ...t, synced: 0 });
      }
      syncEngine.notifyLocalMutation();
      setAppliedSuccess(true);
      if (onApplied) onApplied(resolveResult.updatedTasks);
      setTimeout(() => {
        setIsApplying(false);
        setAppliedSuccess(false);
        onClose();
      }, 1200);
    } catch (err) {
      console.error('Failed to apply schedule resolution:', err);
      setIsApplying(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="conflict-modal-title"
      className="v-modal-backdrop"
      style={{
        zIndex: 95,
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="v-modal-dialog"
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 580,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 20,
          background: 'var(--surface)',
          border: '1.5px solid var(--surface-border-bright)',
          boxShadow: 'var(--shadow-spatial)',
          color: 'var(--text-primary)',
          overflow: 'hidden',
        }}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--surface-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--surface-elevated)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'var(--accent-glow)',
                border: '1px solid var(--surface-border-bright)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-primary)',
              }}
            >
              <AlertTriangle size={18} />
            </div>
            <div>
              <h2
                id="conflict-modal-title"
                style={{ fontSize: 16, fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}
              >
                Schedule Conflict & Overlap Resolver
              </h2>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                {analysis.timeCollisions.length} time collision(s) · Focus budget: {freeHours}h
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="v-circle-btn"
            style={{ width: 30, height: 30 }}
            aria-label="Close dialog"
          >
            <X size={15} />
          </button>
        </div>

        {/* Content Body */}
        <div
          style={{
            padding: '16px 20px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {/* Status Banners */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {analysis.timeCollisions.length > 0 && (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'var(--accent-glow)',
                  border: '1px solid var(--surface-border-bright)',
                  fontSize: 12,
                  color: 'var(--text-primary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle size={14} style={{ color: 'var(--text-primary)' }} />
                  <span>Time Collisions Detected:</span>
                </div>
                {analysis.timeCollisions.map((c, i) => (
                  <div key={i} style={{ paddingLeft: 20, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    • <strong>{c.taskTitleA}</strong> overlaps with <strong>{c.taskTitleB}</strong> by {c.overlapMinutes} mins ({c.timeWindow})
                  </div>
                ))}
              </div>
            )}

            {analysis.isOverBudget && (
              <div
                style={{
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'var(--surface-elevated)',
                  border: '1px solid var(--surface-border-bright)',
                  fontSize: 12,
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <Clock size={15} style={{ color: 'var(--text-primary)', flexShrink: 0 }} />
                <span>
                  Planned tasks (<strong>{Math.round((analysis.totalPlannedMinutes / 60) * 10) / 10}h</strong>) exceed your daily budget (<strong>{freeHours}h</strong>) by {Math.round(analysis.budgetOverflowMinutes / 6) / 10}h.
                </span>
              </div>
            )}
          </div>

          {/* Proposed Auto-Resolution Preview */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
              <Sparkles size={14} />
              <span>Intelligent Sequential Schedule:</span>
            </div>

            <div
              style={{
                borderRadius: 12,
                border: '1px solid var(--surface-border)',
                background: 'var(--surface-elevated)',
                padding: '8px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                maxHeight: 220,
                overflowY: 'auto',
              }}
            >
              {resolveResult.changes.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', padding: '12px 0' }}>
                  No schedule shifts needed. All tasks are sequentially aligned.
                </div>
              ) : (
                resolveResult.changes.map(ch => (
                  <div
                    key={ch.taskId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '6px 8px',
                      borderRadius: 8,
                      background: 'var(--surface)',
                      border: '1px solid var(--surface-border)',
                      fontSize: 11.5,
                      gap: 8,
                    }}
                  >
                    <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600, color: 'var(--text-primary)' }}>
                      {ch.title}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, fontFamily: 'monospace', fontSize: 11 }}>
                      <span style={{ color: 'var(--text-muted)', textDecoration: ch.oldStartTime ? 'line-through' : 'none' }}>
                        {ch.oldStartTime ? `${ch.oldStartTime}–${ch.oldEndTime}` : 'Unscheduled'}
                      </span>
                      <ArrowRight size={11} style={{ color: 'var(--text-primary)' }} />
                      <span style={{ color: 'var(--accent)', fontWeight: 700 }}>
                        {ch.newStartTime}–{ch.newEndTime} ({ch.durationMinutes}m)
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div
          style={{
            padding: '14px 20px',
            borderTop: '1px solid var(--surface-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 10,
            background: 'var(--surface-elevated)',
          }}
        >
          <button
            type="button"
            onClick={onClose}
            className="v-pill-btn"
            style={{ padding: '6px 14px', fontSize: 12 }}
          >
            Cancel
          </button>

          <button
            type="button"
            disabled={isApplying || appliedSuccess}
            onClick={handleApplyResolution}
            className="v-pill-btn v-pill-btn-primary"
            style={{
              padding: '6px 18px',
              fontSize: 12,
              fontWeight: 700,
              gap: 6,
            }}
          >
            {appliedSuccess ? (
              <>
                <CheckCircle2 size={14} />
                <span>Schedule Conflicts Cleared!</span>
              </>
            ) : isApplying ? (
              <span>Applying Schedule Updates...</span>
            ) : (
              <>
                <Sparkles size={14} />
                <span>Apply & Auto-Resolve All Conflicts</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
