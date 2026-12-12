'use client';

import { useMemo, useState } from 'react';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Icon } from '@/components/ui/icon';
import { Select } from '@/components/ui/select';
import { Tooltip } from '@/components/ui/tooltip';
import type {
  MilestoneDto,
  PmCapabilities,
  PmCycleDto,
  PmDisplayProperties,
  PmFilterState,
  PmLabelDto,
  PmStateDto,
  PmTeamMember,
  PmWorkItemDto,
} from './pm-types';
import {
  canProgressWorkItem,
  formatWorkItemKey,
  CREATE_PERMISSION_REASON,
  priorityLabel,
  priorityTone,
  stateGroupLabel,
} from './pm-view-model';
import styles from './pm-list-view.module.css';

export interface PmViewProps {
  projectCode: string;
  states: readonly PmStateDto[];
  items: readonly PmWorkItemDto[];
  team: readonly PmTeamMember[];
  labels: readonly PmLabelDto[];
  cycles: readonly PmCycleDto[];
  milestones: readonly MilestoneDto[];
  displayProperties: PmDisplayProperties;
  capabilities: PmCapabilities;
  readonlyReason?: string | null;
  onSelectItem: (item: PmWorkItemDto) => void;
}

type QuickAdd = (stateId: string, name: string) => void | Promise<void>;
export interface GroupedViewProps extends PmViewProps {
  onQuickAdd: QuickAdd;
}

export function useViewData({ states, items, team, labels, cycles, milestones }: PmViewProps) {
  const records = useMemo(
    () => ({
      states: [...states].sort((a, b) => a.sequence - b.sequence),
      members: new Map(team.map((m) => [m.userId, m.displayName])),
      labels: new Map(labels.map((l) => [l.id, l])),
      cycles: new Map(cycles.map((c) => [c.id, c.name])),
      milestones: new Map(milestones.map((m) => [m.id, m.title])),
    }),
    [states, team, labels, cycles, milestones],
  );
  const groups = useMemo(() => {
    const children = new Map<string, number>();
    const columns = new Map<string, PmWorkItemDto[]>();
    for (const item of items) {
      if (item.parentId) children.set(item.parentId, (children.get(item.parentId) ?? 0) + 1);
      const group = columns.get(item.stateId);
      if (group) group.push(item);
      else columns.set(item.stateId, [item]);
    }
    return { children, columns };
  }, [items]);
  return useMemo(() => ({ ...records, ...groups }), [records, groups]);
}

type ViewData = ReturnType<typeof useViewData>;
export function Assignees({ item, data }: { item: PmWorkItemDto; data: ViewData }) {
  return item.assigneeUserIds.map((id) => {
    const name = data.members.get(id) ?? 'Unknown member';
    return (
      <span key={id} className={styles.person}>
        <Avatar name={name} seedId={id} size="small" shape="circle" />
        {name}
      </span>
    );
  });
}

export function LabelChips({ item, data }: { item: PmWorkItemDto; data: ViewData }) {
  return item.labelIds.map((id) => {
    const label = data.labels.get(id);
    return (
      label && (
        <Badge key={id}>
          <StateDot color={label.color} /> {label.name}
        </Badge>
      )
    );
  });
}

export function StateDot({ color }: { color: string }) {
  return <span aria-hidden="true" className={styles.dot} style={{ backgroundColor: color }} />;
}

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
export function ItemDate({ value }: { value: string }) {
  return <time dateTime={value}>{dateFormat.format(new Date(value + 'T00:00:00Z'))}</time>;
}

export function ItemDetails({
  item,
  data,
  displayProperties: show,
}: Pick<PmViewProps, 'displayProperties'> & { item: PmWorkItemDto; data: ViewData }) {
  const count = data.children.get(item.id);
  return (
    <div className={styles.details}>
      {show.priority && (
        <Badge tone={priorityTone(item.priority)}>{priorityLabel(item.priority)}</Badge>
      )}
      {show.assignees && <Assignees item={item} data={data} />}
      {show.labels && <LabelChips item={item} data={data} />}
      {show.startDate && item.startDate && (
        <span>
          Starts <ItemDate value={item.startDate} />
        </span>
      )}
      {show.targetDate && item.targetDate && (
        <span>
          Due <ItemDate value={item.targetDate} />
        </span>
      )}
      {show.milestone && item.milestoneId && data.milestones.has(item.milestoneId) && (
        <Badge>Milestone · {data.milestones.get(item.milestoneId)}</Badge>
      )}
      {show.cycle && item.cycleId && data.cycles.has(item.cycleId) && (
        <Badge>Cycle · {data.cycles.get(item.cycleId)}</Badge>
      )}
      {item.estimateHours !== null && <span>{item.estimateHours} h</span>}
      {count && (
        <span>
          {count} {count === 1 ? 'sub-item' : 'sub-items'}
        </span>
      )}
    </div>
  );
}

