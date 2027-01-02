'use client';

import {
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  useLayoutEffect,
  type KeyboardEvent,
  type Ref,
  type RefObject,
  type ReactNode,
} from 'react';
import { DismissButton, Overlay, useOverlayPosition } from 'react-aria';

import {
  ADD_OPTION_ID,
  addOptionFor,
  DEFAULT_GROUP_THRESHOLD,
  layoutOptions,
  moveActive,
  resultsAnnouncement,
  selectableIds,
  UNGROUPED_LABEL,
  type ComboboxOption,
} from './combobox-model';
import { Icon } from './icon';
import { dropdownPopoverProps, usePopoverContainer } from './popover-container';
import {
  activityPairedAction,
  activityRecord,
  isActivityActive,
} from '@/lib/activity-bridge';
import selectStyles from './select.module.css';
import styles from './combobox.module.css';

/**
 * Lets several comboboxes share one rule: at most one list is open at a time. Give each combobox a key; opening one
 * closes whichever other was open, and a close from a stale owner is ignored.
 */
export function useExclusiveOpen(): {
  isOpen: (key: string) => boolean;
  setOpen: (key: string, open: boolean) => void;
} {
  const [openKey, setOpenKey] = useState<string | null>(null);
  return {
    isOpen: (key) => openKey === key,
    setOpen: (key, open) =>
      setOpenKey((current) => (open ? key : current === key ? null : current)),
  };
}

