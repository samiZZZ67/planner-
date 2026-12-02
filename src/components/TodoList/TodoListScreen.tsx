'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db, mergeDayUpdate } from '@/lib/db';
import { syncEngine } from '@/lib/sync/syncEngine';
import { withActionFeedback } from '@/lib/utils/actionFeedback';
import { useTimer } from '@/lib/timer/useTimer';
import {
  ListChecks, Check, CheckCircle2, Clock, Play, Pause, Square as StopIcon,
  Plus, Target, ChevronLeft, ChevronRight, X, ExternalLink, Sparkles
} from 'lucide-react';
import type { Task, Section, TimeLog } from '@/types';
import { AIPlanModal } from '@/components/Modals/AIPlanModal';
import { formatEthiopianDate, formatEthiopianDateAmharic } from '@/lib/date/ethiopianCalendar';
import { getEthiopianClock, parseEthiopianTimeInput } from '@/lib/date/ethiopianTime';
import {
  calculateTimeSlotMinutes,
  pickDefaultSection,
  resolveTaskDurationMinutes,
} from '@/lib/tasks/taskFormUtils';

interface TodoListScreenProps {
  currentDate: string;
  onChangeDate: (date: string) => void;
  isPhone: boolean;
  onOpenTaskInCategory: (taskId: string) => void;
  onNavigateToAddTask: () => void;
}

