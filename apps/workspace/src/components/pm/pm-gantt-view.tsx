'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import {
  addDays,
  calendarDateFromDayNumber,
  currentViewDataWithView,
  daysInMonth,
  formatDayNumber,
  ganttViews,
  getAddBlockDates,
  getBlockBoxDuringDrag,
  getBlockDragDelta,
  getItemPositionWidth,
  getPositionFromDate,
  getScrollWidth,
  MAX_DAY_NUMBER,
  monthData,
  toDayNumber,
  weekdayOfDayNumber,
  type ChartDataType,
  type IBlockBox,
  type TBlockDragDirection,
  type TGanttViews,
} from '@bos/pm-core';
import { kathmanduDateString } from '@bos/locale';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import type {
  MilestoneDto,
  PmCapabilities,
  PmStateDto,
  PmTeamMember,
  PmWorkItemDto,
} from './pm-types';
import { formatWorkItemKey } from './pm-view-model';
import styles from './pm-gantt-view.module.css';

interface GanttProps {
  projectCode: string;
  states: readonly PmStateDto[];
  items: readonly PmWorkItemDto[];
  milestones: readonly MilestoneDto[];
  team: readonly PmTeamMember[];
  capabilities: PmCapabilities;
  readonlyReason?: string | null;
  initialAnchorDate?: string;
  onSelectItem: (item: PmWorkItemDto) => void;
  onUpdateItemDates: (
    item: PmWorkItemDto,
    startDate: string | null,
    targetDate: string | null,
  ) => Promise<void> | void;
}

function chartTicks(chart: ChartDataType, left: number, width: number) {
  const ticks = [];
  const start = toDayNumber(chart.data.startDate);
  const end = toDayNumber(chart.data.endDate);
  const dayWidth = chart.data.dayWidth;
  const firstVisible = Math.min(end, start + Math.floor(Math.max(0, left) / dayWidth));
  const lastVisible = Math.min(end, firstVisible + Math.ceil(width / dayWidth));
  let first = firstVisible;
  if (chart.key === 'quarter') first -= calendarDateFromDayNumber(first).day - 1;
  if (chart.key === 'month') first -= weekdayOfDayNumber(first);
  first = Math.max(start, first);
  for (let day = first; day <= lastVisible;) {
    const parts = calendarDateFromDayNumber(day);
    const label = monthData(parts.month - 1).abbreviation;
    const days =
      chart.key === 'quarter'
        ? daysInMonth(parts.year, parts.month) - parts.day + 1
        : chart.key === 'week'
          ? 1
          : 7 - weekdayOfDayNumber(day);
    const count = Math.min(days, end - day + 1);
    ticks.push(
      <span
        key={day}
        style={{
          width: count * dayWidth,
          marginLeft: day === first ? (day - start) * dayWidth : 0,
        }}
      >
        {chart.key === 'quarter' ? `${label} ${parts.year}` : `${label} ${parts.day}`}
      </span>,
    );
    if (days > MAX_DAY_NUMBER - day) break;
    day += days;
  }
  return ticks;
}

interface Gesture {
  pointerId: number;
  direction: TBlockDragDirection;
  initial: IBlockBox & { offsetX: number };
  previous: IBlockBox;
}

