import { PM_PRIORITIES, PmDisplayFiltersSchema } from '@bos/contracts';
import {
  createConditionNode,
  createAndGroupNode,
  serializeFilterExpression,
  deserializeFilterExpression,
  WORK_ITEM_FILTER_SCHEMA,
  COLLECTION_OPERATOR,
  COMPARISON_OPERATOR,
  getSortOrderForDrop,
  sortOrderAfter,
  SORT_ORDER_STEP,
  dayNumberFromCalendarDate,
  daysInMonth,
  weekdayOfDayNumber,
  formatDayNumber,
  isValidDayNumber,
  type TFilterExpression,
  type TWorkItemFilterProperty,
} from '@bos/pm-core';
import type {
  PmCapabilities,
  PmDisplayProperties,
  PmFilterState,
  PmSavedViewDto,
  PmPriority,
  PmStateDto,
  ProjectDto,
  PmWorkItemDto,
} from './pm-types';

export function canProgressWorkItem(
  capabilities: PmCapabilities,
  item: Pick<PmWorkItemDto, 'assigneeUserIds'>,
): boolean {
  if (!capabilities.projectEditable || !capabilities.canProgressWorkItems) return false;
  return (
    capabilities.canWriteWorkItems ||
    capabilities.isProjectManager ||
    item.assigneeUserIds.includes(capabilities.currentUserId)
  );
}

export function canUploadToWorkItem(
  capabilities: PmCapabilities,
  item: Pick<PmWorkItemDto, 'assigneeUserIds'>,
): boolean {
  if (!capabilities.projectEditable) return false;
  switch (capabilities.workItemUploads) {
    case 'every_item':
      return true;
    case 'own_items':
      return (
        capabilities.isProjectManager || item.assigneeUserIds.includes(capabilities.currentUserId)
      );
    case 'none':
      return false;
  }
}

export const DEFAULT_DISPLAY_PROPERTIES: PmDisplayProperties = {
  key: true,
  state: true,
  priority: true,
  assignees: true,
  labels: true,
  cycle: false,
  milestone: false,
  startDate: false,
  targetDate: true,
};

export const DEFAULT_FILTER_STATE: PmFilterState = {
  query: '',
  layout: 'kanban',
  groupBy: 'state',
  orderBy: 'sort_order',
  showSubItems: true,
  filters: {},
  displayProperties: DEFAULT_DISPLAY_PROPERTIES,
};

type ViewFilters = PmSavedViewDto['filters'];
const properties = {
  state: 'state_id',
  state_group: 'state_group',
  priority: 'priority',
  assignees: 'assignee_id',
  labels: 'label_id',
  cycle: 'cycle_id',
  milestone: 'module_id',
  start_date: 'start_date',
  target_date: 'target_date',
} as const satisfies Record<keyof ViewFilters, TWorkItemFilterProperty>;
const keys = Object.keys(properties) as (keyof ViewFilters)[];
const isRange = (key: keyof ViewFilters) => key === 'target_date' || key === 'start_date';

export function filterStateToViewFilters(state: PmFilterState): ViewFilters {
  const filters: ViewFilters = {};
  for (const key of keys) {
    const values = state.filters[key];
    if (values?.length) filters[key] = isRange(key) ? [...values] : [...new Set(values)];
  }
  return filters;
}

export function filterStateToRichExpression(state: PmFilterState) {
  const nodes: TFilterExpression<TWorkItemFilterProperty>[] = [];
  const filters = filterStateToViewFilters(state);
  for (const key of keys) {
    const value = filters[key];
    if (value)
      nodes.push(
        createConditionNode(
          {
            property: properties[key],
            value,
            operator: isRange(key) ? COMPARISON_OPERATOR.RANGE : COLLECTION_OPERATOR.IN,
          },
          { generateId: () => key },
        ),
      );
  }
  return nodes.length ? createAndGroupNode(nodes, { generateId: () => 'filters' }) : null;
}

export function serializePmFilters(state: PmFilterState) {
  const expression = filterStateToRichExpression(state);
  return expression
    ? serializeFilterExpression(expression, { schema: WORK_ITEM_FILTER_SCHEMA })
    : undefined;
}

export function applySavedViewToFilterState(
  view: PmSavedViewDto,
  current: PmFilterState,
): PmFilterState {
  return { ...current, ...view.displayFilters, query: '', filters: structuredClone(view.filters) };
}

