'use client';

/**
 * DayPlannerScreen — self-contained adapter for PlanScreen.
 * Loads sections from DB internally so it can be used as a standalone tab.
 */

import React, { useState, useEffect, useCallback } from 'react';
import { db } from '@/lib/db';
import type { Section, Task } from '@/types';
import { PlanScreen } from './PlanScreen';
import { AutoPlanReviewModal } from '@/components/Modals/AutoPlanReviewModal';
import { TaskFormModal } from '@/components/Modals/TaskFormModal';

interface Props {
  currentDate: string;
  onChangeDate: (date: string) => void;
  isPhone: boolean;
}

export function DayPlannerScreen({ currentDate, onChangeDate, isPhone }: Props) {
  const [sections, setSections] = useState<Section[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [autoPlanData, setAutoPlanData] = useState<{
    prevDate: string;
    tasks: Task[];
  } | null>(null);

  useEffect(() => {
    db.sections.orderBy('order').toArray().then(setSections);
  }, []);

  const handleOpenAutoPlan = useCallback((prevDate: string, tasks: Task[]) => {
    setAutoPlanData({ prevDate, tasks });
  }, []);

  const handleOpenTaskModal = useCallback((task?: Task | null) => {
    setEditingTask(task ?? null);
    setIsTaskModalOpen(true);
  }, []);

  const handleCloseTaskModal = useCallback(() => {
    setIsTaskModalOpen(false);
    setEditingTask(null);
  }, []);

  const handleAutoPlanClose = useCallback(() => setAutoPlanData(null), []);

  return (
    <>
      <PlanScreen
        currentDate={currentDate}
        onChangeDate={onChangeDate}
        sections={sections}
        onOpenTaskModal={handleOpenTaskModal}
        onPreviewImage={(url) => setPreviewUrl(url)}
        onOpenAutoPlan={handleOpenAutoPlan}
        isPhone={isPhone}
      />

      {isTaskModalOpen && (
        <TaskFormModal
          isOpen={isTaskModalOpen}
          onClose={handleCloseTaskModal}
          currentDate={currentDate}
          sections={sections}
          existingTask={editingTask}
          onPreviewImage={(url) => setPreviewUrl(url)}
          isPhone={isPhone}
        />
      )}

      {/* Image Preview */}
      {previewUrl && (
        <div
          role="dialog"
          aria-label="Image preview"
          onClick={() => setPreviewUrl(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 90,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(4,4,5,0.85)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            cursor: 'zoom-out',
          }}
        >
          <img
            src={previewUrl}
            alt="Preview"
            onClick={e => e.stopPropagation()}
            style={{
              maxWidth: 'min(90vw, 900px)',
              maxHeight: '90dvh',
              borderRadius: 16,
              boxShadow: '0 24px 80px rgba(0,0,0,0.65)',
              cursor: 'default',
            }}
          />
        </div>
      )}

      {/* Auto-Plan Review */}
      {autoPlanData && (
        <AutoPlanReviewModal
          isOpen
          previousDate={autoPlanData.prevDate}
          targetDate={currentDate}
          candidateTasks={autoPlanData.tasks}
          sections={sections}
          onTasksImported={handleAutoPlanClose}
          onClose={handleAutoPlanClose}
        />
      )}
    </>
  );
}