function timeToMinutes(t?: string): number {
  if (!t) return 9999; // Sort unscheduled at end
  const [h, m] = t.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function formatTime12(t?: string): string {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, '0')} ${ampm}`;
}

export function TodoListScreen({
  currentDate,
  onChangeDate,
  isPhone,
  onOpenTaskInCategory,
  onNavigateToAddTask,
}: TodoListScreenProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [timeLogs, setTimeLogs] = useState<TimeLog[]>([]);
  const [dayFreeHours, setDayFreeHours] = useState<number>(8);
  const [editingBudget, setEditingBudget] = useState(false);
  const editingBudgetRef = useRef(false);
  const [budgetInput, setBudgetInput] = useState('8');
  const [isAIModalOpen, setIsAIModalOpen] = useState(false);

  // Quick inline add
  const [inlineTitle, setInlineTitle] = useState('');
  const [inlineStartTime, setInlineStartTime] = useState('');
  const [inlineEndTime, setInlineEndTime] = useState('');
  const [inlineMinutes, setInlineMinutes] = useState('');
  const [inlineSectionId, setInlineSectionId] = useState('');
  const [showInlineAdd, setShowInlineAdd] = useState(false);
  const [inlineError, setInlineError] = useState('');

  // Individual Task time editor state
  const [editingTimeTaskId, setEditingTimeTaskId] = useState<string | null>(null);
  const [editTaskStartTime, setEditTaskStartTime] = useState('');
  const [editTaskEndTime, setEditTaskEndTime] = useState('');
  const [editTaskDuration, setEditTaskDuration] = useState('');

  // Pomodoro timer hook
  const {
    activeTimer,
    formattedCountdown,
    isFocus,
    isTimerRunning,
    startTimer,
    pauseTimer,
    resumeTimer,
    stopTimer,
  } = useTimer();

  const loadData = async () => {
    // Preserve existing data: ensure any tasks missing a date are assigned a permanent date rather than appearing on every day
    const undated = await db.tasks.filter(t => (!t.date || t.date === '') && !t.deleted).toArray();
    if (undated.length > 0) {
      await Promise.all(
        undated.map(t =>
          db.tasks.update(t.id, {
            date: t.createdAt ? new Date(t.createdAt).toISOString().split('T')[0] : currentDate,
            updatedAt: Date.now(),
            synced: 0,
          })
        )
      );
    }

    const [tList, sList, lList, dayRecord] = await Promise.all([
      db.tasks.filter(t => t.date === currentDate && !t.deleted).toArray(),
      db.sections.filter(s => !s.deleted).toArray(),
      db.timeLogs.filter(l => l.date === currentDate && !l.deleted).toArray(),
      db.days.get(currentDate),
    ]);

    sList.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    setTasks(tList);
    setSections(sList);
    setInlineSectionId(prev => {
      if (prev && sList.some(s => s.id === prev)) return prev;
      return pickDefaultSection(sList)?.id || '';
    });
    setTimeLogs(lList);
    const fh = dayRecord?.freeHours ?? 8;
    setDayFreeHours(fh);
    if (!editingBudgetRef.current) {
      setBudgetInput(String(fh));
    }
  };

  useEffect(() => {
    loadData();
    const interval = setInterval(loadData, 2500);
    const unsub = syncEngine.subscribe(() => loadData());
    const unsubRemote = syncEngine.subscribeRemoteChanges(() => loadData());
    const handleTaskChange = () => {
      loadData();
    };
    window.addEventListener('samsspace:task-created', handleTaskChange);
    window.addEventListener('samsspace:task-updated', handleTaskChange);
    window.addEventListener('samsspace:task-deleted', handleTaskChange);
    window.addEventListener('samsspace:tasks-bulk-deleted', handleTaskChange);
    window.addEventListener('nightplanner:task-created', handleTaskChange);
    window.addEventListener('nightplanner:task-updated', handleTaskChange);
    window.addEventListener('nightplanner:task-deleted', handleTaskChange);
    window.addEventListener('nightplanner:tasks-bulk-deleted', handleTaskChange);
    return () => {
      clearInterval(interval);
      unsub();
      unsubRemote();
      window.removeEventListener('samsspace:task-created', handleTaskChange);
      window.removeEventListener('samsspace:task-updated', handleTaskChange);
      window.removeEventListener('samsspace:task-deleted', handleTaskChange);
      window.removeEventListener('samsspace:tasks-bulk-deleted', handleTaskChange);
      window.removeEventListener('nightplanner:task-created', handleTaskChange);
      window.removeEventListener('nightplanner:task-updated', handleTaskChange);
      window.removeEventListener('nightplanner:task-deleted', handleTaskChange);
      window.removeEventListener('nightplanner:tasks-bulk-deleted', handleTaskChange);
    };
  }, [currentDate]);

  // Chronologically sorted tasks: scheduled tasks first by startTime, then others by order
  const sortedTasks = useMemo(() => {
    return [...tasks].sort((a, b) => {
      const timeA = timeToMinutes(a.startTime);
      const timeB = timeToMinutes(b.startTime);
      if (timeA !== timeB) return timeA - timeB;
      return a.order - b.order;
    });
  }, [tasks]);

  // Focus Budget: total, allocated, remaining
  const budget = useMemo(() => {
    const allocated = tasks.reduce((acc, t) => {
      if (t.deleted) return acc;
      const mins = t.scheduledMinutes || t.estimatedMinutes || 0;
      return acc + mins;
    }, 0);
    const totalMinutes = dayFreeHours * 60;
    const remaining = totalMinutes - allocated;
    const pct = Math.min(100, (allocated / totalMinutes) * 100);
    return {
      totalHours: dayFreeHours,
      allocatedMinutes: allocated,
      remainingMinutes: remaining,
      percentage: pct,
    };
  }, [tasks, dayFreeHours]);

  const budgetBarColor = budget.percentage >= 100 ? 'var(--text-muted)' : budget.percentage >= 80 ? 'var(--text-secondary)' : 'var(--accent)';

  // Daily Task Completion Progress
  const taskProgress = useMemo(() => {
    const activeTasks = tasks.filter(t => !t.deleted);
    const total = activeTasks.length;
    const completed = activeTasks.filter(t => t.isCompleted).length;
    const percentage = total > 0 ? Math.round((completed / total) * 100) : 0;
    return {
      total,
      completed,
      percentage,
      remaining: Math.max(0, total - completed),
    };
  }, [tasks]);

  const taskProgressBarColor =
    taskProgress.percentage === 100
      ? 'var(--accent)'
      : taskProgress.percentage >= 60
      ? 'var(--text-primary)'
      : taskProgress.percentage > 0
      ? 'var(--text-secondary)'
      : 'var(--text-muted)';

  const handleSaveBudget = async () => {
    const hrs = parseFloat(budgetInput);
    if (isNaN(hrs) || hrs <= 0) return;
    await mergeDayUpdate(currentDate, () => ({ freeHours: hrs }));
    setDayFreeHours(hrs);
    setEditingBudget(false);
    editingBudgetRef.current = false;
    syncEngine.notifyLocalMutation();
  };

  const handleToggleTask = async (task: Task) => {
    const nextCompleted = !task.isCompleted;
    setTasks(prev => prev.map(t => t.id === task.id ? { ...t, isCompleted: nextCompleted, status: nextCompleted ? 'completed' : 'not_started' } : t));
    await db.tasks.update(task.id, {
      isCompleted: nextCompleted,
      completedAt: nextCompleted ? Date.now() : null,
      status: nextCompleted ? 'completed' : 'not_started',
      updatedAt: Date.now(),
      synced: 0,
    });
    syncEngine.notifyLocalMutation();
  };

  const handleInlineAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inlineTitle.trim()) return;

    if (inlineStartTime && inlineEndTime && inlineStartTime === inlineEndTime) {
      setInlineError('End time must differ from start time.');
      return;
    }

    const resolvedDuration = resolveTaskDurationMinutes({
      startTime: inlineStartTime,
      endTime: inlineEndTime,
      explicitMinutes: inlineMinutes,
      fallbackMinutes: 0,
    });
    const scheduledMinutes = resolvedDuration > 0 ? resolvedDuration : undefined;

    if (scheduledMinutes && scheduledMinutes > budget.remainingMinutes) {
      setInlineError(`Exceeds remaining focus budget (${Math.round(budget.remainingMinutes)}m available).`);
      return;
    }
    setInlineError('');

    const now = Date.now();
    const chosenSectionId = inlineSectionId || pickDefaultSection(sections)?.id || 'default-sec-1';
    const newTask: Task = {
      id: crypto.randomUUID(),
      date: currentDate,
      sectionId: chosenSectionId,
      title: inlineTitle.trim(),
      description: '',
      strategy: '',
      doneMeans: '',
      estimatedMinutes: scheduledMinutes ?? 25,
      priority: 'Medium',
      mustDo: false,
      tags: [],
      icon: '🎯',
      isCompleted: false,
      completedAt: null,
      order: tasks.length,
      createdAt: now,
      updatedAt: now,
      deleted: false,
      isSample: false,
      synced: 0,
      startTime: inlineStartTime || undefined,
      endTime: inlineEndTime || undefined,
      scheduledMinutes,
      status: 'not_started',
    };

    await db.tasks.put(newTask);
    setTasks(prev => [...prev, newTask]);
    setInlineTitle('');
    setInlineStartTime('');
    setInlineEndTime('');
    setInlineMinutes('');
    setShowInlineAdd(false);
    syncEngine.notifyLocalMutation();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('samsspace:task-created', { detail: newTask }));
      window.dispatchEvent(new CustomEvent('nightplanner:task-created', { detail: newTask }));
    }
  };

  const handleSaveTaskTime = async (taskId: string) => {
    const existingTask = tasks.find(t => t.id === taskId);
    const resolvedMins = resolveTaskDurationMinutes({
      startTime: editTaskStartTime,
      endTime: editTaskEndTime,
      explicitMinutes: editTaskDuration,
      existingMinutes: existingTask?.scheduledMinutes || existingTask?.estimatedMinutes,
      fallbackMinutes: 25,
    });
    await db.tasks.update(taskId, {
      startTime: editTaskStartTime || undefined,
      endTime: editTaskEndTime || undefined,
      scheduledMinutes: resolvedMins,
      estimatedMinutes: resolvedMins,
      updatedAt: Date.now(),
      synced: 0,
    });
    setTasks(prev => prev.map(t => t.id === taskId ? {
      ...t,
      startTime: editTaskStartTime || undefined,
      endTime: editTaskEndTime || undefined,
      scheduledMinutes: resolvedMins,
      estimatedMinutes: resolvedMins,
    } : t));
    setEditingTimeTaskId(null);
    syncEngine.notifyLocalMutation();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('samsspace:task-updated', { detail: { id: taskId } }));
      window.dispatchEvent(new CustomEvent('nightplanner:task-updated', { detail: { id: taskId } }));
    }
  };

  const shiftDate = (days: number) => {
    const [y, m, d] = currentDate.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    date.setUTCDate(date.getUTCDate() + days);
    onChangeDate(date.toISOString().split('T')[0]);
  };

  const dayName = useMemo(() => {
    try {
      const [y, m, d] = currentDate.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }).toUpperCase();
    } catch {
      return 'TODAY';
    }
  }, [currentDate]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* ── 1. Date Navigator ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <button
          type="button"
          onClick={() => shiftDate(-1)}
          className="v-circle-btn"
          style={{ width: 36, height: 36, flexShrink: 0 }}
          aria-label="Previous day"
        >
          ‹
        </button>
        <div style={{ flex: 1, textAlign: 'center' }}>
          <div className="font-bloody" style={{ fontSize: isPhone ? 18 : 22, fontWeight: 700, letterSpacing: '0.05em' }}>
            {dayName}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span>{currentDate}</span>
            <span style={{ opacity: 0.4 }}>•</span>
            <span style={{ color: 'var(--accent-color)', fontWeight: 600 }}>
              🇪🇹 {formatEthiopianDate(currentDate)}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => shiftDate(1)}
          className="v-circle-btn"
          style={{ width: 36, height: 36, flexShrink: 0 }}
          aria-label="Next day"
        >
          ›
        </button>
      </div>

      {/* ── 2. Daily Focus-Time Budget Bar ── */}
      <div className="v-card" style={{ padding: '16px 20px', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Target size={16} color="var(--accent-color)" />
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>
              Daily Focus Budget
            </span>
          </div>
          {editingBudget ? (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="number"
                value={budgetInput}
                onChange={e => setBudgetInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') handleSaveBudget();
                  if (e.key === 'Escape') {
                    setEditingBudget(false);
                    editingBudgetRef.current = false;
                    setBudgetInput(String(dayFreeHours));
                  }
                }}
                min="0.1"
                step="0.5"
                placeholder="Hours"
                style={{
                  width: 68,
                  padding: '4px 8px',
                  borderRadius: 8,
                  border: '1.5px solid var(--sage-accent)',
                  background: 'var(--surface)',
                  color: 'var(--text-primary)',
                  fontSize: 13,
                  textAlign: 'center',
                }}
              />
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>hrs</span>
              <button
                type="button"
                onClick={event => { void withActionFeedback('Saving focus budget', handleSaveBudget, event.currentTarget); }}
                className="v-pill-btn"
                style={{ padding: '4px 10px', fontSize: 12, minHeight: 30 }}
              >
                ✓
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingBudget(false);
                  editingBudgetRef.current = false;
                  setBudgetInput(String(dayFreeHours));
                }}
                className="v-circle-btn"
                style={{ width: 28, height: 28 }}
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setEditingBudget(true);
                editingBudgetRef.current = true;
                setBudgetInput(String(dayFreeHours));
              }}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--text-muted)',
                fontSize: 12,
                cursor: 'pointer',
                textDecoration: 'underline',
              }}
            >
              Adjust budget
            </button>
          )}
        </div>
        <div className="v-budget-bar">
          <div
            className="v-budget-bar-fill"
            style={{ width: `${budget.percentage}%`, background: budgetBarColor }}
          />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Total: <strong style={{ color: 'var(--text-secondary)' }}>{budget.totalHours}h</strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Allocated: <strong style={{ color: budgetBarColor }}>{Math.round(budget.allocatedMinutes / 60 * 10) / 10}h</strong>
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
            Remaining: <strong style={{ color: budget.remainingMinutes <= 0 ? 'var(--text-muted)' : 'var(--text-primary)' }}>
              {Math.max(0, Math.round(budget.remainingMinutes / 60 * 10) / 10)}h
            </strong>
          </span>
        </div>
      </div>

      {/* ── 2b. Daily Task Completion Progress Bar (Smaller Companion Section) ── */}
      <div
        className="v-card"
        style={{
          padding: '14px 20px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          marginTop: -6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={16} color={taskProgressBarColor} />
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-secondary)' }}>
              Daily Task Completion
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: taskProgressBarColor, fontFamily: 'monospace' }}>
              {taskProgress.percentage}%
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>
              ({taskProgress.completed}/{taskProgress.total} tasks)
            </span>
          </div>
        </div>

        {/* Progress bar */}
        <div
          className="v-budget-bar"
          style={{ height: 7, background: 'var(--sage-surface)' }}
          title={`${taskProgress.completed} of ${taskProgress.total} tasks completed (${taskProgress.percentage}%)`}
        >
          <div
            className="v-budget-bar-fill"
            style={{
              width: `${taskProgress.percentage}%`,
              background: taskProgressBarColor,
              boxShadow: taskProgress.percentage > 0 ? `0 0 10px ${taskProgressBarColor}66` : 'none',
              transition: 'width 0.35s cubic-bezier(0.16, 1, 0.3, 1), background 0.3s ease',
            }}
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--text-muted)' }}>
          <span>
            Completed: <strong style={{ color: taskProgress.completed > 0 ? 'var(--text-primary)' : 'var(--text-muted)' }}>{taskProgress.completed}</strong>
          </span>
          <span>
            Remaining: <strong style={{ color: taskProgress.remaining > 0 ? 'var(--text-secondary)' : 'var(--text-primary)' }}>{taskProgress.remaining}</strong>
          </span>
          <span>
            Total: <strong style={{ color: 'var(--text-primary)' }}>{taskProgress.total} individual task{taskProgress.total !== 1 ? 's' : ''}</strong>
          </span>
        </div>
      </div>

      {/* ── 3. Active Pomodoro Banner (if running) ── */}
      {activeTimer && (
        <div
          className="v-card"
          style={{
            padding: '12px 18px',
            background: isFocus ? 'var(--sage-surface)' : 'var(--sage-bg)',
            border: `1.5px solid ${isFocus ? 'var(--action-primary)' : 'var(--sage-border)'}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: isFocus ? 'var(--text-primary)' : 'var(--text-muted)',
                animation: 'timerPulse 1.4s infinite',
                flexShrink: 0,
              }}
            />
            <div style={{ overflow: 'hidden' }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                {activeTimer.taskTitle}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {isFocus ? 'Focus Session (25 min)' : 'Break Time (5 min)'}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <span style={{ fontFamily: 'monospace', fontSize: 18, fontWeight: 800, color: isFocus ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
              {formattedCountdown}
            </span>
            {isTimerRunning ? (
              <button type="button" onClick={pauseTimer} className="v-circle-btn" style={{ width: 32, height: 32 }}>
                <Pause size={14} />
              </button>
            ) : (
              <button type="button" onClick={resumeTimer} className="v-circle-btn" style={{ width: 32, height: 32 }}>
                <Play size={14} />
              </button>
            )}
            <button type="button" onClick={stopTimer} className="v-circle-btn" style={{ width: 32, height: 32, color: 'var(--text-primary)' }}>
              <StopIcon size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ── 4. Checklist Header & Add Buttons ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ListChecks size={20} color="var(--accent-color)" />
          <span className="font-bloody" style={{ fontSize: 17, fontWeight: 700 }}>
            To-Do Checklist
          </span>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
            ({tasks.filter(t => t.isCompleted).length}/{tasks.length} tasks)
          </span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setIsAIModalOpen(true)}
            className="v-pill-btn"
            style={{ padding: '6px 14px', fontSize: 12, minHeight: 34, gap: 5, borderColor: 'var(--accent-color)' }}
            title="Generate Day Schedule with AI based on Monthly & Weekly goals"
          >
            <Sparkles size={13} color="var(--accent-color)" /> AI Day Plan
          </button>
          <button
            type="button"
            onClick={() => setShowInlineAdd(prev => !prev)}
            className="v-pill-btn"
            style={{ padding: '6px 14px', fontSize: 12, minHeight: 34, gap: 4 }}
          >
            <Plus size={13} /> Quick Add
          </button>
          <button
            type="button"
            onClick={onNavigateToAddTask}
            className="v-pill-btn v-pill-btn-primary"
            style={{ padding: '6px 14px', fontSize: 12, minHeight: 34, gap: 4 }}
          >
            Full Form
          </button>
        </div>
      </div>

      {/* Inline Quick Add Form */}
      {showInlineAdd && (
        <form onSubmit={event => { void withActionFeedback('Adding task', () => handleInlineAdd(event), event.currentTarget); }}>
          <div className="v-card" style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <input
              type="text"
              placeholder="Task title..."
              value={inlineTitle}
              onChange={e => setInlineTitle(e.target.value)}
              className="v-input"
              style={{ fontSize: 14 }}
              autoFocus
            />
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Clock size={13} color="var(--text-muted)" />
                <input
                  type="time"
                  value={inlineStartTime}
                  onChange={e => {
                    const nextStart = e.target.value;
                    setInlineStartTime(nextStart);
                    const slotMins = calculateTimeSlotMinutes(nextStart, inlineEndTime);
                    if (slotMins > 0) setInlineMinutes(String(slotMins));
                  }}
                  className="v-input"
                  style={{ width: 110, fontSize: 13, minHeight: 36, padding: '6px 10px' }}
                />
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>→</span>
                <input
                  type="time"
                  value={inlineEndTime}
                  onChange={e => {
                    const nextEnd = e.target.value;
                    setInlineEndTime(nextEnd);
                    const slotMins = calculateTimeSlotMinutes(inlineStartTime, nextEnd);
                    if (slotMins > 0) setInlineMinutes(String(slotMins));
                  }}
                  className="v-input"
                  style={{ width: 110, fontSize: 13, minHeight: 36, padding: '6px 10px' }}
                />
                <input
                  type="number"
                  min="1"
                  max="1440"
                  value={inlineMinutes}
                  onChange={e => setInlineMinutes(e.target.value)}
                  placeholder="Min (e.g. 200)"
                  aria-label="Duration in minutes"
                  className="v-input"
                  style={{ width: 120, fontSize: 13, minHeight: 36, padding: '6px 10px' }}
                />
                <select
                  value={inlineSectionId}
                  onChange={e => setInlineSectionId(e.target.value)}
                  aria-label="Category"
                  className="v-input"
                  style={{ width: 155, fontSize: 13, minHeight: 36, padding: '6px 10px' }}
                >
                  {sections.map(s => (
                    <option key={s.id} value={s.id}>{s.icon} {s.name}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
                <button type="submit" className="v-pill-btn v-pill-btn-primary" style={{ padding: '6px 16px', fontSize: 12, minHeight: 34 }}>
                  Add
                </button>
                <button type="button" onClick={() => setShowInlineAdd(false)} className="v-pill-btn" style={{ padding: '6px 12px', fontSize: 12, minHeight: 34 }}>
                  Cancel
                </button>
              </div>
            </div>
            {inlineError && (
              <span style={{ fontSize: 12, color: 'var(--text-primary)', fontWeight: 600 }}>{inlineError}</span>
            )}
          </div>
        </form>
      )}

      {/* ── 5. Individual Task Boxes ── */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {sortedTasks.length === 0 ? (
          <div
            style={{
              padding: '48px 24px',
              textAlign: 'center',
              display: 'flex', flexDirection: 'column',
              alignItems: 'center', gap: 12,
            }}
          >
            <div style={{
              width: 56, height: 56, borderRadius: '50%',
              background: 'var(--surface-elevated)',
              border: '1px solid var(--surface-border)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              marginBottom: 4,
            }}>
              <ListChecks size={24} style={{ opacity: 0.45, color: 'var(--text-primary)' }} />
            </div>
            <p style={{ fontSize: 15, fontWeight: 600, margin: 0, color: 'var(--text-secondary)' }}>
              Clear day
            </p>
            <p style={{ fontSize: 13, margin: 0, color: 'var(--text-muted)', maxWidth: '28ch', lineHeight: 1.5 }}>
              No tasks for {dayName.toLowerCase()} — use <strong style={{ color: 'var(--text-secondary)' }}>Quick Add</strong> above
              or switch to <strong style={{ color: 'var(--text-secondary)' }}>Add Task</strong> tab.
            </p>
          </div>
        ) : (
          sortedTasks.map((task) => {
            const sec = sections.find(s => s.id === task.sectionId);
            const isCurrentTimerTask = activeTimer?.taskId === task.id;
            const isEditingTime = editingTimeTaskId === task.id;

            return (
              <div
                key={task.id}
                className="v-card"
                style={{
                  padding: '16px 20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  background: task.isCompleted
                    ? 'var(--sage-bg)'
                    : isCurrentTimerTask
                    ? 'var(--sage-surface)'
                    : 'var(--surface)',
                  border: `1.5px solid ${
                    task.isCompleted
                      ? 'var(--sage-border)'
                      : isCurrentTimerTask
                      ? 'var(--sage-accent)'
                      : 'var(--surface-border)'
                  }`,
                  borderRadius: 14,
                  transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                  boxShadow: isCurrentTimerTask ? '0 0 0 2px var(--sage-glow)' : 'none',
                }}
              >
                {/* Main Row: Checkbox, Color bar, Title, and Pomodoro Button */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                  {/* Clean round checkbox */}
                  <button
                    type="button"
                    onClick={event => { void withActionFeedback(task.isCompleted ? 'Updating task' : 'Completing task', () => handleToggleTask(task), event.currentTarget); }}
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: '50%',
                      border: `2px solid ${task.isCompleted ? 'var(--accent)' : 'var(--surface-border-bright)'}`,
                      background: task.isCompleted ? 'var(--accent)' : 'transparent',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      flexShrink: 0,
                      transition: 'all 0.2s',
                    }}
                    aria-label={task.isCompleted ? 'Mark incomplete' : 'Mark complete'}
                  >
                    {task.isCompleted && <Check size={15} color="var(--ink)" strokeWidth={3} />}
                  </button>

                  {/* Section Color Pip */}
                  <div
                    style={{
                      width: 4,
                      height: 30,
                      borderRadius: 2,
                      background: sec?.color || 'var(--accent-color)',
                      flexShrink: 0,
                    }}
                  />

                  {/* Task Title (Clicking opens details in Category section) */}
                  <div
                    style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
                    onClick={() => onOpenTaskInCategory(task.id)}
                    title="Click to view full details in Category section"
                  >
                    <div
                      style={{
                        fontSize: 15,
                        fontWeight: 700,
                        color: task.isCompleted ? 'var(--text-muted)' : 'var(--text-primary)',
                        textDecoration: task.isCompleted ? 'line-through' : 'none',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span>{task.title}</span>
                      <ExternalLink size={12} color="var(--text-muted)" style={{ opacity: 0.6, flexShrink: 0 }} />
                    </div>
                  </div>

                  {/* Pomodoro Timer Action Button */}
                  <button
                    type="button"
                    onClick={() => {
                      const dur = task.scheduledMinutes || task.estimatedMinutes || 25;
                      startTimer(task.id, task.title, dur, sec?.color);
                    }}
                    className="v-pill-btn"
                    style={{
                      padding: '6px 14px',
                      fontSize: 12,
                      fontWeight: 600,
                      minHeight: 32,
                      gap: 5,
                      flexShrink: 0,
                      borderColor: isCurrentTimerTask ? 'var(--action-primary)' : 'var(--action-primary-border)',
                      background: isCurrentTimerTask ? 'var(--action-primary)' : 'var(--action-primary-soft)',
                      color: isCurrentTimerTask ? 'var(--action-ink)' : 'var(--action-primary-text)',
                    }}
                    title="Start Pomodoro Focus Timer for this task"
                  >
                    <Clock size={13} />
                    <span>Time</span>
                  </button>
                </div>

                {/* Sub Row: Dedicated Time Box, Category Badge, and Quick Edit */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingLeft: 38 }}>
                  {/* DEDICATED TIME BOX */}
                  <div
                    onClick={() => {
                      if (isEditingTime) {
                        setEditingTimeTaskId(null);
                      } else {
                        setEditingTimeTaskId(task.id);
                        setEditTaskStartTime(task.startTime || '');
                        setEditTaskEndTime(task.endTime || '');
                        setEditTaskDuration(String(task.scheduledMinutes || task.estimatedMinutes || ''));
                      }
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 12px',
                      borderRadius: 8,
                      background: task.startTime
                        ? 'var(--sage-bg)'
                        : 'var(--surface-elevated)',
                      border: `1px solid ${
                        task.startTime
                          ? 'var(--sage-border)'
                          : 'var(--surface-border)'
                      }`,
                      color: task.startTime ? 'var(--text-primary)' : 'var(--text-secondary)',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      fontFamily: 'monospace',
                      whiteSpace: 'nowrap',
                      transition: 'all 0.2s',
                    }}
                    title="Click to set or adjust scheduled time"
                  >
                    <Clock size={13} color={task.startTime ? 'var(--text-primary)' : 'var(--text-muted)'} />
                    <span>
                      {task.startTime
                        ? `${formatTime12(task.startTime)}${task.endTime ? ` – ${formatTime12(task.endTime)}` : ''} · 🇪🇹 ${getEthiopianClock(task.startTime).periodNameAm} ${getEthiopianClock(task.startTime).ethiopianClock}`
                        : `${task.scheduledMinutes || task.estimatedMinutes || 25}m focus slot`}
                    </span>
                    {task.startTime && task.scheduledMinutes && (
                      <span style={{ fontSize: 11, opacity: 0.8 }}>({task.scheduledMinutes}m)</span>
                    )}
                  </div>

                  {/* DEDICATED CATEGORY BADGE */}
                  {sec && (
                    <div
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: 'var(--sage-bg)',
                        border: '1px solid var(--sage-border)',
                        color: 'var(--sage-text)',
                        fontSize: 12,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span>{sec.icon}</span>
                      <span>{sec.name}</span>
                    </div>
                  )}

                  {/* High Priority Badge if applicable */}
                  {task.priority === 'High' && (
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: 'var(--action-primary-soft)',
                        border: '1px solid var(--action-primary-border)',
                        color: 'var(--action-primary-text)',
                      }}
                    >
                      High Priority
                    </span>
                  )}
                </div>

                {/* Inline Quick Time Editor when clicked */}
                {isEditingTime && (
                  <div
                    style={{
                      padding: '12px 16px',
                      background: 'var(--surface-elevated)',
                      borderRadius: 10,
                      border: '1px solid var(--surface-border)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                      marginTop: 4,
                      marginLeft: 38,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      Schedule Time:
                    </span>
                    <input
                      type="time"
                      value={editTaskStartTime}
                      onChange={e => {
                        const nextStart = e.target.value;
                        setEditTaskStartTime(nextStart);
                        const slotMins = calculateTimeSlotMinutes(nextStart, editTaskEndTime);
                        if (slotMins > 0) setEditTaskDuration(String(slotMins));
                      }}
                      className="v-input"
                      style={{ width: 110, fontSize: 12, minHeight: 32, padding: '4px 8px' }}
                    />
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>→</span>
                    <input
                      type="time"
                      value={editTaskEndTime}
                      onChange={e => {
                        const nextEnd = e.target.value;
                        setEditTaskEndTime(nextEnd);
                        const slotMins = calculateTimeSlotMinutes(editTaskStartTime, nextEnd);
                        if (slotMins > 0) setEditTaskDuration(String(slotMins));
                      }}
                      className="v-input"
                      style={{ width: 110, fontSize: 12, minHeight: 32, padding: '4px 8px' }}
                    />
                    <input
                      type="number"
                      min="1"
                      max="1440"
                      value={editTaskDuration}
                      onChange={e => setEditTaskDuration(e.target.value)}
                      placeholder="Min"
                      aria-label="Duration in minutes"
                      className="v-input"
                      style={{ width: 84, fontSize: 12, minHeight: 32, padding: '4px 8px' }}
                    />
                    {editTaskStartTime && (
                      <span style={{ fontSize: 11, color: 'var(--accent-color)', fontWeight: 600 }}>
                        🇪🇹 {getEthiopianClock(editTaskStartTime).ethiopianTimeStr}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={event => { void withActionFeedback('Saving task time', () => handleSaveTaskTime(task.id), event.currentTarget); }}
                      className="v-pill-btn v-pill-btn-primary"
                      style={{ padding: '4px 12px', fontSize: 12, minHeight: 30 }}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingTimeTaskId(null)}
                      className="v-pill-btn"
                      style={{ padding: '4px 10px', fontSize: 12, minHeight: 30 }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* ── AI Plan Generation Modal ── */}
      <AIPlanModal
        isOpen={isAIModalOpen}
        onClose={() => setIsAIModalOpen(false)}
        targetDate={currentDate}
        focusBudgetHours={dayFreeHours}
        onTasksScheduled={loadData}
      />
    </div>
  );
}
