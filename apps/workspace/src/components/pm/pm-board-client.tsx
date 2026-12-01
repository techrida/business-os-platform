'use client';

import type { UpdatePmWorkItemBody } from '@bos/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { Tooltip } from '@/components/ui/tooltip';
import { PmCalendarView } from './pm-calendar-view';
import {
  createWorkItem,
  listWorkItems,
  moveWorkItem,
  PmClientError,
  updateWorkItem,
} from './pm-client';
import { PmCreateWorkItemDialog } from './pm-create-work-item-dialog';
import { PmFilterBar } from './pm-filter-bar';
import { PmGanttView } from './pm-gantt-view';
import { PmKanbanView } from './pm-kanban-view';
import { PmListView } from './pm-list-view';
import { PmSpreadsheetView } from './pm-spreadsheet-view';
import type { PmBoardInitialData, PmWorkItemDto } from './pm-types';
import {
  canProgressWorkItem,
  matchesSearchQuery,
  parsePmFilterSearchParams,
  PM_ONLY_CREATE_REASON,
  readonlyProjectReason,
  serializePmFilters,
  sortWorkItems,
  toPmFilterSearchParams,
} from './pm-view-model';
import { PmWorkItemDrawer } from './pm-work-item-drawer';
import styles from './pm-board-client.module.css';

type Props = { initialData: PmBoardInitialData; initialQuery: string };

function upsert(items: PmWorkItemDto[], saved: PmWorkItemDto) {
  if (!items.some((item) => item.id === saved.id)) return [...items, saved];
  return items.map((item) =>
    item.id === saved.id && item.version <= saved.version ? saved : item,
  );
}

