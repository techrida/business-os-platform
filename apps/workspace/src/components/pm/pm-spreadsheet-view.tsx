'use client';

import { useCallback, useMemo, useState } from 'react';
import {
  legacyCreateColumnHelper as createColumnHelper,
  getCoreRowModel,
  type LegacyColumnDef,
  getSortedRowModel,
  useLegacyTable as useReactTable,
} from '@tanstack/react-table/legacy';
import { flexRender, type SortingState } from '@tanstack/react-table';
import { PM_PRIORITIES, type UpdatePmWorkItemBody } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';
import { DatePicker } from '@/components/ui/date-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/select';
import { Table, Td, Th } from '@/components/ui/table';
import {
  Assignees,
  ItemDate,
  LabelChips,
  QuickAddRow,
  useViewData,
  type GroupedViewProps,
  type PmViewProps,
} from './pm-list-view';
import type { PmWorkItemDto } from './pm-types';
import { formatWorkItemKey, priorityLabel, priorityTone } from './pm-view-model';
import styles from './pm-spreadsheet-view.module.css';

interface SpreadsheetProps extends PmViewProps {
  onUpdateItem: (item: PmWorkItemDto, patch: Partial<UpdatePmWorkItemBody>) => Promise<void> | void;
  onQuickAdd?: GroupedViewProps['onQuickAdd'];
}

const col = createColumnHelper<PmWorkItemDto>();
const priorities = PM_PRIORITIES.map((value) => ({ value, label: priorityLabel(value) }));

function Estimate({
  item,
  save,
}: {
  item: PmWorkItemDto;
  save: (value: string | null) => Promise<boolean>;
}) {
  const [value, setValue] = useState(item.estimateHours ?? '');
  const [pending, setPending] = useState(false);
  return (
    <input
      aria-label={`Estimate hours for ${item.name}`}
      className={styles.estimate}
      type="number"
      min="0"
      max="99999.99"
      step="0.01"
      value={value}
      disabled={pending}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.reportValidity()) {
          setValue(item.estimateHours ?? '');
          return;
        }
        const hours = value === '' ? null : String(Number(value));
        if (
          hours === null
            ? item.estimateHours === null
            : item.estimateHours !== null && Number(hours) === Number(item.estimateHours)
        )
          return;
        setPending(true);
        void save(hours).then((saved) => {
          if (!saved) setValue(item.estimateHours ?? '');
          setPending(false);
        });
      }}
    />
  );
}

