'use client';

import React, { useState } from 'react';
import { copyTasksToDate } from '@/lib/plan/autoPlan';
import { Sparkles, X, ArrowRight, Star, CheckSquare } from 'lucide-react';
import type { Task, Section } from '@/types';

interface AutoPlanReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetDate: string;
  previousDate: string;
  candidateTasks: Task[];
  sections: Section[];
  onTasksImported: () => void;
}

export function AutoPlanReviewModal({
  isOpen,
  onClose,
  targetDate,
  previousDate,
  candidateTasks,
  sections,
  onTasksImported,
}: AutoPlanReviewModalProps) {
  const [isImporting, setIsImporting] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(() => {
    return new Set(candidateTasks.map(t => t.id));
  });

  if (!isOpen) return null;

  const toggleTask = (id: string) => {
    setSelectedTaskIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (isImporting) return;
    const tasksToCopy = candidateTasks.filter(t => selectedTaskIds.has(t.id));
    if (tasksToCopy.length > 0) {
      setIsImporting(true);
      try {
        await copyTasksToDate(tasksToCopy, targetDate);
        onTasksImported();
      } finally {
        setIsImporting(false);
      }
    }
    onClose();
  };

  const getSection = (sectionId: string) => sections.find(s => s.id === sectionId);

  return (
    <div
      className="v-modal-backdrop"
      style={{
        zIndex: 60,
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="autoplan-title"
    >
      <div
        className="v-modal-dialog"
        style={{
          width: '100%',
          maxWidth: 520,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          padding: 24,
          position: 'relative',
        }}
      >
        <button
          onClick={onClose}
          className="g-icon-btn"
          style={{ position: 'absolute', top: 16, right: 16, width: 30, height: 30 }}
          aria-label="Close dialog"
        >
          <X size={14} />
        </button>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 12,
              background: 'var(--sage-surface)',
              border: '1px solid var(--sage-border-strong)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Sparkles size={18} style={{ color: 'var(--sage-text)' }} />
          </div>
          <div>
            <h2 id="autoplan-title" className="font-bloody" style={{ fontSize: 20, margin: 0, color: 'var(--text-primary)' }}>
              Auto-Plan from Yesterday
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              <span>{previousDate}</span>
              <ArrowRight size={11} style={{ color: 'var(--accent)' }} />
              <span style={{ color: 'var(--accent)', fontWeight: 600 }}>{targetDate}</span>
            </div>
          </div>
        </div>

        <p style={{ margin: '0 0 14px', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          Select tasks from yesterday to roll over into your plan for <b>{targetDate}</b>. You can adjust times, edit strategies, and refine each task.
        </p>

        {/* Task List */}
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, margin: '8px 0', paddingRight: 4 }}>
          {candidateTasks.length === 0 ? (
            <p style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', padding: '24px 0' }}>
              No tasks found from yesterday ({previousDate}).
            </p>
          ) : (
            candidateTasks.map(task => {
              const sec = getSection(task.sectionId);
              const isChecked = selectedTaskIds.has(task.id);
              return (
                <div
                  key={task.id}
                  onClick={() => toggleTask(task.id)}
                  className="g-task-row"
                  style={{
                    padding: '10px 14px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    cursor: 'pointer',
                    background: isChecked ? 'var(--sage-bg)' : 'var(--surface)',
                    borderColor: isChecked ? 'var(--sage-accent)' : 'var(--surface-border)',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => {}}
                    style={{ marginTop: 2, cursor: 'pointer', accentColor: 'var(--accent)' }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>
                      <span>{task.icon || sec?.icon || '📌'}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{task.title}</span>
                      {task.mustDo && <Star size={11} style={{ fill: 'var(--accent)', color: 'var(--accent)', flexShrink: 0 }} />}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3, fontSize: 11, color: 'var(--text-muted)' }}>
                      <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{sec?.name || 'Section'}</span>
                      <span>{task.estimatedMinutes}m est</span>
                      <span>{task.priority} Priority</span>
                      {task.isCompleted ? (
                        <span style={{ color: 'var(--text-primary)' }}>(Completed)</span>
                      ) : (
                        <span style={{ color: 'var(--text-secondary)' }}>(Unfinished)</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer actions */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 14, borderTop: '1px solid var(--surface-border)', marginTop: 8 }}>
          <button
            type="button"
            onClick={() => {
              if (selectedTaskIds.size === candidateTasks.length) {
                setSelectedTaskIds(new Set());
              } else {
                setSelectedTaskIds(new Set(candidateTasks.map(t => t.id)));
              }
            }}
            style={{ background: 'none', border: 'none', fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer', padding: 0 }}
          >
            {selectedTaskIds.size === candidateTasks.length ? 'Deselect All' : 'Select All'}
          </button>

          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={onClose} className="g-btn" style={{ padding: '7px 14px', fontSize: 12 }}>
              Cancel
            </button>
            <button
              onClick={handleConfirm}
              disabled={selectedTaskIds.size === 0 || isImporting}
              className="g-btn g-btn-primary"
              style={{
                padding: '7px 16px',
                fontSize: 12,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                opacity: (selectedTaskIds.size === 0 || isImporting) ? 0.45 : 1,
                cursor: isImporting ? 'wait' : selectedTaskIds.size === 0 ? 'not-allowed' : 'pointer',
              }}
            >
              <CheckSquare size={13} />
              <span>{isImporting ? 'Importing…' : `Import ${selectedTaskIds.size} Tasks`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
