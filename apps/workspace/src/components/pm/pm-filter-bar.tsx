'use client';

import {
  Button as AriaButton,
  Dialog as AriaDialog,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
} from 'react-aria-components';
import { PM_STATE_GROUPS } from '@bos/contracts';
import { PM_PRIORITIES } from '@bos/contracts/constants';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { Button } from '@/components/ui/button';
import buttonStyles from '@/components/ui/button.module.css';
import { Icon } from '@/components/ui/icon';
import selectStyles from '@/components/ui/select.module.css';
import { Tooltip } from '@/components/ui/tooltip';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { MultiSelect, type MultiSelectOption } from '@/components/ui/multi-select';
import { dropdownPopoverProps, usePopoverContainer } from '@/components/ui/popover-container';
import { SearchInput } from '@/components/ui/search-input';
import { Select } from '@/components/ui/select';
import { createPmView, deletePmView } from './pm-client';
import {
  applySavedViewToFilterState,
  filterStateToViewFilters,
  priorityLabel,
  stateGroupLabel,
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
  children: ReactNode;
}

const layouts = {
  kanban: 'Kanban',
  list: 'List',
  calendar: 'Calendar',
  gantt: 'Gantt',
  spreadsheet: 'Spreadsheet',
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
  children,
}: Props) {
  const [filterOpen, setFilterOpen] = useState(false);
  const [showProperties, setShowProperties] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [viewId, setViewId] = useState('');
  const selected = views.find((view) => view.id === viewId);
  const [dialog, setDialog] = useState<'save' | 'delete' | null>(null);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const formId = useId();
  const container = usePopoverContainer();
  function setOpen(open: boolean) {
    setFilterOpen(open);
    if (!open) setShowProperties(false);
  }

  function load(view: PmSavedViewDto) {
    setViewId(view.id);
    onChange((current) => applySavedViewToFilterState(view, current));
    setOpen(false);
  }

  function clearFilters() {
    setViewId('');
    onChange((current) => ({ ...current, query: '', filters: {} }));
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
    setOpen(false);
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

  const chips = [
    ...filterOptions,
    {
      key: 'state_group' as const,
      label: 'State group',
      options: PM_STATE_GROUPS.map((group) => ({ value: group, label: stateGroupLabel(group) })),
    },
  ].flatMap(({ key, label, options }) => {
    const values = state.filters[key] ?? [];
    return values.length
      ? [
          {
            label,
            value: values
              .map((value) => options.find((option) => option.value === value)?.label ?? value)
              .join(', '),
            remove: () => setFilter(key, []),
          },
        ]
      : [];
  });
  if (state.query)
    chips.unshift({
      label: 'Search',
      value: state.query,
      remove: () => onChange((current) => ({ ...current, query: '' })),
    });
  for (const [key, label] of [
    ['start_date', 'Start date'],
    ['target_date', 'Target date'],
  ] as const) {
    const dates = state.filters[key];
    if (!dates?.length) continue;
    const [start = firstDate, end = lastDate] = dates;
    chips.push({
      label,
      value:
        start === firstDate
          ? `Until ${end}`
          : end === lastDate
            ? `From ${start}`
            : `${start} – ${end}`,
      remove: () => setFilter(key, []),
    });
  }
  const hasChips = chips.length > 0;
  useEffect(() => {
    const scroll = scrollRef.current;
    const content = contentRef.current;
    if (!scroll || !content) return;
    const update = () =>
      setOverflowing(scroll.scrollLeft + scroll.clientWidth < scroll.scrollWidth - 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    observer.observe(content);
    scroll.addEventListener('scroll', update);
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', update);
    };
  }, [hasChips]);
  function removeChip(remove: () => void) {
    // Removing a focused chip unmounts its button. Give keyboard users a stable next target.
    if (scrollRef.current?.contains(document.activeElement)) filterTrigger.current?.focus();
    remove();
  }

  const iconButton = [
    buttonStyles.button,
    buttonStyles.secondary,
    buttonStyles.medium,
    styles.iconButton,
  ].join(' ');

  return (
    <section className={styles.bar} aria-label="Board views and filters">
      {hasChips && (
        <div ref={scrollRef} className={styles.scroll} data-overflowing={overflowing || undefined}>
          <div ref={contentRef} className={styles.chips} role="group" aria-label="Active filters">
            {chips.map((chip) => (
              <span key={chip.label} className={styles.chip}>
                <span className={styles.dot} aria-hidden="true" />
                <span>
                  {chip.label}: {chip.value}
                </span>
                <Button
                  variant="ghost"
                  size="small"
                  className={styles.remove}
                  aria-label={`Remove ${chip.label} filter`}
                  onClick={() => removeChip(chip.remove)}
                >
                  <Icon name="x" size={14} />
                </Button>
              </span>
            ))}
            {chips.length > 1 && (
              <Button variant="ghost" size="small" onClick={() => removeChip(clearFilters)}>
                Clear all
              </Button>
            )}
          </div>
        </div>
      )}
      <div className={styles.row}>
        <MenuTrigger>
          <Tooltip content={`View: ${layouts[state.layout]}`}>
            <AriaButton aria-label="View" className={iconButton}>
              <Icon name="layout-template" size={18} />
            </AriaButton>
          </Tooltip>
          <Popover
            {...dropdownPopoverProps(container)}
            placement="bottom end"
            className={selectStyles.popover ?? ''}
          >
            <Menu
              aria-label="Board view"
              className={selectStyles.list ?? ''}
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[state.layout]}
              onSelectionChange={(keys) => {
                if (keys === 'all') return;
                const layout = [...keys][0] as PmLayout;
                onChange((current) => ({ ...current, layout }));
              }}
            >
              {(Object.keys(layouts) as PmLayout[]).map((layout) => (
                <MenuItem
                  key={layout}
                  id={layout}
                  textValue={layouts[layout]}
                  className={selectStyles.item ?? ''}
                >
                  {({ isSelected }) => (
                    <>
                      <span className={selectStyles.label}>{layouts[layout]}</span>
                      {isSelected && <Icon name="check" size={16} />}
                    </>
                  )}
                </MenuItem>
              ))}
            </Menu>
          </Popover>
        </MenuTrigger>
        <DialogTrigger isOpen={filterOpen} onOpenChange={setOpen}>
          <Tooltip content="Filter">
            <AriaButton
              ref={filterTrigger}
              aria-label="Filter"
              className={iconButton}
              data-active={chips.length > 0 || undefined}
            >
              <Icon name="filter" size={18} />
            </AriaButton>
          </Tooltip>
          <Popover
            {...dropdownPopoverProps(container)}
            placement="bottom end"
            className={styles.popover ?? ''}
          >
            <AriaDialog
              aria-label={showProperties ? 'Display properties' : 'Board filters'}
              className={styles.panel ?? ''}
            >
              {showProperties ? (
                <>
                  <Button
                    autoFocus
                    size="small"
                    variant="ghost"
                    onClick={() => setShowProperties(false)}
                  >
                    <Icon name="chevrons-left" size={16} /> Back to filters
                  </Button>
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
                </>
              ) : (
                <>
                  <SearchInput
                    aria-label="Search work items"
                    placeholder="Search work items"
                    value={state.query}
                    onChange={(e) => onChange((current) => ({ ...current, query: e.target.value }))}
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
                    variant="secondary"
                    onClick={() => setShowProperties(true)}
                    className={styles.submenu}
                  >
                    Display properties <Icon name="chevron-right" size={16} />
                  </Button>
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
                    <div className={styles.savedActions}>
                      <Button size="small" variant="secondary" onClick={() => openDialog('save')}>
                        Save view
                      </Button>
                      {owned && (
                        <Button size="small" variant="ghost" onClick={() => openDialog('delete')}>
                          Delete view
                        </Button>
                      )}
                    </div>
                  )}
                  <Button
                    size="small"
                    variant="ghost"
                    disabled={!chips.length}
                    onClick={clearFilters}
                  >
                    Clear filters
                  </Button>
                </>
              )}
            </AriaDialog>
          </Popover>
        </DialogTrigger>
        {children}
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