function readFilters(encoded: string | null): ViewFilters {
  if (!encoded) return {};
  const filters: ViewFilters = {};
  function visit(node: TFilterExpression<TWorkItemFilterProperty>): boolean {
    if (node.type === 'group') return node.children.every(visit);
    const key = keys.find((k) => properties[k] === node.property);
    if (
      !key ||
      filters[key] ||
      node.operator !== (isRange(key) ? COMPARISON_OPERATOR.RANGE : COLLECTION_OPERATOR.IN)
    )
      return false;
    const values = node.value;
    if (!Array.isArray(values) || !values.every((v): v is string => typeof v === 'string'))
      return false;
    filters[key] = [...values];
    return true;
  }
  try {
    const root = deserializeFilterExpression(encoded, { schema: WORK_ITEM_FILTER_SCHEMA });
    return root && visit(root) ? filters : {};
  } catch {
    return {};
  }
}

export function parsePmFilterSearchParams(params: URLSearchParams): PmFilterState {
  const state = {
    ...DEFAULT_FILTER_STATE,
    filters: readFilters(params.get('filters')),
    query: params.get('q') ?? '',
    displayProperties: { ...DEFAULT_DISPLAY_PROPERTIES },
  };
  for (const key of ['cycle', 'milestone'] as const) {
    const values = params
      .getAll(key)
      .map((value) => value.trim())
      .filter(Boolean);
    if (values.length)
      state.filters[key] = [...new Set([...(state.filters[key] ?? []), ...values])];
  }
  const { layout, orderBy, groupBy } = PmDisplayFiltersSchema.shape;
  state.layout = layout.safeParse(params.get('layout')).data ?? state.layout;
  state.orderBy = orderBy.safeParse(params.get('orderBy')).data ?? state.orderBy;
  if (params.has('groupBy')) {
    const parsed = groupBy.safeParse(params.get('groupBy') || null);
    if (parsed.success) state.groupBy = parsed.data;
  }
  state.showSubItems = params.get('showSubItems') !== 'false';
  if (params.has('properties')) {
    const visible = new Set(params.get('properties')?.split(','));
    for (const key of Object.keys(state.displayProperties) as (keyof PmDisplayProperties)[])
      state.displayProperties[key] = visible.has(key);
  }
  return state;
}

export function toPmFilterSearchParams(state: PmFilterState) {
  const params = new URLSearchParams();
  const filters = serializePmFilters(state);
  if (filters) params.set('filters', filters);
  if (state.query) params.set('q', state.query);
  if (state.layout !== DEFAULT_FILTER_STATE.layout) params.set('layout', state.layout);
  if (state.orderBy !== DEFAULT_FILTER_STATE.orderBy) params.set('orderBy', state.orderBy);
  if (state.groupBy !== DEFAULT_FILTER_STATE.groupBy) params.set('groupBy', state.groupBy ?? '');
  if (!state.showSubItems) params.set('showSubItems', 'false');
  const props = Object.keys(DEFAULT_DISPLAY_PROPERTIES) as (keyof PmDisplayProperties)[];
  if (props.some((k) => state.displayProperties[k] !== DEFAULT_DISPLAY_PROPERTIES[k]))
    params.set('properties', props.filter((k) => state.displayProperties[k]).join(','));
  return params;
}

export const formatWorkItemKey = (projectCode: string, sequenceId: number) =>
  `${projectCode}-${sequenceId}`;
export function matchesSearchQuery(
  item: Pick<PmWorkItemDto, 'name' | 'sequenceId'>,
  projectCode: string,
  query: string,
) {
  const text = `${formatWorkItemKey(projectCode, item.sequenceId)} ${item.name}`.toLowerCase();
  const needle = query.trim().toLowerCase();
  if (text.includes(needle)) return true;
  const words = text.split(/[^\p{L}\p{N}]+/u);
  return needle.split(/\s+/).every((token) =>
    words.some((word) => {
      let i = 0;
      for (const char of word) if (char === token[i]) i++;
      return i === token.length;
    }),
  );
}