export function PmSpreadsheetView(props: SpreadsheetProps) {
  const {
    projectCode,
    items,
    capabilities,
    displayProperties,
    onSelectItem,
    onUpdateItem,
    onQuickAdd,
  } = props;
  const data = useViewData(props);
  const rows = useMemo(() => [...items], [items]);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [error, setError] = useState('');
  const writable = capabilities.projectEditable && capabilities.canWriteWorkItems;
  const update = useCallback(
    async (item: PmWorkItemDto, patch: Partial<UpdatePmWorkItemBody>) => {
      setError('');
      try {
        await onUpdateItem(item, patch);
        return true;
      } catch {
        setError(`Could not update “${item.name}”. Try again.`);
        return false;
      }
    },
    [onUpdateItem],
  );
  const columns = useMemo(() => {
    const stateNames = new Map(data.states.map((state) => [state.id, state.name]));
    const states = data.states.map((state) => ({ value: state.id, label: state.name }));
    const milestoneOptions = [
      { value: '', label: 'No milestone' },
      ...Array.from(data.milestones, ([value, label]) => ({ value, label })),
    ];
    const cycleOptions = [
      { value: '', label: 'No cycle' },
      ...Array.from(data.cycles, ([value, label]) => ({ value, label })),
    ];
    const dateColumn = (field: 'startDate' | 'targetDate', header: string) =>
      col.accessor(field, {
        id: field,
        header,
        cell: ({ row }) => {
          const item = row.original;
          const date = item[field];
          return writable ? (
            <DatePicker
              aria-label={`${header} for ${item.name}`}
              value={date ?? ''}
              min={field === 'targetDate' ? (item.startDate ?? undefined) : undefined}
              max={field === 'startDate' ? (item.targetDate ?? undefined) : undefined}
              onChange={(value) => {
                if (
                  value &&
                  ((field === 'startDate' && item.targetDate && value > item.targetDate) ||
                    (field === 'targetDate' && item.startDate && value < item.startDate))
                ) {
                  setError('Target date must be on or after the start date.');
                  return;
                }
                void update(item, { [field]: value || null });
              }}
            />
          ) : date ? (
            <ItemDate value={date} />
          ) : (
            '—'
          );
        },
      });
    return [
      col.accessor('sequenceId', {
        id: 'key',
        header: 'Key',
        cell: ({ getValue }) => <code>{formatWorkItemKey(projectCode, getValue())}</code>,
      }),
      col.accessor('name', {
        header: 'Title',
        cell: ({ row }) => (
          <button type="button" className={styles.title} onClick={() => onSelectItem(row.original)}>
            {row.original.name}
          </button>
        ),
      }),
      col.accessor((item) => stateNames.get(item.stateId) ?? 'Unknown state', {
        id: 'state',
        header: 'State',
        cell: ({ row, getValue }) => {
          const item = row.original;
          return capabilities.projectEditable &&
            (writable || item.assigneeUserIds.includes(capabilities.currentUserId)) ? (
            <Select
              aria-label={`State for ${item.name}`}
              options={states}
              value={item.stateId}
              onChange={(event) => void update(item, { stateId: event.target.value })}
            />
          ) : (
            <Badge>{getValue()}</Badge>
          );
        },
      }),
      col.accessor((item) => PM_PRIORITIES.indexOf(item.priority), {
        id: 'priority',
        header: 'Priority',
        cell: ({ row }) => {
          const item = row.original;
          return writable ? (
            <Select
              aria-label={`Priority for ${item.name}`}
              value={item.priority}
              options={priorities}
              onChange={(event) => {
                const priority = PM_PRIORITIES.find((p) => p === event.target.value);
                if (priority) void update(item, { priority });
              }}
            />
          ) : (
            <Badge tone={priorityTone(item.priority)}>{priorityLabel(item.priority)}</Badge>
          );
        },
      }),
      col.accessor(
        (item) =>
          item.assigneeUserIds.map((id) => data.members.get(id) ?? 'Unknown member').join(', '),
        {
          id: 'assignees',
          header: 'Assignees',
          cell: ({ row }) => (
            <button
              type="button"
              className={styles.people}
              aria-label={`Open assignees for ${row.original.name}`}
              onClick={() => onSelectItem(row.original)}
            >
              {row.original.assigneeUserIds.length ? (
                <Assignees item={row.original} data={data} />
              ) : (
                'Unassigned'
              )}
            </button>
          ),
        },
      ),
      dateColumn('startDate', 'Start date'),
      dateColumn('targetDate', 'Target date'),
      col.accessor(
        (item) => (item.estimateHours === null ? undefined : Number(item.estimateHours)),
        {
          id: 'estimate',
          header: 'Estimate (h)',
          cell: ({ row }) =>
            writable ? (
              <Estimate
                key={row.original.estimateHours}
                item={row.original}
                save={(estimateHours) => update(row.original, { estimateHours })}
              />
            ) : (
              (row.original.estimateHours ?? '—')
            ),
        },
      ),
      col.accessor((item) => data.milestones.get(item.milestoneId ?? '') ?? '', {
        id: 'milestone',
        header: 'Milestone',
        cell: ({ row, getValue }) =>
          writable ? (
            <Select
              aria-label={`Milestone for ${row.original.name}`}
              value={row.original.milestoneId ?? ''}
              options={milestoneOptions}
              onChange={(e) => void update(row.original, { milestoneId: e.target.value || null })}
            />
          ) : (
            getValue() || '—'
          ),
      }),
      col.accessor((item) => data.cycles.get(item.cycleId ?? '') ?? '', {
        id: 'cycle',
        header: 'Cycle',
        cell: ({ row, getValue }) =>
          writable ? (
            <Select
              aria-label={`Cycle for ${row.original.name}`}
              value={row.original.cycleId ?? ''}
              options={cycleOptions}
              onChange={(e) => void update(row.original, { cycleId: e.target.value || null })}
            />
          ) : (
            getValue() || '—'
          ),
      }),
      col.accessor(
        (item) =>
          item.labelIds
            .map((id) => data.labels.get(id)?.name)
            .filter(Boolean)
            .join(', '),
        {
          id: 'labels',
          header: 'Labels',
          cell: ({ row }) =>
            row.original.labelIds.length ? (
              <div className={styles.chips}>
                <LabelChips item={row.original} data={data} />
              </div>
            ) : (
              '—'
            ),
        },
      ),
    ];
  }, [
    data,
    projectCode,
    capabilities.currentUserId,
    capabilities.projectEditable,
    writable,
    onSelectItem,
    update,
  ]);
  const table = useReactTable({
    data: rows,
    columns: columns as LegacyColumnDef<PmWorkItemDto>[],
    getRowId: (item) => item.id,
    state: { sorting, columnVisibility: { ...displayProperties } },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });
  const addState = data.states.find((state) => state.isDefault) ?? data.states[0];
  return (
    <div className={styles.sheet}>
      {error && <span role="alert">{error}</span>}
      <Table className={styles.scroll ?? ''} caption="Work items">
        <thead>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const sort = header.column.getIsSorted();
                return (
                  <Th
                    key={header.id}
                    aria-sort={
                      sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : 'none'
                    }
                  >
                    <button
                      type="button"
                      className={styles.sort}
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      <span aria-hidden="true">
                        {sort === 'asc' ? '↑' : sort === 'desc' ? '↓' : '↕'}
                      </span>
                    </button>
                  </Th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <Td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</Td>
              ))}
            </tr>
          ))}
        </tbody>
      </Table>
      {!rows.length && <EmptyState title="No work items" />}
      {onQuickAdd && addState && (
        <QuickAddRow {...props} state={addState} onQuickAdd={onQuickAdd} />
      )}
    </div>
  );
}