export function QuickAddRow({
  state,
  capabilities,
  readonlyReason,
  onQuickAdd,
}: Pick<GroupedViewProps, 'capabilities' | 'readonlyReason' | 'onQuickAdd'> & {
  state: PmStateDto;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const allowed = capabilities.canWriteWorkItems && capabilities.projectEditable;
  async function submit() {
    if (pending || !name.trim()) return;
    setPending(true);
    setError(false);
    try {
      await onQuickAdd(state.id, name.trim());
      setName('');
      setOpen(false);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  if (!allowed || !open)
    return (
      <Tooltip content={allowed ? null : (readonlyReason ?? CREATE_PERMISSION_REASON)}>
        <Button
          size="small"
          variant="ghost"
          aria-disabled={!allowed}
          className={styles.add}
          onClick={() => {
            if (allowed) setOpen(true);
          }}
        >
          <Icon name="plus" size={16} /> Add item
        </Button>
      </Tooltip>
    );
  return (
    <form
      noValidate
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <input
        autoFocus
        aria-label={`New item in ${state.name}`}
        placeholder="Item name"
        maxLength={500}
        value={name}
        disabled={pending}
        onChange={(event) => setName(event.target.value)}
      />
      <Button size="small" type="submit" disabled={pending || !name.trim()}>
        Add
      </Button>
      <Button
        size="small"
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setName('');
          setOpen(false);
          setError(false);
        }}
      >
        Cancel
      </Button>
      {error && <span role="alert">Could not add the item. Try again.</span>}
    </form>
  );
}

interface ListGroup {
  id: string;
  name: string;
  items: readonly PmWorkItemDto[];
  state?: PmStateDto;
}

function listGroups(
  items: readonly PmWorkItemDto[],
  data: ViewData,
  groupBy: PmFilterState['groupBy'],
): ListGroup[] {
  if (groupBy === null) return [{ id: '', name: '', items }];
  if (groupBy === 'state') {
    return data.states.map((state) => ({
      id: state.id,
      name: state.name,
      items: data.columns.get(state.id) ?? [],
      state,
    }));
  }
  const states = new Map(data.states.map((state) => [state.id, state.group]));
  const groups = new Map<string, { id: string; name: string; items: PmWorkItemDto[] }>();
  for (const item of items) {
    function add(key: string, name: string) {
      const id = groupBy + ':' + key;
      const group = groups.get(id);
      if (group) group.items.push(item);
      else groups.set(id, { id, name, items: [item] });
    }
    switch (groupBy) {
      case 'priority':
        add(item.priority, priorityLabel(item.priority));
        break;
      case 'state_group': {
        const group = states.get(item.stateId);
        add(group ?? '', group ? stateGroupLabel(group) : 'Unknown state group');
        break;
      }
      case 'cycle':
        add(
          item.cycleId ?? '',
          item.cycleId ? (data.cycles.get(item.cycleId) ?? 'Unknown cycle') : 'No cycle',
        );
        break;
      case 'assignees':
        if (!item.assigneeUserIds.length) add('', 'Unassigned');
        for (const id of item.assigneeUserIds) add(id, data.members.get(id) ?? 'Unknown member');
        break;
      case 'labels':
        if (!item.labelIds.length) add('', 'No labels');
        for (const id of item.labelIds) add(id, data.labels.get(id)?.name ?? 'Unknown label');
        break;
    }
  }
  return [...groups.values()];
}

interface ListProps extends GroupedViewProps {
  groupBy?: PmFilterState['groupBy'];
  onMoveItem?: (
    item: PmWorkItemDto,
    targetStateId: string,
    sortOrder: number,
  ) => Promise<void> | void;
  onUpdateState?: (item: PmWorkItemDto, stateId: string) => Promise<void> | void;
}

export function PmListView(props: ListProps) {
  const data = useViewData(props);
  const { groupBy = 'state' } = props;
  const groups = useMemo(
    () => listGroups(props.items, data, groupBy),
    [props.items, data, groupBy],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState(false);
  async function updateState(item: PmWorkItemDto, stateId: string) {
    setError(false);
    try {
      await props.onUpdateState?.(item, stateId);
    } catch {
      setError(true);
    }
  }
  if (!data.states.length) return <EmptyState title="No project states" />;
  return (
    <div className={styles.list}>
      {error && <span role="alert">Could not update the state. Try again.</span>}
      {groups.map(({ id, name, state, items }) => {
        const expanded = !collapsed.has(id);
        return (
          <section key={id} className={styles.group}>
            {groupBy !== null && (
              <h3>
                <button
                  type="button"
                  className={styles.heading}
                  aria-expanded={expanded}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                >
                  <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={16} />
                  {state && <StateDot color={state.color} />}
                  {name}
                  <Badge>{items.length}</Badge>
                </button>
              </h3>
            )}
            {expanded && (
              <>
                {items.map((item) => (
                  <div key={item.id} className={styles.row}>
                    {props.displayProperties.key && (
                      <code>{formatWorkItemKey(props.projectCode, item.sequenceId)}</code>
                    )}
                    <button
                      type="button"
                      className={styles.title}
                      onClick={() => props.onSelectItem(item)}
                    >
                      {item.name}
                    </button>
                    <ItemDetails
                      item={item}
                      data={data}
                      displayProperties={props.displayProperties}
                    />
                    {props.displayProperties.state &&
                      props.onUpdateState &&
                      canProgressWorkItem(props.capabilities, item) && (
                        <Select
                          aria-label={`State for ${item.name}`}
                          value={item.stateId}
                          options={data.states.map((s) => ({ value: s.id, label: s.name }))}
                          onChange={(e) => void updateState(item, e.target.value)}
                        />
                      )}
                  </div>
                ))}
                {state && <QuickAddRow {...props} state={state} />}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
