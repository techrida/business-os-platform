'use client';

import * as Popover from '@radix-ui/react-popover';
import { PM_PRIORITIES } from '@bos/contracts/constants';
import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';
import {
  DROPDOWN_CONTAINER_PADDING,
  DROPDOWN_POPOVER_OFFSET,
  usePopoverContainer,
} from '@/components/ui/popover-container';
import { SearchInput } from '@/components/ui/search-input';
import { Select } from '@/components/ui/select';
import { createPmView, deletePmView } from './pm-client';
import {
  applySavedViewToFilterState,
  filterStateToViewFilters,
  priorityLabel,
} from './pm-view-model';
import type {
  PmBoardInitialData,
  PmDisplayProperties,
  PmFilterState,
  PmLayout,
  PmSavedViewDto,
} from './pm-types';
import styles from './pm-filter-bar.module.css';

interface Props extends Pick<
  PmBoardInitialData,
  'states' | 'cycles' | 'team' | 'milestones' | 'labels' | 'views' | 'capabilities'
> {
  projectId: string;
  state: PmFilterState;
  onChange: Dispatch<SetStateAction<PmFilterState>>;
  onViewsChange: Dispatch<SetStateAction<PmSavedViewDto[]>>;
}

const layouts = {
  kanban: 'Kanban',
  list: 'List',
  spreadsheet: 'Spreadsheet',
  calendar: 'Calendar',
  gantt: 'Timeline',
} satisfies Record<PmLayout, string>;
const propertyLabels = {
  key: 'Work item key',
  state: 'State',
  priority: 'Priority',
  assignees: 'Assignees',
  labels: 'Labels',
  cycle: 'Cycle',
  milestone: 'Milestone',
  startDate: 'Start date',
  targetDate: 'Target date',
} satisfies Record<keyof PmDisplayProperties, string>;
const firstDate = '0001-01-01';
const lastDate = '9999-12-31';
const options = (items: { id: string; name: string }[]) =>
  items.map((item) => ({ value: item.id, label: item.name }));

