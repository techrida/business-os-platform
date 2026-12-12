'use client';

import { MIN_SEARCH_LENGTH } from '@bos/contracts/constants';
import { useEffect, useState, type FocusEvent, type JSX } from 'react';

import { PICK_SEARCH_DELAY_MS } from '@/app/(app)/procurement/pick-existing';
import { Combobox } from '@/components/ui/combobox';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { Field } from '@/components/ui/field';

import { lineFromItemAction } from './actions';
import type { Currency, LineValues } from './model';
import styles from './quote-builder.module.css';

const NO_MATCH_TEXT = 'No item found. Keep typing to add a free-text line.';

export interface LineItemPickerProps {
  currency: Currency;
  line: LineValues;
  /** Applies values to the line being edited, before the dialog saves it. */
  onPatch: (patch: Partial<LineValues>) => void;
}

export function LineItemPicker({ currency, line, onPatch }: LineItemPickerProps): JSX.Element {
  const initial = line.catalogItemId ? line.description : '';
  const [text, setText] = useState(initial);
  const [picked, setPicked] = useState<string | null>(line.catalogItemId ? initial : null);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<ComboboxOption[]>([]);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    if (query.trim().length < MIN_SEARCH_LENGTH) return () => controller.abort();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(
            `/inventory/item-search?q=${encodeURIComponent(query.trim())}&only=sold`,
            { cache: 'no-store', signal: controller.signal },
          );
          if (!response.ok) throw new Error('Search refused');
          const body = (await response.json()) as {
            items: { id: string; code: string; name: string; unitCode: string }[];
          };
          if (!controller.signal.aborted)
            setOptions(
              body.items.map((item) => ({
                id: item.id,
                label: `${item.code} ${item.name}`,
                description: item.unitCode,
              })),
            );
        } catch {
          if (!controller.signal.aborted) {
            setOptions([]);
            setError('Search did not load. Try again.');
          }
        }
      })();
    }, PICK_SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  function type(next: string) {
    setText(next);
    setQuery(next);
    setOptions([]);
    setError(null);
    if (next.trim() === '' && line.catalogItemId) {
      onPatch({ catalogItemId: null });
      setPicked(null);
      setNote(null);
    }
  }

  async function pick(id: string) {
    if (id === '') return;
    setLoading(true);
    setError(null);
    try {
      const result = await lineFromItemAction({ catalogItemId: id, currency });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      const r = result.line;
      onPatch({
        catalogItemId: r.catalogItemId,
        description: r.description.slice(0, 500),
        uom: r.uom.slice(0, 20),
        unitPrice: r.unitPrice ?? '',
        ...(r.taxCodeId ? { taxCodeId: r.taxCodeId } : {}),
        kind: r.supplyKind,
        hsCode: r.hsCode,
        unitCost: r.unitCost,
      });
      setText(r.description);
      setPicked(r.description);
      setQuery('');
      setOpen(false);
      setNote(
        r.unitPrice === null ? `This item has no price in ${currency}. Enter the rate.` : null,
      );
    } catch {
      setError('The item could not be loaded. Try again.');
    } finally {
      setLoading(false);
    }
  }

  function leave(event: FocusEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget)) return;
    if (
      text.trim() !== '' &&
      text !== picked &&
      !line.catalogItemId &&
      line.description.trim() === ''
    ) {
      onPatch({ description: text.trim().slice(0, 500) });
    }
  }

  return (
    <div className={styles.fullRow} onBlur={leave}>
      <Field label="Item" optional error={error ?? undefined} hint={note ?? undefined}>
        {(control) => (
          <Combobox
            id={control.id}
            labelledBy={control['aria-labelledby']}
            describedBy={control['aria-describedby']}
            options={options}
            value={line.catalogItemId ?? ''}
            onChange={(id) => {
              void pick(id);
            }}
            open={open}
            onOpenChange={setOpen}
            inputValue={text}
            onInputChange={type}
            serverFiltered
            searchIcon
            keepOrder
            placeholder="Search items, or type a description"
            noMatchText={NO_MATCH_TEXT}
            emptyText={NO_MATCH_TEXT}
            disabled={loading}
          />
        )}
      </Field>
    </div>
  );
}
