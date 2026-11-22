'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
  RotateCcw,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { WeekOption } from '@/lib/plan/weeklyPlanUtils';
import styles from './FullScreenDailyGraphModal.module.css';

interface FullScreenDailyGraphModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedWeekStart: string;
  onSelectWeekStart: (startDate: string) => void;
  availableWeeks: WeekOption[];
  chartData: any[];
  summary: {
    hours: number;
    tasks: number;
    pomodoros: number;
    completion: number;
    peakHours: number;
    peakLabel: string;
  };
  isPhone: boolean;
}

type GraphMetric = 'focus' | 'tasks';

const FullScreenTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;

  return (
    <div className={styles.tooltip}>
      <div className={styles.tooltipLabel}>{label}</div>
      {payload.map((item: any, index: number) => (
        <div className={styles.tooltipRow} key={`${item.dataKey}-${index}`}>
          <span className={styles.tooltipName}>
            <span className={styles.tooltipDot} style={{ background: item.color }} />
            {item.name}
          </span>
          <strong style={{ color: item.color }}>{item.value}{item.dataKey === 'hours' ? 'h' : ''}</strong>
        </div>
      ))}
    </div>
  );
};

export function FullScreenDailyGraphModal({
  isOpen,
  onClose,
  selectedWeekStart,
  onSelectWeekStart,
  availableWeeks,
  chartData,
  summary,
  isPhone,
}: FullScreenDailyGraphModalProps) {
  const [metric, setMetric] = useState<GraphMetric>('focus');
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  useEffect(() => {
    if (!isOpen || !portalTarget) return;

    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [isOpen, portalTarget]);

  useEffect(() => {
    if (!isOpen || !portalTarget) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;
      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), select:not(:disabled)'
      );
      if (!focusable?.length) {
        event.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose, portalTarget]);

  if (!isOpen || !portalTarget) return null;

  const selectedWeekIndex = availableWeeks.findIndex(week => week.startDate === selectedWeekStart);
  const currentWeekIndex = selectedWeekIndex >= 0 ? selectedWeekIndex : 0;
  const currentWeek = availableWeeks[currentWeekIndex] || availableWeeks[0];
  const canGoPrevious = currentWeekIndex >= 0 && currentWeekIndex < availableWeeks.length - 1;
  const canGoNext = currentWeekIndex > 0;
  const hasData = summary.hours > 0 || summary.tasks > 0 || summary.pomodoros > 0;

  const selectPreviousWeek = () => {
    if (canGoPrevious) onSelectWeekStart(availableWeeks[currentWeekIndex + 1].startDate);
  };

  const selectNextWeek = () => {
    if (canGoNext) onSelectWeekStart(availableWeeks[currentWeekIndex - 1].startDate);
  };

  return createPortal((
    <div
      ref={dialogRef}
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-labelledby="fullscreen-analytics-title"
    >
      <header className={styles.header}>
        <div className={styles.headerTitle}>
          <h2 id="fullscreen-analytics-title" className="font-bloody">ANALYTICS</h2>
          <span className={styles.weekLabel}>{currentWeek?.weekLabel || 'Select a week'}</span>
          {currentWeek && (
            <span className={styles.weekStatus}>
              {currentWeek.isCurrentWeek ? 'CURRENT' : 'HISTORY'}
            </span>
          )}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className={styles.iconButton}
          onClick={onClose}
          aria-label="Close full-screen analytics"
        >
          <X size={20} aria-hidden="true" />
        </button>
      </header>

      <main className={styles.main}>
        <section className={styles.summary} aria-label="Weekly summary">
          <div className={styles.metricCard}>
            <Clock aria-hidden="true" />
            <span>FOCUS</span>
            <strong>{summary.hours}h</strong>
          </div>
          <div className={styles.metricCard}>
            <CheckCircle2 aria-hidden="true" />
            <span>TASKS</span>
            <strong>{summary.tasks}</strong>
          </div>
          <div className={styles.metricCard}>
            <Flame aria-hidden="true" />
            <span>POMODORO</span>
            <strong>{summary.pomodoros}</strong>
          </div>
          <div className={styles.metricCard}>
            <Target aria-hidden="true" />
            <span>TOP DAY</span>
            <strong>{summary.peakLabel ? `${summary.peakLabel} · ${summary.peakHours}h` : `${summary.peakHours}h`}</strong>
          </div>
        </section>

        <div className={styles.controls}>
          <div className={styles.weekNavigation} role="group" aria-label="Week navigation">
            <button
              type="button"
              className={styles.iconButton}
              onClick={selectPreviousWeek}
              disabled={!canGoPrevious}
              aria-label="Previous week"
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <select
              className={styles.weekSelect}
              value={selectedWeekStart}
              onChange={event => onSelectWeekStart(event.target.value)}
              aria-label="Choose analytics week"
              disabled={availableWeeks.length === 0}
            >
              {availableWeeks.map(week => (
                <option key={week.startDate} value={week.startDate}>
                  {week.isCurrentWeek ? `Current · ${week.weekLabel}` : week.weekLabel}
                </option>
              ))}
            </select>
            {!currentWeek?.isCurrentWeek && (
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => availableWeeks[0] && onSelectWeekStart(availableWeeks[0].startDate)}
                aria-label="Jump to current week"
              >
                <RotateCcw size={16} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className={styles.iconButton}
              onClick={selectNextWeek}
              disabled={!canGoNext}
              aria-label="Next week"
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>

          <div className={styles.metricSwitch} role="group" aria-label="Graph metric">
            <button
              type="button"
              className={`${styles.iconButton} ${metric === 'focus' ? styles.selected : ''}`}
              onClick={() => setMetric('focus')}
              aria-label="Show focus hours"
              aria-pressed={metric === 'focus'}
            >
              <TrendingUp size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`${styles.iconButton} ${metric === 'tasks' ? styles.selected : ''}`}
              onClick={() => setMetric('tasks')}
              aria-label="Show completed tasks"
              aria-pressed={metric === 'tasks'}
            >
              <BarChart3 size={17} aria-hidden="true" />
            </button>
          </div>
        </div>

        <section className={styles.chartPanel} aria-label={metric === 'focus' ? 'Focus hours graph' : 'Tasks completed graph'}>
          <div className={styles.chartHeading}>
            <div>
              <h3>{metric === 'focus' ? 'FOCUS HOURS' : 'TASKS COMPLETED'}</h3>
            </div>
            <strong>{metric === 'focus' ? `${summary.hours}h` : summary.tasks}</strong>
          </div>

          <div className={styles.plot}>
            {hasData ? (
              <ResponsiveContainer width="100%" height="100%">
                {metric === 'focus' ? (
                  <AreaChart data={chartData} margin={{ top: 18, right: 20, left: isPhone ? -22 : -8, bottom: 4 }}>
                    <defs>
                      <linearGradient id="fullscreenFocusFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="4%" stopColor="var(--accent-color)" stopOpacity={0.3} />
                        <stop offset="96%" stopColor="var(--accent-color)" stopOpacity={0.015} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 5" stroke="var(--surface-border)" vertical={false} />
                    <XAxis dataKey="label" tick={{ fill: 'var(--text-muted)', fontSize: isPhone ? 10 : 12 }} axisLine={{ stroke: 'var(--surface-border)' }} tickLine={false} />
                    <YAxis tick={{ fill: 'var(--text-muted)', fontSize: isPhone ? 10 : 12 }} axisLine={false} tickLine={false} unit="h" width={48} />
                    <Tooltip content={<FullScreenTooltip />} />
                    <Area
                      type="monotone"
                      dataKey="hours"
                      name="Focus hours"
                      stroke="var(--accent-color)"
                      strokeWidth={3}
                      fill="url(#fullscreenFocusFill)"
                      activeDot={{ r: 6, fill: 'var(--accent-color)', stroke: 'var(--surface)', strokeWidth: 2 }}
                    />
                  </AreaChart>
                ) : (
                  <BarChart data={chartData} margin={{ top: 18, right: 20, left: isPhone ? -22 : -8, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 5" stroke="var(--surface-border)" vertical={false} />
                    <XAxis dataKey="label" tick={{ fill: 'var(--text-muted)', fontSize: isPhone ? 10 : 12 }} axisLine={{ stroke: 'var(--surface-border)' }} tickLine={false} />
                    <YAxis tick={{ fill: 'var(--text-muted)', fontSize: isPhone ? 10 : 12 }} axisLine={false} tickLine={false} allowDecimals={false} width={48} />
                    <Tooltip content={<FullScreenTooltip />} />
                    <Bar dataKey="tasks" name="Completed tasks" fill="var(--accent-color)" radius={[7, 7, 0, 0]} maxBarSize={88} />
                  </BarChart>
                )}
              </ResponsiveContainer>
            ) : (
              <div className={styles.emptyState} role="status">
                <BarChart3 size={30} aria-hidden="true" />
                <strong>No activity for this week</strong>
                <span>Choose another week to view its graph.</span>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  ), portalTarget);
}