function ItemTrack({
  chart,
  item,
  color,
  editable,
  update,
}: {
  chart: ChartDataType;
  item: PmWorkItemDto;
  color: string | undefined;
  editable: boolean;
  update: GanttProps['onUpdateItemDates'];
}) {
  const track = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<IBlockBox | null>(null);
  const stored = getItemPositionWidth(chart, {
    start_date: item.startDate ?? undefined,
    target_date: item.targetDate ?? undefined,
  });
  const dayWidth = chart.data.dayWidth;
  function x(clientX: number) {
    return clientX - track.current!.getBoundingClientRect().left;
  }
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!editable || !stored || !event.isPrimary || event.button !== 0) return;
    const edge = event.target instanceof HTMLElement ? event.target.dataset.edge : undefined;
    const direction = edge === 'left' || edge === 'right' ? edge : 'move';
    gesture.current = {
      direction,
      pointerId: event.pointerId,
      initial: { ...stored, offsetX: x(event.clientX) - stored.marginLeft },
      previous: stored,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function position(event: PointerEvent<HTMLDivElement>, g: Gesture) {
    const { direction, initial } = g;
    // Measure edge motion from the grab point, including handles on very short bars.
    const displacement = x(event.clientX) - initial.offsetX - initial.marginLeft;
    const mouseX =
      direction === 'move'
        ? x(event.clientX)
        : initial.marginLeft + displacement + (direction === 'right' ? initial.width : 0);
    return (
      getBlockBoxDuringDrag({
        direction,
        initial,
        previous: g.previous,
        mouseX,
        dayWidth,
        hasStartDate: item.startDate !== null,
        hasTargetDate: item.targetDate !== null,
      }) ?? g.previous
    );
  }
  function clear() {
    gesture.current = null;
    setPreview(null);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const box = position(event, g);
    clear();
    const { deltaLeft, deltaWidth } = getBlockDragDelta(box, g.initial, dayWidth);
    if (!editable || (!deltaLeft && !deltaWidth)) return;
    const shift = (date: string, pixels: number) =>
      formatDayNumber(addDays(toDayNumber(date), pixels / dayWidth));
    const fromChart = (pixels: number) => shift(chart.data.startDate, pixels);
    const start = item.startDate
      ? shift(item.startDate, deltaLeft)
      : g.direction === 'left'
        ? fromChart(box.marginLeft)
        : null;
    const target = item.targetDate
      ? shift(item.targetDate, deltaLeft + deltaWidth)
      : g.direction === 'right'
        ? fromChart(box.marginLeft + box.width - dayWidth)
        : null;
    void update(item, start, target);
  }
  const box = preview ?? stored;
  return (
    <div ref={track} className={styles.track}>
      {box ? (
        <div
          className={styles.bar}
          data-editable={editable}
          aria-label={item.name}
          style={{ left: box.marginLeft, width: box.width, backgroundColor: color }}
          onPointerDown={begin}
          onPointerMove={(event) => {
            const g = gesture.current;
            if (g && g.pointerId === event.pointerId) {
              g.previous = position(event, g);
              setPreview(g.previous);
            }
          }}
          onPointerUp={finish}
          onLostPointerCapture={clear}
          onPointerCancel={clear}
        >
          {editable && (
            <>
              <span className={styles.handle} data-edge="left" />
              <span className={styles.handle} data-edge="right" />
            </>
          )}
        </div>
      ) : (
        editable && (
          <button
            type="button"
            className={styles.add}
            aria-label={`Schedule ${item.name}`}
            onClick={(event) => {
              const clickX =
                event.detail === 0
                  ? getPositionFromDate(chart, chart.data.currentDate, 0)
                  : x(event.clientX);
              const dates = getAddBlockDates(chart, clickX, chart.key);
              void update(item, dates.start_date, dates.target_date);
            }}
          />
        )
      )}
    </div>
  );
}