export function PmFilterBar({
  projectId,
  state,
  onChange,
  views,
  onViewsChange,
  capabilities,
  states,
  cycles,
  team,
  milestones,
  labels,
}: Props) {
  const [search, setSearch] = useState(state.query);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [viewId, setViewId] = useState('');
  const selected = views.find((view) => view.id === viewId);
  const [dialog, setDialog] = useState<'save' | 'delete' | null>(null);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const formId = useId();
  const container = usePopoverContainer();
  const [previousQuery, setPreviousQuery] = useState(state.query);
  if (previousQuery !== state.query) {
    setPreviousQuery(state.query);
    setSearch(state.query);
  }
  useEffect(() => () => clearTimeout(timer.current), [state.query]);

  function updateSearch(value: string) {
    clearTimeout(timer.current);
    setSearch(value);
    timer.current = setTimeout(() => onChange((current) => ({ ...current, query: value })), 200);
  }

  function load(view: PmSavedViewDto) {
    clearTimeout(timer.current);
    setSearch('');
    setViewId(view.id);
    onChange((current) => applySavedViewToFilterState(view, current));
  }

  function setFilter(key: keyof PmSavedViewDto['filters'], values: string[]) {
    onChange((current) => {
      const filters = { ...current.filters };
      if (values.length) filters[key] = values;
      else delete filters[key];
      return { ...current, filters };
    });
  }

  const filterOptions: {
    key: keyof PmSavedViewDto['filters'];
    label: string;
    options: MultiSelectOption[];
  }[] = [
    { key: 'state', label: 'State', options: options(states) },
    {
      key: 'priority',
      label: 'Priority',
      options: PM_PRIORITIES.map((p) => ({ value: p, label: priorityLabel(p) })),
    },
    {
      key: 'assignees',
      label: 'Assignees',
      options: team.map((person) => ({ value: person.userId, label: person.displayName })),
    },
    { key: 'labels', label: 'Labels', options: options(labels) },
    { key: 'cycle', label: 'Cycle', options: options(cycles) },
    {
      key: 'milestone',
      label: 'Milestone',
      options: milestones.map((item) => ({ value: item.id, label: item.title })),
    },
  ];
  const [from = firstDate, to = lastDate] = state.filters.target_date ?? [];
  function range(start: string, end: string) {
    if (start && end && start > end) return;
    setFilter(
      'target_date',
      (!start || start === firstDate) && (!end || end === lastDate)
        ? []
        : [start || firstDate, end || lastDate],
    );
  }

  function openDialog(kind: 'save' | 'delete') {
    setError('');
    setName('');
    setShared(false);
    setDialog(kind);
  }
  const writable = capabilities.projectEditable && capabilities.canWriteViews;
  const owned = selected?.ownerUserId === capabilities.currentUserId;
  async function submit() {
    if (!writable || busy) return;
    setBusy(true);
    setError('');
    try {
      if (dialog === 'save') {
        const { layout, groupBy, orderBy, showSubItems } = state;
        const saved = await createPmView(projectId, {
          name: name.trim(),
          shared,
          filters: filterStateToViewFilters(state),
          displayFilters: { layout, groupBy, orderBy, showSubItems },
        });
        onViewsChange((current) => [...current, saved]);
        setViewId(saved.id);
      } else if (dialog === 'delete' && selected && owned) {
        await deletePmView(projectId, selected.id);
        onViewsChange((current) => current.filter((view) => view.id !== selected.id));
        setViewId('');
      }
      setDialog(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update saved views.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.bar} aria-label="Board views and filters">
      <div role="group" aria-label="Layout" className={styles.row}>
        {(Object.keys(layouts) as PmLayout[]).map((layout) => (
          <Button
            key={layout}
            size="small"
            aria-pressed={state.layout === layout}
            variant={state.layout === layout ? 'primary' : 'secondary'}
            onClick={() => onChange((current) => ({ ...current, layout }))}
          >
            {layouts[layout]}
          </Button>
        ))}
      </div>
      <div className={styles.row}>
        <SearchInput
          aria-label="Search work items"
          placeholder="Search work items"
          value={search}
          onChange={(e) => updateSearch(e.target.value)}
        />
        {filterOptions.map((filter) => (
          <MultiSelect
            key={filter.key}
            name={filter.key}
            label={filter.label}
            allLabel={filter.label}
            options={filter.options}
            value={state.filters[filter.key] ?? []}
            onChange={(values) => setFilter(filter.key, values)}
          />
        ))}
        <Field label="Target date from">
          {(control) => (
            <DatePicker
              {...control}
              showBs={false}
              value={from === firstDate ? '' : from}
              max={to === lastDate ? undefined : to}
              onChange={(date) => range(date, to)}
            />
          )}
        </Field>
        <Field label="Target date to">
          {(control) => (
            <DatePicker
              {...control}
              showBs={false}
              value={to === lastDate ? '' : to}
              min={from === firstDate ? undefined : from}
              onChange={(date) => range(from, date)}
            />
          )}
        </Field>
        <Button
          size="small"
          variant="ghost"
          onClick={() => {
            clearTimeout(timer.current);
            setSearch('');
            setViewId('');
            onChange((current) => ({ ...current, query: '', filters: {} }));
          }}
        >
          Clear filters
        </Button>
      </div>
      <div className={styles.row}>
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button size="small" variant="secondary">
              Display properties
            </Button>
          </Popover.Trigger>
          <Popover.Portal container={container}>
            <Popover.Content
              aria-label="Display properties"
              align="start"
              sideOffset={DROPDOWN_POPOVER_OFFSET}
              collisionPadding={DROPDOWN_CONTAINER_PADDING}
              className={styles.popover}
            >
              {(Object.keys(propertyLabels) as (keyof PmDisplayProperties)[]).map((key) => (
                <label className={styles.check} key={key}>
                  <Checkbox
                    checked={state.displayProperties[key]}
                    onCheckedChange={(checked) =>
                      onChange((current) => ({
                        ...current,
                        displayProperties: { ...current.displayProperties, [key]: checked },
                      }))
                    }
                  />
                  {propertyLabels[key]}
                </label>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
        <Select
          aria-label="Saved views"
          placeholder="Saved views"
          value={selected?.id ?? ''}
          options={options(views)}
          onChange={(event) => {
            const view = views.find((v) => v.id === event.target.value);
            if (view) load(view);
          }}
        />
        {writable && (
          <Button size="small" variant="secondary" onClick={() => openDialog('save')}>
            Save view
          </Button>
        )}
        {writable && owned && (
          <Button size="small" variant="ghost" onClick={() => openDialog('delete')}>
            Delete view
          </Button>
        )}
      </div>
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        locked={busy}
        size="small"
        tone={dialog === 'delete' ? 'destructive' : 'default'}
        title={dialog === 'delete' ? 'Delete saved view?' : 'Save view'}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setDialog(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={!writable || busy || (dialog === 'save' ? !name.trim() : !owned)}
            >
              {dialog === 'delete' ? 'Delete view' : 'Save view'}
            </Button>
          </>
        }
      >
        <form
          noValidate
          id={formId}
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {dialog === 'delete' ? (
            <p>Delete “{selected?.name}”?</p>
          ) : (
            <>
              <Field label="View name">
                {(control) => (
                  <Input
                    {...control}
                    required
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                )}
              </Field>
              <label className={styles.check}>
                <Checkbox checked={shared} onCheckedChange={setShared} />
                Share with project team
              </label>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </form>
      </Dialog>
    </section>
  );
}
