'use client';

import { useId, useState } from 'react';

import styles from './transfer-list.module.css';
import { Button } from './button';
import { Checkbox } from './checkbox';

export interface TransferListItem {
  id: string;
  label: string;
  detail?: string | undefined;
}

export interface TransferListProps {
  /** Items in the left panel. */
  available: readonly TransferListItem[];
  /** Items in the right panel. */
  visible: readonly TransferListItem[];
  /** Called with the new lists whenever a center button moves items. */
  onChange: (next: { available: TransferListItem[]; visible: TransferListItem[] }) => void;
  availableTitle?: string;
  visibleTitle?: string;
  disabled?: boolean;
}

function matching(items: readonly TransferListItem[], query: string): TransferListItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...items];
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(needle) ||
      (item.detail ?? '').toLowerCase().includes(needle),
  );
}

/**
 * A two-panel transfer list: the left panel holds what can be added, the right panel what is chosen. Each
 * panel has its own search box and checkbox selection; the center buttons move the selection or the whole side.
 * Controlled: the parent owns both lists and receives the new lists through `onChange`.
 */
export function TransferList({
  available,
  visible,
  onChange,
  availableTitle = 'Available',
  visibleTitle = 'Visible',
  disabled = false,
}: TransferListProps) {
  const base = useId();
  const [leftQuery, setLeftQuery] = useState('');
  const [rightQuery, setRightQuery] = useState('');
  const [leftSelected, setLeftSelected] = useState<ReadonlySet<string>>(new Set());
  const [rightSelected, setRightSelected] = useState<ReadonlySet<string>>(new Set());

  const left = matching(available, leftQuery);
  const right = matching(visible, rightQuery);

  function toggle(
    setter: (next: ReadonlySet<string>) => void,
    current: ReadonlySet<string>,
    id: string,
    checked: boolean,
  ): void {
    const next = new Set(current);
    if (checked) next.add(id);
    else next.delete(id);
    setter(next);
  }

  function move(from: 'available' | 'visible', onlySelected: boolean): void {
    const source = from === 'available' ? available : visible;
    const selected = from === 'available' ? leftSelected : rightSelected;
    const moving = onlySelected ? source.filter((item) => selected.has(item.id)) : [...source];
    if (moving.length === 0) return;
    const movingIds = new Set(moving.map((item) => item.id));
    const nextAvailable =
      from === 'available'
        ? available.filter((item) => !movingIds.has(item.id))
        : [...available, ...moving];
    const nextVisible =
      from === 'available'
        ? [...visible, ...moving]
        : visible.filter((item) => !movingIds.has(item.id));
    setLeftSelected(new Set());
    setRightSelected(new Set());
    onChange({ available: nextAvailable, visible: nextVisible });
  }

  return (
    <div className={styles.transfer} role="group" aria-label="Transfer list">
      <section className={styles.panel} aria-labelledby={`${base}-available`}>
        <h3 id={`${base}-available`} className={styles.heading}>
          {availableTitle} ({available.length})
        </h3>
        <input
          type="search"
          className={styles.search}
          value={leftQuery}
          onChange={(event) => setLeftQuery(event.target.value)}
          aria-label={`Search ${availableTitle.toLowerCase()}`}
          placeholder={`Search ${availableTitle.toLowerCase()}`}
          disabled={disabled}
        />
        <ul className={styles.list} aria-label={`${availableTitle} items`}>
          {left.length === 0 ? (
            <li className={styles.empty}>
              {available.length === 0 ? 'Nothing available.' : 'No matches.'}
            </li>
          ) : (
            left.map((item) => (
              <li key={item.id} className={styles.row}>
                <label className={styles.label}>
                  <Checkbox
                    checked={leftSelected.has(item.id)}
                    onCheckedChange={(checked) =>
                      toggle(setLeftSelected, leftSelected, item.id, checked)
                    }
                    disabled={disabled}
                  />
                  <span className={styles.text}>
                    <span className={styles.name}>{item.label}</span>
                    {item.detail ? <span className={styles.detail}>{item.detail}</span> : null}
                  </span>
                </label>
              </li>
            ))
          )}
        </ul>
      </section>

      <div className={styles.controls} role="group" aria-label="Move items">
        <Button
          variant="secondary"
          size="small"
          onClick={() => move('available', false)}
          disabled={disabled || available.length === 0}
          aria-label="Move all available items to visible"
        >
          &gt;&gt;
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={() => move('available', true)}
          disabled={disabled || leftSelected.size === 0}
          aria-label="Move selected items to visible"
        >
          &gt;
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={() => move('visible', true)}
          disabled={disabled || rightSelected.size === 0}
          aria-label="Move selected items to available"
        >
          &lt;
        </Button>
        <Button
          variant="secondary"
          size="small"
          onClick={() => move('visible', false)}
          disabled={disabled || visible.length === 0}
          aria-label="Move all visible items to available"
        >
          &lt;&lt;
        </Button>
      </div>

      <section className={styles.panel} aria-labelledby={`${base}-visible`}>
        <h3 id={`${base}-visible`} className={styles.heading}>
          {visibleTitle} ({visible.length})
        </h3>
        <input
          type="search"
          className={styles.search}
          value={rightQuery}
          onChange={(event) => setRightQuery(event.target.value)}
          aria-label={`Search ${visibleTitle.toLowerCase()}`}
          placeholder={`Search ${visibleTitle.toLowerCase()}`}
          disabled={disabled}
        />
        <ul className={styles.list} aria-label={`${visibleTitle} items`}>
          {right.length === 0 ? (
            <li className={styles.empty}>
              {visible.length === 0 ? 'Nothing chosen yet.' : 'No matches.'}
            </li>
          ) : (
            right.map((item) => (
              <li key={item.id} className={styles.row}>
                <label className={styles.label}>
                  <Checkbox
                    checked={rightSelected.has(item.id)}
                    onCheckedChange={(checked) =>
                      toggle(setRightSelected, rightSelected, item.id, checked)
                    }
                    disabled={disabled}
                  />
                  <span className={styles.text}>
                    <span className={styles.name}>{item.label}</span>
                    {item.detail ? <span className={styles.detail}>{item.detail}</span> : null}
                  </span>
                </label>
              </li>
            ))
          )}
        </ul>
      </section>
    </div>
  );
}
