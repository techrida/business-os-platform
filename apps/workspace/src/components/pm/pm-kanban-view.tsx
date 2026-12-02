'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  draggable,
  dropTargetForElements,
  monitorForElements,
} from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import {
  attachClosestEdge,
  extractClosestEdge,
} from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge';
import { autoScrollForElements } from '@atlaskit/pragmatic-drag-and-drop-auto-scroll/element';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import {
  ItemDetails,
  QuickAddRow,
  StateDot,
  useViewData,
  type GroupedViewProps,
} from './pm-list-view';
import type { PmFilterState, PmWorkItemDto, PmStateDto } from './pm-types';
import { computeKanbanDropOrder, formatWorkItemKey, sortWorkItems } from './pm-view-model';
import styles from './pm-kanban-view.module.css';

type Edge = 'top' | 'bottom' | null;
interface KanbanProps extends GroupedViewProps {
  orderBy?: PmFilterState['orderBy'];
  onMoveItem: (
    item: PmWorkItemDto,
    targetStateId: string,
    sortOrder: number,
  ) => Promise<void> | void;
}

export function resolveKanbanDrop(
  items: readonly PmWorkItemDto[],
  states: readonly PmStateDto[],
  sourceId: string,
  targetStateId: string,
  targetItemId: string | null,
  edge: Edge,
  orderBy: PmFilterState['orderBy'] = 'sort_order',
) {
  const item = items.find((entry) => entry.id === sourceId);
  if (!item || !states.some((state) => state.id === targetStateId)) return undefined;
  const manualOrder = orderBy === 'sort_order';
  if (!manualOrder && item.stateId === targetStateId) return undefined;
  const column = sortWorkItems(
    items.filter((entry) => entry.stateId === targetStateId),
    'sort_order',
  );
  const sortOrder = computeKanbanDropOrder(
    column,
    sourceId,
    manualOrder ? targetItemId : null,
    manualOrder ? edge : 'bottom',
  );
  return sortOrder === undefined ? undefined : { item, targetStateId, sortOrder };
}

interface BoardContext {
  boardId: string;
  writable: boolean;
  manualOrder: boolean;
  data: ReturnType<typeof useViewData>;
  props: KanbanProps;
  move: (sourceId: string, stateId: string, targetId: string | null, edge: Edge) => void;
}

function Card({ item, board }: { item: PmWorkItemDto; board: BoardContext }) {
  const ref = useRef<HTMLElement>(null);
  const [edge, setEdge] = useState<Edge>(null);
  const { boardId, writable, manualOrder, props, data } = board;
  useEffect(() => {
    const element = ref.current;
    if (!element || !writable) return;
    const stopDrag = draggable({
      element,
      getInitialData: () => ({ boardId, itemId: item.id, stateId: item.stateId }),
    });
    if (!manualOrder) return stopDrag;
    const stopTarget = dropTargetForElements({
      element,
      canDrop: ({ source }) => source.data.boardId === boardId,
      getData: ({ input }) =>
        attachClosestEdge(
          { boardId, stateId: item.stateId, itemId: item.id },
          { element, input, allowedEdges: ['top', 'bottom'] },
        ),
      onDrag: ({ self, source }) => {
        const side = extractClosestEdge(self.data);
        setEdge(
          source.data.itemId !== item.id && (side === 'top' || side === 'bottom') ? side : null,
        );
      },
      onDragLeave: () => setEdge(null),
      onDrop: () => setEdge(null),
    });
    return () => {
      stopTarget();
      stopDrag();
    };
  }, [boardId, writable, manualOrder, item.id, item.stateId]);
  return (
    <article ref={ref} className={styles.card} data-edge={edge} data-draggable={writable}>
      {props.displayProperties.key && (
        <code>{formatWorkItemKey(props.projectCode, item.sequenceId)}</code>
      )}
      <button className={styles.title} type="button" onClick={() => props.onSelectItem(item)}>
        {item.name}
      </button>
      <ItemDetails item={item} data={data} displayProperties={props.displayProperties} />
      {writable && data.states.length > 1 && (
        <Select
          aria-label={`Move column for ${item.name}`}
          value=""
          onChange={(e) => board.move(item.id, e.target.value, null, 'bottom')}
        >
          <option value="" disabled>
            Move column
          </option>
          {data.states
            .filter((state) => state.id !== item.stateId)
            .map((state) => (
              <option value={state.id} key={state.id}>
                {state.name}
              </option>
            ))}
        </Select>
      )}
    </article>
  );
}

