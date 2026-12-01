'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  addDays,
  addMonths,
  calendarDateFromDayNumber,
  monthData,
  toDayNumber,
} from '@bos/pm-core';
import { Badge } from '@/components/ui/badge';
import { kathmanduDateString } from '@bos/locale';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import type {
  PmCapabilities,
  PmDisplayProperties,
  PmStateDto,
  PmTeamMember,
  PmWorkItemDto,
} from './pm-types';
import {
  buildCalendarMonthGrid,
  buildCalendarWeekGrid,
  formatWorkItemKey,
  priorityLabel,
  priorityTone,
} from './pm-view-model';
import styles from './pm-calendar-view.module.css';

interface CalendarProps {
  projectCode: string;
  states: readonly PmStateDto[];
  items: readonly PmWorkItemDto[];
  team: readonly PmTeamMember[];
  displayProperties: PmDisplayProperties;
  capabilities: PmCapabilities;
  readonlyReason?: string | null;
  initialDate?: string;
  onSelectItem: (item: PmWorkItemDto) => void;
  onRescheduleItem: (
    item: PmWorkItemDto,
    nextTargetDate: string,
    nextStartDate?: string | null,
  ) => Promise<void> | void;
}

function ItemButton({
  id,
  scope,
  editable,
  children,
  onClick,
}: {
  id: string;
  scope: string;
  editable: boolean;
  children: ReactNode;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (editable && ref.current)
      return draggable({ element: ref.current, getInitialData: () => ({ scope, id }) });
  }, [editable, id, scope]);
  return (
    <button type="button" className={styles.item} ref={ref} onClick={onClick}>
      {children}
    </button>
  );
}

function DayCell({
  date,
  scope,
  editable,
  children,
}: {
  date: string;
  scope: string;
  editable: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (editable && ref.current)
      return dropTargetForElements({
        element: ref.current,
        canDrop: ({ source }) => source.data.scope === scope,
        getData: () => ({ date, scope }),
        onDragEnter: () => setOver(true),
        onDragLeave: () => setOver(false),
        onDrop: () => setOver(false),
      });
  }, [date, editable, scope]);
  return (
    <div ref={ref} className={styles.day} data-date={date} data-over={editable && over}>
      {children}
    </div>
  );
}

export function PmCalendarView({
  projectCode,
  states,
  items,
  displayProperties,
  capabilities,
  readonlyReason,
  initialDate,
  onSelectItem,
  onRescheduleItem,
}: CalendarProps) {
  const today = kathmanduDateString(new Date());
  const [anchor, setAnchor] = useState(() => toDayNumber(initialDate ?? today));
  const [view, setView] = useState<'Month' | 'Week'>('Month');
  const [error, setError] = useState('');
  const scope = useId();
  const editable = capabilities.canWriteWorkItems && capabilities.projectEditable;
  const { year, month } = calendarDateFromDayNumber(anchor);
  const days =
    view === 'Month' ? buildCalendarMonthGrid(year, month) : buildCalendarWeekGrid(anchor);
  const byDate = new Map<string | null, PmWorkItemDto[]>();
  for (const item of items) {
    const group = byDate.get(item.targetDate);
    if (group) group.push(item);
    else byDate.set(item.targetDate, [item]);
  }
  useEffect(() => {
    if (!editable) return;
    async function reschedule(item: PmWorkItemDto, date: string) {
      setError('');
      try {
        await onRescheduleItem(
          item,
          date,
          item.startDate !== null && item.startDate > date ? date : item.startDate,
        );
      } catch {
        setError('Could not reschedule the work item. Try again.');
      }
    }
    return monitorForElements({
      canMonitor: ({ source }) => source.data.scope === scope,
      onDrop: ({ source, location }) => {
        const target = location.current.dropTargets.find((t) => t.data.scope === scope);
        const date = target?.data.date;
        const item = items.find((i) => i.id === source.data.id);
        if (!item || typeof date !== 'string' || item.targetDate === date) return;
        void reschedule(item, date);
      },
    });
  }, [editable, scope, items, onRescheduleItem]);

  function renderItem(item: PmWorkItemDto) {
    const state = states.find((s) => s.id === item.stateId);
    return (
      <ItemButton
        key={item.id}
        id={item.id}
        scope={scope}
        editable={editable}
        onClick={() => onSelectItem(item)}
      >
        <span className={styles.meta}>
          {displayProperties.state && state && (
            <span
              className={styles.dot}
              role="img"
              aria-label={state.name}
              style={{ backgroundColor: state.color }}
            />
          )}
          {displayProperties.key && formatWorkItemKey(projectCode, item.sequenceId)}
        </span>
        <span className={styles.name}>{item.name}</span>
        {displayProperties.priority && (
          <Badge tone={priorityTone(item.priority)}>{priorityLabel(item.priority)}</Badge>
        )}
      </ItemButton>
    );
  }

  function step(direction: number) {
    setAnchor((day) =>
      view === 'Month' ? addMonths(day, direction) : addDays(day, 7 * direction),
    );
  }
  return (
    <section className={styles.view} aria-label="Calendar">
      <div className={styles.toolbar}>
        <strong aria-live="polite">
          {view === 'Month'
            ? `${monthData(month - 1).title} ${year}`
            : `${days[0]?.date} – ${days.at(-1)?.date}`}
        </strong>
        <div className={styles.group}>
          <Button size="small" variant="ghost" onClick={() => step(-1)}>
            Previous
          </Button>
          <Button
            size="small"
            variant="tertiary"
            onClick={() => setAnchor(toDayNumber(kathmanduDateString(new Date())))}
          >
            Today
          </Button>
          <Button size="small" variant="ghost" onClick={() => step(1)}>
            Next
          </Button>
        </div>
        <div className={styles.group} role="group" aria-label="Calendar range">
          {(['Month', 'Week'] as const).map((mode) => (
            <Button
              key={mode}
              size="small"
              variant={view === mode ? 'secondary' : 'ghost'}
              aria-pressed={view === mode}
              onClick={() => setView(mode)}
            >
              {mode}
            </Button>
          ))}
        </div>
        {!editable && (
          <Tooltip content={readonlyReason || 'You can view work items in this project.'}>
            <span className={styles.cue} tabIndex={0}>
              Read-only
            </span>
          </Tooltip>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className={styles.scroll}>
        <div className={styles.grid}>
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
            <div key={day} className={styles.weekday}>
              {day}
            </div>
          ))}
          {days.map((day) => (
            <DayCell key={day.date} date={day.date} editable={editable} scope={scope}>
              <time
                dateTime={day.date}
                aria-label={day.date}
                aria-current={day.date === today ? 'date' : undefined}
                data-muted={
                  view === 'Month' && calendarDateFromDayNumber(day.dayNumber).month !== month
                }
              >
                {calendarDateFromDayNumber(day.dayNumber).day}
              </time>
              {byDate.get(day.date)?.map(renderItem)}
            </DayCell>
          ))}
        </div>
      </div>
      <section className={styles.strip} aria-label="Unscheduled">
        <strong>Unscheduled</strong>
        {byDate.get(null)?.map(renderItem) ?? (
          <span className={styles.cue}>No unscheduled work items</span>
        )}
      </section>
    </section>
  );
}