export interface ComboboxProps {
  /** The accessible name when no visible label points at the input through `labelledBy`. */
  label?: string;
  labelledBy?: string;
  /** Description ids (hints, errors) joined onto the input. */
  describedBy?: string | undefined;
  options: readonly ComboboxOption[];
  /** The chosen option's id, or '' for none. */
  value: string;
  onChange: (id: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placeholder?: string;
  /** More options than this and the list is grouped by each option's `group`. */
  groupThreshold?: number;
  ungroupedLabel?: string;
  /** Said when there is nothing to choose from at all. */
  emptyText?: string;
  /** Said when the search matches nothing. */
  noMatchText?: string;
  required?: boolean;
  /**
   * The reason a `required` box with nothing chosen gives the browser (constraint validity), so `form.checkValidity()`
   * is false until an option is chosen, as for a required text box. Free-text mode (`inputValue`) is not affected.
   */
  requiredMessage?: string;
  invalid?: boolean;
  /** The input's id, so a visible `<label for>` reaches it (clicking the label focuses the box). */
  id?: string;
  /** A search icon inside the box, right-aligned: the cue that this field searches (UIP-FORM-009). */
  searchIcon?: boolean;
  inlineEdit?: { text: string; onType: (text: string) => void; multiline?: boolean };
  maxLength?: number | undefined;
  /** Keep the options in the order given instead of sorting them by name. */
  keepOrder?: boolean;
  /**
   * While the box is not being typed in, it reads the chosen option's label followed by its description (muted),
   * exactly like the list row; focusing it shows just the label to search by. A member picker's name and role.
   */
  showDescriptionWhenClosed?: boolean;
  disabled?: boolean;
  /**
   * The option an empty value stands for (a default the server applies): the box shows that person while `value` is
   * '' and the form still posts ''. Typing starts from a blank search; clearing the box goes back to the default.
   * An id names one of `options`; an option of its own is shown closed only and never offered (a person who may
   * not be chosen, such as a hidden user).
   */
  emptyStandsFor?: string | ComboboxOption | undefined;
  /**
   * Posted with the form: a hidden input of this name carries the chosen id (the box itself posts nothing). In
   * free-text mode (`inputValue`) the box itself posts its text under this name and there is no hidden input.
   */
  name?: string;
  /**
   * Offers `Add "<typed text>"` as the last row when the text matches no option. Choosing it calls `onAdd` with the
   * trimmed text; the caller decides what adding means (here, a new lost reason saved with the form).
   */
  addOption?: {
    onAdd: (text: string) => void;
    label?: (text: string) => string;
    /** Also offer an add action before the user types. */
    emptyLabel?: string;
    /** Offer the row even when an option has exactly the typed name (the typed name may still be a new record). */
    always?: boolean;
  };
  /**
   * The canonical form typed text and options are compared in, when it is more than trimmed and case-folded (an HS
   * code with or without its dots). The list filter and the add row both use it.
   */
  normalize?: (text: string) => string;
  /**
   * Free-text mode (BOS-UI-002): the field owns its text instead of showing the chosen option's label. The text
   * stays in the box after the list closes or the add row is taken, typing reports through `onInputChange`, and
   * choosing an option reports through `onChange` (the caller then sets the text it wants, e.g. the option's name).
   * Enter with the list closed is left alone, so a free-text field still submits its form.
   */
  inputValue?: string;
  onInputChange?: (text: string) => void;
  /** The options already match the text (the caller searched for it): do not filter them again here. */
  serverFiltered?: boolean;
  /** `'add'` highlights the add row while typing, so Enter keeps the typed text; the default highlights the first match. */
  defaultActive?: 'first' | 'add';
  /** Called when the box loses focus with no value, e.g. to put a fixed choice back. */
  onBlurEmpty?: () => void;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
  /** Stable data-activity code for activation/selection telemetry (captured only while diagnostics is enabled). */
  activity?: string | undefined;
  /** Local components may emit richer choices themselves; set false to suppress the generic selection event. */
  emitActivity?: boolean | undefined;
}

/**
 * An editable combobox (WAI-ARIA 1.2 "combobox with list autocomplete"): the box you click is the box you type
 * in, and the matching list opens right under it. Keyboard: ArrowDown opens and moves down, ArrowUp moves up,
 * Enter chooses the highlighted option (and never submits the form), Escape closes and puts the chosen name back,
 * Tab leaves. Clearing the text clears the choice. Focus stays in the input; the highlighted option is announced
 * through aria-activedescendant. A long list is grouped by each option's real group.
 */
export function Combobox({
  label,
  labelledBy,
  describedBy,
  options,
  value,
  onChange,
  open,
  onOpenChange,
  placeholder,
  groupThreshold = DEFAULT_GROUP_THRESHOLD,
  ungroupedLabel = UNGROUPED_LABEL,
  emptyText = 'Nothing to choose from.',
  noMatchText = 'No matches.',
  required,
  requiredMessage = 'Choose one from the list.',
  invalid,
  id,
  searchIcon = false,
  inlineEdit,
  maxLength,
  name,
  keepOrder = false,
  showDescriptionWhenClosed = false,
  disabled,
  emptyStandsFor,
  addOption,
  normalize,
  inputValue,
  onInputChange,
  serverFiltered = false,
  defaultActive = 'first',
  onBlurEmpty,
  inputRef,
  className,
  activity,
  emitActivity = true,
}: ComboboxProps) {
  const activityAttr = activity ? { 'data-activity': activity } : {};
  const freeText = inputValue !== undefined;
  const base = useId();
  const listId = `${base}-list`;
  const optionIndices = useMemo(
    () => new Map(options.map((option, index) => [option.id, index])),
    [options],
  );
  const optionId = (id: string) => `${base}-o-${optionIndices.get(id) ?? 'add'}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const emitSelection = (stage: 'choose' | 'clear', choice: string) => {
    if (activity === undefined || emitActivity === false || !isActivityActive()) return;
    const paired = activityPairedAction(triggerRef.current, rootRef.current);
    activityRecord('selection', stage, {
      control: activity,
      ...(paired ? { action: paired } : {}),
      detail: { choice },
    });
  };
  const internalInputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const container = usePopoverContainer();
  useImperativeHandle<HTMLInputElement | null, HTMLInputElement | null>(
    inputRef,
    () => internalInputRef.current,
    [],
  );
  const selected =
    options.find((o) => o.id === value) ??
    (value === '' && emptyStandsFor
      ? typeof emptyStandsFor === 'string'
        ? options.find((o) => o.id === emptyStandsFor)
        : emptyStandsFor
      : undefined);
  // A required list box with nothing chosen is invalid to the browser, like an empty required input (AC-4).
  const missing = required === true && !freeText && disabled !== true && selected === undefined;
  useLayoutEffect(() => {
    triggerRef.current?.setCustomValidity(missing ? requiredMessage : '');
  }, [missing, requiredMessage]);
  // `query` is null while the box simply shows the chosen label; a string while the user is searching.
  const [searching, setQuery] = useState<string | null>(null);
  const query = freeText ? inputValue : searching;
  const [activeId, setActiveId] = useState<string | null>(null);
  // What the options are filtered by here: nothing when the caller already searched for the text.
  const filterBy = (text: string) => (serverFiltered ? '' : text);
  const [focused, setFocused] = useState(false);
  // Focusing swaps the box from "Name Role" to "Name"; select the text once it has changed.
  useEffect(() => {
    if (focused && showDescriptionWhenClosed) internalInputRef.current?.select();
  }, [focused, showDescriptionWhenClosed]);

  // The "Add ..." row is appended to what is searched, so the keyboard and the screen reader treat it like any option.
  const withAdd = (list: readonly ComboboxOption[], text: string): readonly ComboboxOption[] => {
    const add =
      addOption === undefined
        ? null
        : text.trim() === '' && addOption.emptyLabel !== undefined
          ? { id: ADD_OPTION_ID, label: addOption.emptyLabel }
          : addOptionFor(
              list,
              text,
              addOption.label ?? ((t) => `Add "${t}"`),
              addOption.always === true,
              normalize,
            );
    return add === null ? list : [...list, add];
  };
  const layout = useMemo(
    () =>
      layoutOptions(
        withAdd(options, query ?? ''),
        filterBy(query ?? ''),
        groupThreshold,
        ungroupedLabel,
        keepOrder,
        normalize,
      ),
    // withAdd closes over addOption and normalize only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      options,
      query,
      groupThreshold,
      ungroupedLabel,
      keepOrder,
      addOption,
      normalize,
      serverFiltered,
    ],
  );
  const ids = useMemo(() => selectableIds(layout.flat), [layout.flat]);
  // While text is typed, `defaultActive: 'add'` keeps the add row highlighted unless the arrows or the mouse moved off it.
  const addByDefault =
    defaultActive === 'add' && (query ?? '').trim() !== '' && ids.includes(ADD_OPTION_ID);
  const live = ids.includes(activeId ?? '') ? activeId : addByDefault ? ADD_OPTION_ID : null;

  // Keep the highlighted option in view as the arrows move.
  useEffect(() => {
    if (!open || live === null) return;
    const list = listRef.current;
    const option = document.getElementById(optionId(live));
    if (!list || !option) return;
    // Keep the active row visible without scrolling the trigger’s ancestors.
    const bounds = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop += row.top - bounds.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, live, optionIndices]);

  const close = () => {
    onOpenChange(false);
    setQuery(null);
    setActiveId(null);
  };
  const dismiss = () => {
    if (inlineEdit && searching !== null) inlineEdit.onType(searching);
    close();
  };
  const choose = (id: string) => {
    if (id === ADD_OPTION_ID) {
      const typed = (query ?? '').trim();
      close();
      emitSelection('choose', 'add');
      if (typed !== '' || addOption?.emptyLabel !== undefined) addOption?.onAdd(typed);
      return;
    }
    emitSelection('choose', id === '' ? 'clear' : 'choose');
    onChange(id);
    close();
  };
  const openList = (nextQuery: string | null, nextActive: string | null) => {
    setQuery(nextQuery);
    setActiveId(nextActive);
    onOpenChange(true);
  };

  function onInput(e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
    const text = e.target.value;
    setQuery(text);
    onInputChange?.(text);
    // Typing is searching: the first match is highlighted so Enter takes it (or the add row, by `defaultActive`).
    const first =
      selectableIds(
        layoutOptions(
          withAdd(options, text),
          filterBy(text),
          groupThreshold,
          ungroupedLabel,
          keepOrder,
          normalize,
        ).flat,
      )[0] ?? null;
    setActiveId(text.trim() === '' || defaultActive === 'add' ? null : first);
    onOpenChange(true);
    // An emptied box means "nobody", not "keep the old name hidden behind a blank".
    if (!inlineEdit && text === '' && value !== '') {
      emitSelection('clear', 'clear');
      onChange('');
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (!open) {
          const start = selected && ids.includes(selected.id) ? selected.id : null;
          openList(
            null,
            e.key === 'ArrowDown'
              ? (start ?? ids[0] ?? null)
              : (start ?? ids[ids.length - 1] ?? null),
          );
        } else {
          setActiveId(moveActive(ids, live, e.key));
        }
        break;
      }
      case 'Home':
      case 'End':
        if (open && query === null) {
          e.preventDefault();
          setActiveId(moveActive(ids, live, e.key));
        }
        break;
      case 'Enter':
        if (inlineEdit?.multiline && (e.shiftKey || !open)) return;
        // Swallowed while the list is open (and always, outside free-text mode): Enter in a field must not submit
        // the form behind the list. A free-text field with its list closed submits as a plain input does.
        if (open || !freeText) e.preventDefault();
        if (open && live !== null) choose(live);
        break;
      case 'Escape':
        if (open) {
          // Close only the list, not whatever dialog or page handler sits above.
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        break;
      case 'Tab':
        if (inlineEdit && searching !== null) inlineEdit.onType(searching);
        if (open) close();
        break;
      default:
    }
  }

  const closedRole = showDescriptionWhenClosed && !focused ? selected?.description : undefined;
  const text = freeText
    ? inputValue
    : (query ??
      (closedRole
        ? `${selected?.label ?? ''} ${closedRole}`
        : (inlineEdit?.text ?? selected?.label ?? '')));
  const Control = inlineEdit?.multiline ? 'textarea' : 'input';
  const announcement = open
    ? resultsAnnouncement(layout.flat.length, options.length, {
        empty: emptyText,
        noMatch: noMatchText,
      })
    : '';
  const message =
    layout.flat.length === 0 ? (options.length === 0 ? emptyText : noMatchText) : null;

  return (
    <div
      ref={rootRef}
      className={[styles.root, className].filter(Boolean).join(' ')}
      onBlur={(e) => {
        if (
          e.currentTarget.contains(e.relatedTarget) ||
          popoverRef.current?.contains(e.relatedTarget)
        ) {
          return;
        }
        if (open || query !== null) dismiss();
        if (value === '' && text === '') onBlurEmpty?.();
      }}
    >
      <Control
        ref={(node: HTMLInputElement | HTMLTextAreaElement | null) => {
          internalInputRef.current = node instanceof HTMLInputElement ? node : null;
          triggerRef.current = node;
        }}
        id={id}
        maxLength={maxLength}
        name={freeText ? name : undefined}
        role="combobox"
        className={[
          styles.input,
          inlineEdit || searchIcon ? styles.withIcon : undefined,
          closedRole ? styles.inputOverlaid : undefined,
        ]
          .filter(Boolean)
          .join(' ')}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && live !== null ? optionId(live) : undefined}
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        aria-invalid={invalid || undefined}
        {...activityAttr}
        onChange={onInput}
        onKeyDown={onKeyDown}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onBlur={() => setFocused(false)}
        onClick={() => {
          if (!open) openList(null, selected && ids.includes(selected.id) ? selected.id : null);
        }}
      />
      {searchIcon || inlineEdit ? (
        <Icon
          name={inlineEdit ? 'chevron-down' : 'search'}
          size={18}
          className={styles.searchIcon}
        />
      ) : null}
      {closedRole ? (
        // The same words as the box, with the role muted (an input cannot style part of its text).
        <span className={styles.overlay} aria-hidden="true">
          <span className={styles.overlayName}>{selected?.label}</span>
          <span className={styles.overlayRole}>{closedRole}</span>
        </span>
      ) : null}
      {name && !freeText ? (
        <input type="hidden" name={name} value={inlineEdit?.text ?? value} disabled={disabled} />
      ) : null}
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
      {open && (
        <Overlay {...(container && { portalContainer: container })}>
          <ComboboxPanel triggerRef={triggerRef} popoverRef={popoverRef} onDismiss={dismiss}>
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label={label}
              aria-labelledby={labelledBy}
              className={styles.list}
              // Clicking an option must not blur the input, or the list would close before the click lands.
              onMouseDown={(e) => e.preventDefault()}
            >
              {layout.groups.map((group) => {
                const items = group.options.map((o) => (
                  <div
                    key={o.id}
                    id={optionId(o.id)}
                    role="option"
                    aria-selected={o.id === value}
                    aria-disabled={o.disabled || undefined}
                    className={[styles.option, o.id === live ? styles.active : undefined]
                      .filter(Boolean)
                      .join(' ')}
                    onMouseMove={() => {
                      if (!o.disabled && o.id !== live) setActiveId(o.id);
                    }}
                    onClick={() => {
                      if (!o.disabled) choose(o.id);
                    }}
                  >
                    <span className={styles.optionText}>
                      <span className={styles.name}>{o.label}</span>
                      {o.description ? <span className={styles.meta}>{o.description}</span> : null}
                      {o.disabled && o.disabledReason ? (
                        <span className={styles.meta}>{o.disabledReason}</span>
                      ) : null}
                    </span>
                    {o.id === value ? (
                      <Icon name="check" size={20} className={styles.check} />
                    ) : null}
                  </div>
                ));
                return group.label === null || group.label === '' ? (
                  <div key="flat" role="presentation" className={styles.groupItems}>
                    {items}
                  </div>
                ) : (
                  <div
                    key={group.key}
                    role="group"
                    aria-labelledby={`${base}-g-${group.key}`}
                    className={styles.groupItems}
                  >
                    <div id={`${base}-g-${group.key}`} role="presentation" className={styles.group}>
                      {group.label}
                    </div>
                    {items}
                  </div>
                );
              })}
            </div>
            {message ? <p className={styles.message}>{message}</p> : null}
          </ComboboxPanel>
        </Overlay>
      )}
    </div>
  );
}

function triggerIsClipped(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect();
  let left = 0,
    top = 0,
    right = window.innerWidth,
    bottom = window.innerHeight;
  for (
    let parent = trigger.parentElement;
    parent && parent !== document.documentElement;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent);
    const clipsX = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX || style.overflow);
    const clipsY = /^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY || style.overflow);
    if (!clipsX && !clipsY) continue;
    const bounds = parent.getBoundingClientRect();
    if (clipsX) {
      left = Math.max(left, bounds.left + parent.clientLeft);
      right = Math.min(right, bounds.left + parent.clientLeft + parent.clientWidth);
    }
    if (clipsY) {
      top = Math.max(top, bounds.top + parent.clientTop);
      bottom = Math.min(bottom, bounds.top + parent.clientTop + parent.clientHeight);
    }
  }
  return (
    Math.min(rect.right, right) <= Math.max(rect.left, left) ||
    Math.min(rect.bottom, bottom) <= Math.max(rect.top, top)
  );
}

function ComboboxPanel({
  triggerRef,
  popoverRef,
  onDismiss,
  children,
}: {
  triggerRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  popoverRef: RefObject<HTMLDivElement | null>;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const container = usePopoverContainer();
  // React Aria returns updatePosition as a standalone callback.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const { placement, overlayProps, updatePosition } = useOverlayPosition({
    ...dropdownPopoverProps(container),
    targetRef: triggerRef,
    overlayRef: popoverRef,
  });
  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = popoverRef.current;
    if (!trigger || !panel) return;
    const syncWidth = () =>
      panel.style.setProperty('--trigger-width', `${trigger.getBoundingClientRect().width}px`);
    syncWidth();
    const observer = new ResizeObserver(syncWidth);
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [triggerRef, popoverRef]);
  const dismissRef = useRef(onDismiss);
  useLayoutEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);
  useEffect(() => {
    const reposition = (event: Event) => {
      const trigger = triggerRef.current;
      if (
        !trigger ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement
      )
        return;
      if (
        event.target !== window &&
        !(event.target instanceof Node && event.target.contains(trigger))
      )
        return;
      if (triggerIsClipped(trigger)) dismissRef.current();
      else updatePosition();
    };
    window.addEventListener('scroll', reposition, true);
    return () => window.removeEventListener('scroll', reposition, true);
  }, [triggerRef, updatePosition]);
  return (
    <div
      ref={popoverRef}
      data-placement={placement}
      className={`${selectStyles.popover ?? ''} ${styles.popover ?? ''}`}
      style={{
        ...overlayProps.style,
        ...(container && { position: 'absolute' }),
      }}
    >
      {children}
      <DismissButton onDismiss={onDismiss} />
    </div>
  );
}
