'use client';

import type { PortalDisplay, PortalQuoteRequestCatalogItem } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition, type FormEvent } from 'react';

import {
  submitQuoteRequestAction,
  updateQuoteRequestAction,
} from '@/app/(portal)/quotations/request/actions';
import { Alert } from '@/components/portal/alert';
import {
  emptyLine,
  estimatedTotal,
  lineAmount,
  matchCatalogItem,
  payloadOf,
  requestProblem,
  type QuoteRequestLineDraft,
} from '@/components/portal/quote-request-model';
import { Button } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/portal/field';
import { ItemCombobox } from '@/components/ui/item-combobox';
import { displayFormat } from '@/lib/display';

import styles from './quote-request-form.module.css';

export interface QuoteRequestFormProps {
  catalog: readonly PortalQuoteRequestCatalogItem[];
  display: PortalDisplay;
  /** When set, edit this open request instead of submitting a new one. */
  editing?:
    | {
        requestId: string;
        lines: readonly QuoteRequestLineDraft[];
        notes: string;
      }
    | undefined;
}

/**
 * The portal's request-a-quote form, also used to edit an open request. Each line is a catalogue item (with its
 * read-only rate) or a free-text custom item ("To be quoted"). The portal never sends a rate; the API snapshots
 * catalogue prices and generates no PDF.
 */
export function QuoteRequestForm({ catalog, display, editing }: QuoteRequestFormProps) {
  const router = useRouter();
  const money = displayFormat(display).money;
  const [lines, setLines] = useState<QuoteRequestLineDraft[]>(() =>
    editing !== undefined && editing.lines.length > 0
      ? editing.lines.map((line) => ({ ...line }))
      : [emptyLine('line-1')],
  );
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const counter = useRef(
    editing !== undefined && editing.lines.length > 0 ? editing.lines.length : 1,
  );
  const currency = catalog[0]?.currencyCode ?? 'NPR';
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const options = catalog.map((item) => ({ id: item.id, label: item.name, detail: item.code }));

  function updateLine(key: string, patch: Partial<QuoteRequestLineDraft>): void {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function addLine(): void {
    counter.current += 1;
    setLines((current) => [...current, emptyLine(`line-${counter.current}`)]);
  }

  function removeLine(key: string): void {
    setLines((current) =>
      current.length <= 1 ? current : current.filter((line) => line.key !== key),
    );
  }

  function rateOf(line: QuoteRequestLineDraft): string | null {
    return line.catalogItemId === null ? null : (byId.get(line.catalogItemId)?.unitPrice ?? null);
  }

  function typeItem(line: QuoteRequestLineDraft, text: string): void {
    const match = matchCatalogItem(catalog, text);
    updateLine(line.key, { itemText: text, catalogItemId: match?.id ?? null });
  }

  function pickItem(line: QuoteRequestLineDraft, id: string | null): void {
    const item = id === null ? undefined : byId.get(id);
    if (item === undefined) {
      updateLine(line.key, { catalogItemId: null });
      return;
    }
    updateLine(line.key, { itemText: item.name, catalogItemId: item.id });
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const problem = requestProblem(lines);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setError(null);
    startTransition(async () => {
      const payload = payloadOf(lines, notes);
      const result =
        editing !== undefined
          ? await updateQuoteRequestAction(editing.requestId, payload)
          : await submitQuoteRequestAction(payload);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      router.push('/quotations');
      router.refresh();
    });
  }

  const withRates = lines.map((line) => ({ ...line, unitPrice: rateOf(line) }));
  const total = estimatedTotal(withRates);
  const anyPriced = withRates.some((line) => line.unitPrice !== null);

  return (
    <form className={styles.form} onSubmit={submit} noValidate>
      {error !== null ? (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      ) : null}

      <div className={styles.lines}>
        {withRates.map((line, index) => {
          const item = line.catalogItemId === null ? undefined : byId.get(line.catalogItemId);
          const rate = line.unitPrice;
          const amount = lineAmount(line.quantity, rate);
          const rateText =
            item === undefined || rate === null ? 'To be quoted' : money(rate, item.currencyCode);
          const amountText =
            amount === null ? 'To be quoted' : money(amount, item?.currencyCode ?? currency);
          return (
            <fieldset key={line.key} className={styles.line}>
              <legend className={styles.legend}>Item {index + 1}</legend>
              <div className={styles.grid}>
                <Field label="Item">
                  {(control) => (
                    <ItemCombobox
                      {...control}
                      options={options}
                      selectedKey={line.catalogItemId}
                      inputValue={line.itemText}
                      onInputChange={(text) => typeItem(line, text)}
                      onSelectionChange={(id) => pickItem(line, id)}
                      placeholder="Choose an item or type your own"
                    />
                  )}
                </Field>
                <Field label="Quantity">
                  {(control) => (
                    <Input
                      {...control}
                      inputMode="decimal"
                      value={line.quantity}
                      onChange={(event) => updateLine(line.key, { quantity: event.target.value })}
                      disabled={pending}
                    />
                  )}
                </Field>
                <div className={styles.figure}>
                  <span className={styles.figureLabel}>Rate</span>
                  <output className={styles.figureValue} aria-label={`Rate for item ${index + 1}`}>
                    {rateText}
                  </output>
                </div>
                <div className={styles.figure}>
                  <span className={styles.figureLabel}>Line total</span>
                  <output
                    className={styles.figureValue}
                    aria-label={`Line total for item ${index + 1}`}
                  >
                    {amountText}
                  </output>
                </div>
                <div className={styles.remove}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    onClick={() => removeLine(line.key)}
                    disabled={lines.length <= 1 || pending}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            </fieldset>
          );
        })}
      </div>

      <div>
        <Button type="button" variant="secondary" size="small" onClick={addLine} disabled={pending}>
          Add another item
        </Button>
      </div>

      <Field label="Notes" optional>
        {(control) => (
          <Textarea
            {...control}
            value={notes}
            maxLength={4000}
            onChange={(event) => setNotes(event.target.value)}
            disabled={pending}
          />
        )}
      </Field>

      <div className={styles.estimate}>
        <span>Estimated total</span>
        <strong aria-label="Estimated total">{money(total, currency)}</strong>
      </div>
      {!anyPriced ? (
        <p className={styles.hint}>
          Items marked &ldquo;To be quoted&rdquo; have no catalogue rate; our team will price them
          when preparing your quotation.
        </p>
      ) : null}

      <div className={styles.actions}>
        <Button type="submit" size="medium" disabled={pending}>
          {pending
            ? editing !== undefined
              ? 'Saving…'
              : 'Submitting…'
            : editing !== undefined
              ? 'Save changes'
              : 'Submit quote request'}
        </Button>
      </div>
    </form>
  );
}