export function PmBoardClient({ initialData: data, initialQuery }: Props) {
  const { project, capabilities } = data;
  const [items, setItems] = useState(data.workItems);
  const [views, setViews] = useState(data.views);
  const [filters, setFilters] = useState(() =>
    parsePmFilterSearchParams(new URLSearchParams(initialQuery)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [optimistic, setOptimistic] = useState<Record<string, Partial<PmWorkItemDto>>>({});
  const writing = useRef(new Set<string>());
  const requestId = useRef(0);
  const fetching = useRef(false);
  const encoded = useMemo(() => serializePmFilters(filters), [filters]);
  const lastFilters = useRef(encoded);
  const readonlyReason = readonlyProjectReason(project.status);
  const canCreate =
    capabilities.projectEditable && capabilities.isProjectManager && capabilities.canWriteWorkItems;
  const createReason =
    readonlyReason ??
    (capabilities.isProjectManager
      ? 'Work item creation requires write access.'
      : PM_ONLY_CREATE_REASON);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.search = toPmFilterSearchParams(filters).toString();
    if (url.href !== window.location.href)
      window.history.replaceState(window.history.state, '', url);
  }, [filters]);

  const refresh = useCallback(async () => {
    const sequence = ++requestId.current;
    fetching.current = true;
    try {
      const result = await listWorkItems(project.id, { filters: lastFilters.current });
      if (sequence === requestId.current) {
        setItems(result);
        setLoadError('');
      }
    } catch (error) {
      if (sequence === requestId.current) {
        const message = error instanceof Error ? error.message : 'Could not load work items.';
        setLoadError(message);
        toast.error(message);
      }
    } finally {
      if (sequence === requestId.current) fetching.current = false;
    }
  }, [project.id]);

  useEffect(() => {
    if (lastFilters.current === encoded) return;
    lastFilters.current = encoded;
    requestId.current++;
    const timer = setTimeout(() => void refresh(), 200);
    return () => clearTimeout(timer);
  }, [encoded, refresh]);

  // An open drawer needs children and relation targets outside the current board filter.
  const [directory, setDirectory] = useState<PmWorkItemDto[]>([]);
  const [directoryRevision, setDirectoryRevision] = useState(0);
  const needsDirectory = !!encoded && selectedId !== null;
  useEffect(() => {
    if (!needsDirectory) return;
    let active = true;
    void listWorkItems(project.id)
      .then((result) => {
        if (active) setDirectory(result);
      })
      .catch(() => {
        if (active) toast.error('Could not load related work items.');
      });
    return () => {
      active = false;
    };
  }, [needsDirectory, project.id, directoryRevision]);

  const allItems = useMemo(() => {
    if (!needsDirectory) return items;
    const byId = new Map(directory.map((item) => [item.id, item]));
    for (const item of items) {
      if (item.version >= (byId.get(item.id)?.version ?? 0)) byId.set(item.id, item);
    }
    return [...byId.values()];
  }, [items, directory, needsDirectory]);
  const selected = allItems.find((item) => item.id === selectedId);
  const visible = useMemo(
    () =>
      sortWorkItems(
        items
          .map((item) => (optimistic[item.id] ? { ...item, ...optimistic[item.id] } : item))
          .filter(
            (item) =>
              (filters.showSubItems || !item.parentId) &&
              matchesSearchQuery(item, project.code, filters.query),
          ),
        filters.orderBy,
      ),
    [items, optimistic, filters, project.code],
  );

  function changed(item: PmWorkItemDto, refreshSiblings = false) {
    setItems((current) => upsert(current, item));
    setDirectory((current) => upsert(current, item));
    if (refreshSiblings || lastFilters.current || fetching.current) void refresh();
  }
  function recoverConflict() {
    void refresh();
    setDirectoryRevision((current) => current + 1);
  }
  function failed(error: unknown) {
    toast.error(error instanceof Error ? error.message : 'Could not save the work item.');
    if (error instanceof PmClientError && error.status === 409) recoverConflict();
  }
  async function mutate(
    item: PmWorkItemDto,
    preview: Partial<PmWorkItemDto>,
    save: () => Promise<PmWorkItemDto>,
    message: string,
    onSaved: (item: PmWorkItemDto) => void = changed,
  ) {
    if (writing.current.has(item.id)) throw new Error('A change to this work item is being saved.');
    writing.current.add(item.id);
    setOptimistic((current) => ({ ...current, [item.id]: preview }));
    try {
      onSaved(await save());
      toast.success(message);
    } catch (error) {
      failed(error);
      throw error;
    } finally {
      writing.current.delete(item.id);
      setOptimistic((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
    }
  }
  function update(item: PmWorkItemDto, patch: Partial<UpdatePmWorkItemBody>) {
    const stateOnly = Object.keys(patch).length === 1 && !!patch.stateId;
    if (
      !canProgressWorkItem(capabilities, item) ||
      (!stateOnly && !capabilities.canWriteWorkItems)
    ) {
      throw new Error('This work item is read-only.');
    }
    const preview = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    return mutate(
      item,
      preview,
      () => updateWorkItem(project.id, item.id, { ...patch, expectedVersion: item.version }),
      'Work item updated.',
    );
  }
  async function move(item: PmWorkItemDto, stateId: string, sortOrder: number) {
    if (!capabilities.projectEditable || !capabilities.canWriteWorkItems) return;
    await mutate(
      item,
      { stateId, sortOrder },
      () =>
        moveWorkItem(project.id, item.id, { expectedVersion: item.version, stateId, sortOrder }),
      'Work item moved.',
      (moved) => {
        const collided = items.some(
          (other) =>
            other.id !== item.id && other.stateId === stateId && other.sortOrder === sortOrder,
        );
        changed(moved, moved.version > item.version + 1 || collided);
      },
    );
  }
  async function quickAdd(stateId: string, name: string) {
    if (!canCreate) throw new Error(createReason);
    try {
      changed(await createWorkItem(project.id, { stateId, name }));
      toast.success('Work item created.');
    } catch (error) {
      failed(error);
      throw error;
    }
  }
  const select = (item: PmWorkItemDto) => setSelectedId(item.id);
  const common = {
    projectCode: project.code,
    states: data.states,
    labels: data.labels,
    milestones: data.milestones,
    team: data.team,
    cycles: data.cycles,
    items: visible,
    displayProperties: filters.displayProperties,
    capabilities,
    readonlyReason,
    onSelectItem: select,
  };
  const base = '/projects/' + project.id;
  const projectLabel = project.code + ' · ' + project.name;
  const tabs = ['Board', 'Milestones', 'Cycles'].map((label) => ({
    label,
    href: base + '/' + label.toLowerCase(),
  }));
  return (
    <Page>
      <Breadcrumb items={[{ label: projectLabel }, { label: 'Board' }]} />
      <PageHeader
        title={projectLabel}
        status={
          <Badge>
            {project.status === 'uat'
              ? 'UAT'
              : project.status.charAt(0).toUpperCase() +
                project.status.slice(1).replaceAll('_', ' ')}
          </Badge>
        }
        actions={
          <Tooltip content={canCreate ? null : createReason}>
            <span className={styles.action} tabIndex={canCreate ? undefined : 0}>
              <Button disabled={!canCreate} onClick={() => setCreating(true)}>
                <Icon name="plus" size={16} /> New work item
              </Button>
            </span>
          </Tooltip>
        }
      />
      <TabNav label="Project navigation" activeHref={base + '/board'} items={tabs} />
      {!capabilities.projectEditable && (
        <Alert tone="info">This project is {project.status}. Work items are read-only.</Alert>
      )}
      <div
        onChangeCapture={(event) => {
          const input = event.target;
          if (
            input instanceof HTMLInputElement &&
            input.type === 'search' &&
            event.currentTarget.contains(input)
          ) {
            const query = input.value;
            setFilters((current) => ({ ...current, query }));
          }
        }}
      >
        <PmFilterBar
          {...data}
          projectId={project.id}
          state={filters}
          onChange={setFilters}
          views={views}
          onViewsChange={setViews}
        />
      </div>
      {loadError && (
        <Alert
          role="alert"
          tone="error"
          actions={
            <Button variant="secondary" onClick={() => void refresh()}>
              Retry
            </Button>
          }
        >
          {loadError}
        </Alert>
      )}
      {filters.layout === 'kanban' && (
        <PmKanbanView
          {...common}
          orderBy={filters.orderBy}
          onMoveItem={move}
          onQuickAdd={quickAdd}
        />
      )}
      {filters.layout === 'list' && (
        <PmListView
          {...common}
          groupBy={filters.groupBy}
          onUpdateState={(item, stateId) => update(item, { stateId })}
          onQuickAdd={quickAdd}
        />
      )}
      {filters.layout === 'spreadsheet' && (
        <PmSpreadsheetView {...common} onUpdateItem={update} onQuickAdd={quickAdd} />
      )}
      {filters.layout === 'calendar' && (
        <PmCalendarView
          {...common}
          onRescheduleItem={(item, targetDate, startDate) =>
            update(item, startDate === undefined ? { targetDate } : { targetDate, startDate })
          }
        />
      )}
      {filters.layout === 'gantt' && (
        <PmGanttView
          {...common}
          onUpdateItemDates={(item, startDate, targetDate) =>
            update(item, { startDate, targetDate })
          }
        />
      )}
      {selected && (
        <PmWorkItemDrawer
          key={selected.id}
          data={data}
          item={selected}
          allItems={allItems}
          onClose={() => setSelectedId(null)}
          onSelectItem={select}
          onItemChange={changed}
          onConflict={recoverConflict}
          onArchive={(id) => {
            setItems((current) => current.filter((item) => item.id !== id));
            setDirectory((current) => current.filter((item) => item.id !== id));
            setSelectedId((current) => (current === id ? null : current));
            if (fetching.current) void refresh();
          }}
        />
      )}
      {creating && canCreate && (
        <PmCreateWorkItemDialog
          data={data}
          onCreated={changed}
          onClose={() => setCreating(false)}
          onConflict={recoverConflict}
        />
      )}
    </Page>
  );
}