export function PmGanttView({
  projectCode,
  states,
  items,
  milestones,
  capabilities,
  readonlyReason,
  initialAnchorDate,
  onSelectItem,
  onUpdateItemDates,
}: GanttProps) {
  const today = kathmanduDateString(new Date());
  const [anchor, setAnchor] = useState(initialAnchorDate ?? today);
  const [zoom, setZoom] = useState<TGanttViews>('month');
  const [error, setError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 0 });
  const editable = capabilities.projectEditable && capabilities.canWriteWorkItems;
  const chart = useMemo(() => {
    const seed = currentViewDataWithView(anchor, zoom)!;
    const { state } = ganttViews[zoom].generateChart(seed, null, { today });
    let { startDate, endDate } = state.data;
    function include(date: string | null) {
      if (date && date < startDate) startDate = date;
      if (date && date > endDate) endDate = date;
    }
    for (const item of items) {
      include(item.startDate);
      include(item.targetDate);
    }
    for (const milestone of milestones) include(milestone.dueDate);
    return { ...state, data: { ...state.data, startDate, endDate } };
  }, [anchor, zoom, today, items, milestones]);
  const ticks = useMemo(() => chartTicks(chart, viewport.left, viewport.width), [chart, viewport]);
  const width = getScrollWidth(chart.data.startDate, chart.data.endDate, chart.data.dayWidth);
  const anchorX = getPositionFromDate(chart, anchor, chart.data.dayWidth / 2);
  const measure = useCallback(() => {
    const pane = scroll.current;
    if (pane) setViewport({ left: pane.scrollLeft, width: pane.clientWidth });
  }, []);
  const center = useCallback(() => {
    const pane = scroll.current;
    if (pane) pane.scrollLeft = anchorX - pane.clientWidth / 2;
    measure();
  }, [anchorX, measure]);
  useLayoutEffect(center, [center]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    if (!pane || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [measure]);
  async function update(item: PmWorkItemDto, start: string | null, target: string | null) {
    if (!editable) return;
    setError('');
    try {
      await onUpdateItemDates(item, start, target);
    } catch {
      setError('Could not update the work item dates. Try again.');
    }
  }
  return (
    <section className={styles.view} aria-label="Timeline">
      <div className={styles.toolbar}>
        <strong>Timeline</strong>
        <div role="group" aria-label="Timeline zoom">
          {(['week', 'month', 'quarter'] as const).map((mode) => (
            <Button
              key={mode}
              size="small"
              variant={zoom === mode ? 'secondary' : 'ghost'}
              aria-pressed={zoom === mode}
              onClick={() => setZoom(mode)}
            >
              {mode[0]!.toUpperCase() + mode.slice(1)}
            </Button>
          ))}
        </div>
        <Button
          size="small"
          variant="tertiary"
          onClick={() => {
            const date = kathmanduDateString(new Date());
            if (anchor === date) center();
            else setAnchor(date);
          }}
        >
          Today
        </Button>
        {!editable && (
          <Tooltip content={readonlyReason || 'You can view work items in this project.'}>
            <span className={styles.cue} tabIndex={0}>
              Read-only
            </span>
          </Tooltip>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className={styles.panes}>
        <div className={styles.sidebar}>
          <div className={styles.heading}>Work item</div>
          {items.map((item) => {
            const state = states.find((s) => s.id === item.stateId);
            return (
              <button
                key={item.id}
                type="button"
                className={styles.item}
                onClick={() => onSelectItem(item)}
              >
                <span className={styles.key}>
                  <span
                    className={styles.dot}
                    role="img"
                    aria-label={state?.name ?? 'Unknown state'}
                    style={{ backgroundColor: state?.color }}
                  />
                  {formatWorkItemKey(projectCode, item.sequenceId)}
                </span>
                <span className={styles.name}>{item.name}</span>
                <span className={styles.date}>
                  {item.startDate && item.targetDate
                    ? `${item.startDate} – ${item.targetDate}`
                    : item.startDate
                      ? `Starts ${item.startDate}`
                      : item.targetDate
                        ? `Due ${item.targetDate}`
                        : 'Unscheduled'}
                </span>
              </button>
            );
          })}
        </div>
        <div
          className={styles.scroll}
          ref={scroll}
          onScroll={measure}
          role="region"
          aria-label="Timeline dates"
          tabIndex={0}
        >
          <div
            className={styles.canvas}
            style={{ width, backgroundSize: `${chart.data.dayWidth}px 100%` }}
          >
            <div className={styles.ticks}>{ticks}</div>
            {items.map((item) => (
              <ItemTrack
                key={`${zoom}-${chart.data.startDate}-${item.id}`}
                chart={chart}
                item={item}
                editable={editable}
                color={states.find((s) => s.id === item.stateId)?.color}
                update={update}
              />
            ))}
            {milestones.map(
              (m) =>
                m.dueDate && (
                  <div
                    key={m.id}
                    className={styles.marker}
                    style={{ left: getPositionFromDate(chart, m.dueDate, chart.data.dayWidth / 2) }}
                  >
                    <Tooltip content={`${m.title} · ${m.dueDate}`}>
                      <span tabIndex={0} aria-label={`${m.title}, due ${m.dueDate}`}>
                        ◆
                      </span>
                    </Tooltip>
                  </div>
                ),
            )}
          </div>
        </div>
      </div>
      {!items.length && <span className={styles.cue}>No work items</span>}
    </section>
  );
}
