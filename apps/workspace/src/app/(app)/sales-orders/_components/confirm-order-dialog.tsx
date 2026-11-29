'use client';

import { useEffect, useMemo, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { type ComboboxOption, matchesQuery } from '@/components/ui/combobox-model';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { EvidenceUpload } from '@/components/ui/evidence-upload';
import { Field } from '@/components/ui/field';
import { TransactionFormDialog } from '@/components/p3/transaction-form-dialog';

import { confirmOrderAction } from '../_lib/actions';
import type { ConfirmOption } from '../_lib/confirm-options';
import type { ActionState } from '../_lib/state';
import { CreditHoldHelp } from './credit-hold-help';
import styles from './sales-orders.module.css';

const EVIDENCE_HINT =
  "A file you hold for this order, such as the customer purchase order. It is kept with the order. What the company's evidence policy needs comes from the customer's accepted evidence.";

export type { ConfirmOption };

/** What the picker asks when the page's list was cut off: the accepted quotations matching the typed text. */
export type ConfirmSearcher = (text: string, signal: AbortSignal) => Promise<ConfirmOption[]>;

/** The BFF route beside this page; throws on any failure (the picker then says the search did not load). */
export const searchConfirmable: ConfirmSearcher = async (text, signal) => {
  const res = await fetch(
    `/sales-orders/accepted-quotations?${new URLSearchParams({ q: text }).toString()}`,
    { cache: 'no-store', signal },
  );
  if (!res.ok) throw new Error(`Quotation search failed with ${res.status}`);
  const body = (await res.json()) as { options?: ConfirmOption[] };
  return body.options ?? [];
};

/** How long typing must pause before the picker asks the server. */
const SEARCH_DELAY_MS = 250;

const comboOption = (o: ConfirmOption): ComboboxOption => ({ id: o.versionId, label: o.label });

export interface ConfirmOrderDialogProps {
  /** The newest accepted quotations, or null when they could not be read. */
  options: readonly ConfirmOption[] | null;
  /** The list above is only the first page of a longer one: typing then asks the server, so any one can be found. */
  optionsCutOff?: boolean;
  search?: ConfirmSearcher;
  /** A UUID the server generated for this render. */
  idempotencyKey: string;
  reloadHref: string;
}

export function ConfirmOrderDialog({
  options,
  optionsCutOff = false,
  search = searchConfirmable,
  idempotencyKey,
  reloadHref,
}: ConfirmOrderDialogProps) {
  const [version, setVersion] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [open, setOpen] = useState(false);
  // The box's text, owned here only when the list is cut off (the server's matches are not filtered again).
  const [text, setText] = useState('');
  // Every quotation a search has found, so the chosen one stays known (its number names the credit override).
  const [searched, setSearched] = useState<readonly ConfirmOption[]>([]);
  const [found, setFound] = useState<{ query: string; items: readonly ConfirmOption[] } | null>(
    null,
  );
  const [searchFailed, setSearchFailed] = useState(false);
  const known = useMemo(() => {
    const byId = new Map<string, ConfirmOption>();
    for (const o of [...(options ?? []), ...searched])
      if (!byId.has(o.versionId)) byId.set(o.versionId, o);
    return [...byId.values()];
  }, [options, searched]);
  const listed = useMemo(() => {
    if (!optionsCutOff) return known.map(comboOption);
    const query = text.trim();
    if (query === '') return (options ?? []).map(comboOption);
    if (found?.query === query) return found.items.map(comboOption);
    return known.map(comboOption).filter((o) => matchesQuery(o, query));
  }, [known, options, optionsCutOff, text, found]);
  const chosenLabel = known.find((o) => o.versionId === version)?.label;
  useEffect(() => {
    const query = text.trim();
    // The chosen quotation's label is not a search.
    if (!optionsCutOff || query.length < 2 || query === chosenLabel) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search(query, controller.signal).then(
        (items) => {
          if (controller.signal.aborted) return;
          setSearched((old) => [...old, ...items]);
          setFound({ query, items });
        },
        () => {
          if (!controller.signal.aborted) setSearchFailed(true);
        },
      );
    }, SEARCH_DELAY_MS);
    // A new keystroke (or unmount) cancels the wait and the request in flight, so a slow old answer never lands.
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, optionsCutOff, chosenLabel, search]);
  const noMatchText = searchFailed ? 'Search did not load. Try again.' : 'No matching quotation.';
  const choose = (id: string) => {
    setVersion(id);
    if (optionsCutOff) setText(known.find((o) => o.versionId === id)?.label ?? '');
  };
  if (!options?.length) {
    return (
      <Dialog
        size="small"
        title="Confirm a sales order"
        trigger={<Button>Confirm from quotation</Button>}
        footer={
          <DialogClose asChild>
            <Button variant="secondary">Close</Button>
          </DialogClose>
        }
      >
        {options === null ? (
          <Alert
            tone="error"
            role="alert"
            title="The accepted quotations did not load"
            actions={<a href={reloadHref}>Reload the sales orders</a>}
          >
            Reload the page to try again.
          </Alert>
        ) : (
          <p>
            No accepted quotations are waiting. A quotation is available once the customer accepts
            it.
          </p>
        )}
      </Dialog>
    );
  }
  return (
    <TransactionFormDialog<ActionState>
      trigger="Confirm from quotation"
      primary
      title="Confirm a sales order"
      description="Confirm the accepted quotation to create the order and its billing schedule."
      submit="Confirm order"
      successMessage="Order confirmed"
      initial={{ key: idempotencyKey }}
      action={confirmOrderAction}
      reloadHref={reloadHref}
      size="large"
      blocked={blocked}
    >
      {(state) => (
        <>
          {state.creditHold ? (
            <CreditHoldHelp
              hold={state.creditHold}
              selectedVersionId={version}
              quotationNumber={
                known.find((o) => o.versionId === state.creditHold?.quotationVersionId)?.number
              }
            />
          ) : null}
          <Field label="Accepted quotation" error={state.errors?.quotation}>
            {(control) => (
              <>
                <input type="hidden" name="quotationVersionId" value={version} />
                <Combobox
                  id={control.id}
                  labelledBy={control['aria-labelledby']}
                  describedBy={control['aria-describedby']}
                  invalid={control['aria-invalid'] === true}
                  searchIcon
                  options={listed}
                  groupThreshold={Number.POSITIVE_INFINITY}
                  value={version}
                  onChange={choose}
                  onInputChange={(next) => {
                    setText(next);
                    // A new text is a new search: typing again is how a failed one is retried.
                    setSearchFailed(false);
                    // Editing the text after a pick means that quotation is no longer the one named.
                    if (optionsCutOff && version !== '' && next !== chosenLabel) setVersion('');
                  }}
                  {...(optionsCutOff ? { serverFiltered: true, inputValue: text } : {})}
                  open={open}
                  onOpenChange={setOpen}
                  placeholder="Search by quotation number or customer"
                  emptyText={noMatchText}
                  noMatchText={noMatchText}
                />
              </>
            )}
          </Field>

          {version === '' ? (
            <>
              {/* No file without a quotation: the evidence is uploaded to the version confirmed. */}
              <input type="hidden" name="evidenceDocumentIds" value="" />
              <p className={styles.quiet}>Choose a quotation first, then upload its evidence.</p>
            </>
          ) : (
            // Keyed by the version: choosing another quotation remounts the control, which drops
            // the file staged for the previous one.
            <EvidenceUpload
              key={version}
              kind="quotation-version"
              ownerId={version}
              name="evidenceDocumentIds"
              label="Evidence document"
              optional
              hint={EVIDENCE_HINT}
              error={state.errors?.evidence}
              onBlockingChange={setBlocked}
            />
          )}
        </>
      )}
    </TransactionFormDialog>
  );
}