export function sortWorkItems(items: readonly PmWorkItemDto[], orderBy: PmFilterState['orderBy']) {
  return [...items].sort((a, b) => {
    switch (orderBy) {
      case '-created_at':
        return b.sequenceId - a.sequenceId;
      case '-updated_at':
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      case 'priority':
        return PM_PRIORITIES.indexOf(a.priority) - PM_PRIORITIES.indexOf(b.priority);
      case 'start_date':
      case 'target_date': {
        const field = orderBy === 'start_date' ? 'startDate' : 'targetDate';
        const left = a[field] ?? '~',
          right = b[field] ?? '~';
        return left < right ? -1 : left > right ? 1 : 0;
      }
      case 'sort_order':
        return a.sortOrder - b.sortOrder || a.sequenceId - b.sequenceId;
    }
  });
}

/**
 * Where a Kanban drop puts a card. `sortOrder` also orders the optimistic preview. A drop below the last card asks
 * for the end of the column (`position: 'end'`): past Number.MAX_SAFE_INTEGER there is no order to post, and the
 * last card's own order would put the card above it (a tie inserts before).
 */
export interface KanbanDrop {
  sortOrder: number;
  position?: 'end';
}

export function computeKanbanDropOrder(
  columnItems: readonly Pick<PmWorkItemDto, 'id' | 'sortOrder'>[],
  draggedId: string,
  targetId: string | null,
  edge: 'top' | 'bottom' | null,
): KanbanDrop | undefined {
  if (targetId === draggedId) return undefined;
  const column = columnItems.filter((item) => item.id !== draggedId);
  const orders = new Map(column.map((item) => [item.id, item.sortOrder]));
  const index =
    targetId === null
      ? edge === 'top'
        ? 0
        : column.length
      : column.findIndex((item) => item.id === targetId);
  if (index < 0) return undefined;
  const insertion = targetId !== null && edge === 'bottom' ? index + 1 : index;
  const next = column[insertion];
  if (!next) {
    const last = column.at(-1);
    const after = last && sortOrderAfter(last.sortOrder, SORT_ORDER_STEP);
    const sortOrder = after?.ok ? after.sortOrder : (last?.sortOrder ?? SORT_ORDER_STEP);
    return { sortOrder, position: 'end' };
  }
  const result = getSortOrderForDrop({
    destinationIds: [...orders.keys()],
    destinationId: targetId ?? undefined,
    getSortOrder: (id) => orders.get(id),
    canAddBelow: edge === 'bottom',
    shouldAddAtTop: edge === 'top',
  });
  if (result?.ok && result.sortOrder > 0) return { sortOrder: result.sortOrder };
  if (result?.ok) return { sortOrder: next.sortOrder / 2 || next.sortOrder };
  if (result && !result.ok && result.reason === 'rebalance-required') {
    return { sortOrder: next.sortOrder };
  }
  return undefined;
}

function calendarDays(first: number, count: number) {
  return Array.from({ length: count }, (_, i) => first + i)
    .filter(isValidDayNumber)
    .map((dayNumber) => ({ dayNumber, date: formatDayNumber(dayNumber) }));
}
export function buildCalendarWeekGrid(anchorDayNumber: number) {
  return calendarDays(anchorDayNumber - weekdayOfDayNumber(anchorDayNumber), 7);
}
export function buildCalendarMonthGrid(year: number, month: number) {
  const first = dayNumberFromCalendarDate({ year, month, day: 1 });
  const offset = weekdayOfDayNumber(first);
  const length = Math.ceil((offset + daysInMonth(year, month)) / 7) * 7;
  return calendarDays(first - offset, length);
}

export const priorityLabel = (priority: PmPriority) =>
  priority === 'none' ? 'No priority' : priority[0]!.toUpperCase() + priority.slice(1);
export const priorityTone = (priority: PmPriority) =>
  ({ urgent: 'error', high: 'warning', medium: 'info', low: 'neutral', none: 'neutral' })[
    priority
  ] as 'error' | 'warning' | 'info' | 'neutral';
export const stateGroupLabel = (group: PmStateDto['group']) =>
  ({
    backlog: 'Backlog',
    unstarted: 'Unstarted',
    started: 'Started',
    completed: 'Completed',
    cancelled: 'Cancelled',
  })[group];
export const isProjectEditable = (status: ProjectDto['status']) =>
  status !== 'completed' && status !== 'cancelled';
export const readonlyProjectReason = (status: ProjectDto['status']) =>
  isProjectEditable(status) ? null : `This project is ${status} and is read-only.`;
export const PM_ONLY_ASSIGN_REASON = 'Only the project manager can assign work items.';
export const PM_ONLY_CREATE_REASON = 'Only the project manager can create work items.';