function Column({ state, board }: { state: PmStateDto; board: BoardContext }) {
  const ref = useRef<HTMLElement>(null);
  const { boardId, writable, manualOrder, data, props } = board;
  useEffect(() => {
    const element = ref.current;
    if (!element || !writable) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) =>
        source.data.boardId === boardId && (manualOrder || source.data.stateId !== state.id),
      getData: () => ({ boardId, stateId: state.id }),
    });
  }, [boardId, writable, manualOrder, state.id]);
  const items = data.columns.get(state.id) ?? [];
  return (
    <section ref={ref} className={styles.column} aria-label={state.name}>
      <h3 className={styles.heading}>
        <StateDot color={state.color} />
        {state.name}
        <Badge>{items.length}</Badge>
      </h3>
      {items.map((item) => (
        <Card key={item.id} item={item} board={board} />
      ))}
      <QuickAddRow {...props} state={state} />
    </section>
  );
}

export function PmKanbanView(props: KanbanProps) {
  const ref = useRef<HTMLDivElement>(null);
  const boardId = useId();
  const data = useViewData(props);
  // Moving a card is open to the PM and the project's team (D3), the same reach as progressing an item.
  const writable = props.capabilities.projectEditable && props.capabilities.canProgressWorkItems;
  const [error, setError] = useState(false);
  const { items, states, onMoveItem, orderBy = 'sort_order' } = props;
  const move = useCallback(
    async (sourceId: string, stateId: string, targetId: string | null, edge: Edge) => {
      if (!writable) return;
      const drop = resolveKanbanDrop(items, states, sourceId, stateId, targetId, edge, orderBy);
      if (!drop) return;
      setError(false);
      try {
        await onMoveItem(drop.item, drop.targetStateId, drop.sortOrder);
      } catch {
        setError(true);
      }
    },
    [items, states, onMoveItem, writable, orderBy],
  );
  const hasStates = states.length > 0;
  useEffect(() => {
    const element = ref.current;
    if (!element || !writable || !hasStates) return;
    const stopScroll = autoScrollForElements({
      element,
      canScroll: ({ source }) => source.data.boardId === boardId,
    });
    const stopMonitor = monitorForElements({
      canMonitor: ({ source }) => source.data.boardId === boardId,
      onDrop: ({ source, location }) => {
        const target = location.current.dropTargets[0]?.data;
        if (
          !target ||
          target.boardId !== boardId ||
          typeof target.stateId !== 'string' ||
          typeof source.data.itemId !== 'string'
        )
          return;
        const side = extractClosestEdge(target);
        void move(
          source.data.itemId,
          target.stateId,
          typeof target.itemId === 'string' ? target.itemId : null,
          side === 'top' ? 'top' : 'bottom',
        );
      },
    });
    return () => {
      stopMonitor();
      stopScroll();
    };
  }, [boardId, writable, hasStates, move]);
  if (!hasStates) return <EmptyState title="No project states" />;
  const board = { boardId, writable, manualOrder: orderBy === 'sort_order', props, data, move };
  return (
    <>
      {error && <span role="alert">Could not move the item. Try again.</span>}
      <div ref={ref} className={styles.board} role="region" aria-label="Kanban board" tabIndex={0}>
        {data.states.map((state) => (
          <Column key={state.id} state={state} board={board} />
        ))}
      </div>
    </>
  );
}
