'use client';
// The "Item" field of the quotation line dialog (C13): searches the company's item catalogue and fills the line
// from the picked item through the API's answer. Typing a description without picking still makes a free-text line.
// The line keeps copies: a later item change never reaches it. The field never shows or edits a cost.
import { MIN_SEARCH_LENGTH } from '@bos/contracts/constants';
import { useEffect, useState, type FocusEvent } from 'react';

import { PICK_SEARCH_DELAY_MS } from '@/app/(app)/procurement/pick-existing';
import { Combobox } from '@/components/ui/combobox';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { Field } from '@/components/ui/field';

import { lineFromItemAction } from './actions';
import type { Currency, LineValues } from './model';
import styles from './quote-builder.module.css';

/** Said when the search found nothing: typing here still makes a free-text line. */
export const NO_ITEM_TEXT = 'No item found. Keep typing to add a free-text line.';
/** Said when the search was refused or did not answer (as on the procurement picker). */
export const SEARCH_FAILED_TEXT = 'Search did not load. Try again.';

interface SearchAnswer {
  items?: { id: string; code: string; name: string; unitCode: string }[];
}

export interface LineItemPickerProps {
  currency: Currency;
  line: LineValues;
  /** Applies values to the line being edited (the dialog's draft). */
  onPatch: (patch: Partial<LineValues>) => void;
}

export function LineItemPicker({ currency, line, onPatch }: LineItemPickerProps) {
  const [text, setText] = useState(() => (line.catalogItemId ? line.description : ''));
  const [picked, setPicked] = useState<string | null>(() =>
    line.catalogItemId ? line.description : null,
  );
  const [options, setOptions] = useState<ComboboxOption[]>([]);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const query = text.trim();
    if (query.length < MIN_SEARCH_LENGTH) {
      setOptions([]);
      return;
    }
    const controller = new AbortController();
    // One wait per keystroke: the next keystroke clears it and aborts the request in flight.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(
            `/inventory/item-search?q=${encodeURIComponent(query)}&only=sold`,
            { cache: 'no-store', signal: controller.signal },
          );
          if (!response.ok) throw new Error('search refused');
          const body = (await response.json()) as SearchAnswer;
          if (controller.signal.aborted) return;
          setOptions(
            (body.items ?? []).map((item) => ({
              id: item.id,
              label: `${item.code} ${item.name}`,
              description: item.unitCode,
            })),
          );
        } catch {
          if (controller.signal.aborted) return;
          setOptions([]);
          setError(SEARCH_FAILED_TEXT);
        }
      })();
    }, PICK_SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  function type(next: string) {
    setText(next);
    setError(null);
    // An emptied box unlinks the item: the line keeps its values and becomes a free-text line.
    if (next.trim() === '' && line.catalogItemId) {
      onPatch({ catalogItemId: null });
      setPicked(null);
    }
  }

  async function pick(id: string) {
    if (id === '') return;
    setLoading(true);
    const result = await lineFromItemAction({ catalogItemId: id, currency });
    setLoading(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    const item = result.line;
    onPatch({
      catalogItemId: item.catalogItemId,
      description: item.description.slice(0, 500),
      uom: item.uom.slice(0, 20),
      unitPrice: item.unitPrice ?? '',
      ...(item.taxCodeId ? { taxCodeId: item.taxCodeId } : {}),
      kind: item.supplyKind,
      hsCode: item.hsCode,
      unitCost: item.unitCost,
    });
    setText(item.description);
    setPicked(item.description);
    setOpen(false);
    setNote(
      item.unitPrice === null ? `This item has no price in ${currency}. Enter the rate.` : null,
    );
  }

  function leave(event: FocusEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    if (text.trim() === '' || text === picked || line.catalogItemId) return;
    if (line.description.trim() !== '') return;
    // Typing a description here and leaving makes a free-text line.
    onPatch({ description: text.trim().slice(0, 500) });
  }

  return (
    <div className={styles.fullRow} onBlur={leave}>
      <Field
        label="Item"
        optional
        {...(error === null ? {} : { error })}
        {...(note === null ? {} : { hint: note })}
      >
        {(control) => (
          <Combobox
            id={control.id}
            labelledBy={control['aria-labelledby']}
            describedBy={control['aria-describedby']}
            options={options}
            value={line.catalogItemId ?? ''}
            onChange={(id) => void pick(id)}
            open={open}
            onOpenChange={setOpen}
            inputValue={text}
            onInputChange={type}
            serverFiltered
            searchIcon
            keepOrder
            placeholder="Search items, or type a description"
            noMatchText={NO_ITEM_TEXT}
            {...(text.trim() === '' ? {} : { emptyText: NO_ITEM_TEXT })}
            disabled={loading}
          />
        )}
      </Field>
    </div>
  );
}
