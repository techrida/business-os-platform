'use client';

import type { Currency } from '@bos/locale';
import { ALLOWED_MIME, MAX_UPLOAD_BYTES } from '@bos/contracts/constants';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { ComboboxOption } from '@/components/ui/combobox-model';
import { DatePicker } from '@/components/ui/date-picker';
import { Field, Input, Select } from '@/components/ui/field';
import { Icon } from '@/components/ui/icon';
import { toast } from '@/components/ui/toast';
import { guessMime } from '@/lib/kernel-ui';

import { PickExisting, type PickSearcher } from '../../procurement/pick-existing';

import styles from '../payables.module.css';

export interface BillEntryHeader {
  /** The vendors the picker lists; `description` is the tax id the search also matches. */
  vendors: readonly { id: string; name: string; description?: string | undefined }[];
  /** There are more vendors than `vendors` holds: typing asks the server for matches. */
  searchVendors?: boolean;
  /**
   * The orders a bill can be entered against (the payables picker, no purchase order read needed), each
   * with its vendor and the text the picker shows. Only the chosen vendor's orders are offered.
   */
  orders?: readonly { id: string; vendorId: string; label: string }[];
  /** The page's list of orders is full (ORDER_PICKER_LIMIT): typing an order number asks the server. */
  searchOrders?: boolean;
  vendorPartyId?: string;
  vendorName?: string;
  purchaseOrderId?: string;
  /** Approved or settled bills of any vendor, used when entering a credit note against a bill. */
  creditableBills?: readonly { id: string; vendorId: string; currency: string; label: string }[];
  /** Today as YYYY-MM-DD in the tenant's calendar: the invoice date starts here and stays editable. */
  today?: string;
}

/** Vendors matching the typed words, from the BFF (the page holds only the first of a long list). */
const searchVendors: PickSearcher = async (query, signal) => {
  const res = await fetch(`/payables/vendor-search?${new URLSearchParams({ q: query })}`, {
    cache: 'no-store',
    signal,
  });
  if (!res.ok) throw new Error(`Vendor search failed with ${res.status}`);
  const body = (await res.json()) as { vendors?: ComboboxOption[] };
  return body.vendors ?? [];
};

/** The chosen vendor's billable orders matching the typed number, from the BFF. */
function orderSearcher(vendorId: string): PickSearcher {
  return async (query, signal) => {
    const res = await fetch(
      `/payables/order-search?${new URLSearchParams({ vendorId, q: query })}`,
      {
        cache: 'no-store',
        signal,
      },
    );
    if (!res.ok) throw new Error(`Order search failed with ${res.status}`);
    const body = (await res.json()) as { orders?: ComboboxOption[] };
    return body.orders ?? [];
  };
}

/** Header and invoice upload for an entry that did not come from a portal submission. */
export function BillHeaderInputs({
  entry,
  errors,
  pending,
  onReady,
  onKindChange,
  onCurrencyChange,
}: {
  entry: BillEntryHeader;
  errors: Record<string, string>;
  pending: boolean;
  onReady: (ready: boolean) => void;
  onKindChange?: (kind: 'bill' | 'vendor_credit_note') => void;
  onCurrencyChange?: (currency: Currency) => void;
}) {
  const router = useRouter();
  const [vendorId, setVendorId] = useState(entry.vendorPartyId ?? '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(entry.today ?? '');
  const [kind, setKind] = useState<'bill' | 'vendor_credit_note'>('bill');
  const [creditsBillId, setCreditsBillId] = useState('');
  const [currency, setCurrency] = useState<Currency>('NPR');
  const [fxRate, setFxRate] = useState('');
  const [fxSource, setFxSource] = useState('');
  const [fxDate, setFxDate] = useState(entry.today ?? '');
  const [documentId, setDocumentId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = uploading || pending;
  const [vendorLabel, setVendorLabel] = useState('');
  const vendorOptions: ComboboxOption[] = entry.vendors.map((v) => ({
    id: v.id,
    label: v.name,
    ...(v.description === undefined ? {} : { description: v.description }),
  }));
  const vendorOrders = vendorId ? (entry.orders ?? []).filter((o) => o.vendorId === vendorId) : [];
  const searchOrders = useMemo(
    () => (entry.searchOrders === true && vendorId !== '' ? orderSearcher(vendorId) : undefined),
    [entry.searchOrders, vendorId],
  );
  const showOrders =
    kind === 'bill' && vendorId !== '' && (vendorOrders.length > 0 || entry.searchOrders === true);
  const vendorCreditBills = vendorId
    ? (entry.creditableBills ?? []).filter((b) => b.vendorId === vendorId)
    : [];

  // An order shows its number and status, and the vendor it is for (the picker is searchable by either).
  const chosenVendorName = vendorOptions.find((v) => v.id === vendorId)?.label ?? vendorLabel;
  const orderOptions: ComboboxOption[] = vendorOrders.map((o) => ({
    id: o.id,
    label: o.label,
    ...(chosenVendorName === '' ? {} : { description: chosenVendorName }),
  }));

  async function upload() {
    setProblem('');
    if (uploading || pending) return;
    if (!vendorId) {
      setProblem('Choose a vendor before uploading the invoice.');
      return;
    }
    if (!file || file.size === 0) {
      setProblem('Choose a non-empty invoice file.');
      fileRef.current?.focus();
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setProblem('The invoice file must be at most 25 MB.');
      return;
    }
    const mime = guessMime(file.name, file.type);
    if (!(ALLOWED_MIME as readonly string[]).includes(mime)) {
      setProblem('Choose a PDF, image, Office document or CSV invoice.');
      return;
    }
    setUploading(true);
    try {
      const response = await fetch('/payables/bill-documents', {
        method: 'POST',
        headers: {
          'content-type': mime,
          'x-file-name': encodeURIComponent(file.name),
          'x-vendor-id': vendorId,
        },
        body: file,
      });
      const data = (await response.json()) as { documentId?: string; error?: { message?: string } };
      if (!response.ok || typeof data.documentId !== 'string') {
        setProblem(data.error?.message ?? 'The invoice upload did not finish. Try again.');
        return;
      }
      setDocumentId(data.documentId);
      onReady(true);
      toast.success('Invoice uploaded');
    } catch {
      setProblem('The invoice upload was interrupted. Check your connection and try again.');
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <input type="hidden" name="documentId" value={documentId} />
      <input type="hidden" name="purchaseOrderId" value={entry.purchaseOrderId ?? ''} />
      <div className={styles.lineFields}>
        {entry.vendorPartyId ? (
          <>
            <input type="hidden" name="vendorPartyId" value={entry.vendorPartyId} />
            <Field label="Vendor">
              {(control) => (
                <Input
                  value={entry.vendorName ?? 'Vendor name unavailable'}
                  readOnly
                  {...control}
                />
              )}
            </Field>
          </>
        ) : (
          <Field label="Vendor" error={errors['vendorPartyId']}>
            {(control) => (
              <PickExisting
                control={control}
                name="vendorPartyId"
                options={vendorOptions}
                value={vendorId}
                disabled={busy}
                required
                search={entry.searchVendors ? searchVendors : undefined}
                placeholder="Search a vendor by name or PAN"
                emptyText="No vendors to choose from."
                noMatchText="No vendor matches. Ask Procurement to add the vendor."
                onChange={(id, option) => {
                  setVendorId(id);
                  setVendorLabel(option?.label ?? '');
                  setCreditsBillId('');
                  if (kind === 'vendor_credit_note') {
                    setCurrency('NPR');
                    onCurrencyChange?.('NPR');
                  }
                  setDocumentId('');
                  onReady(false);
                }}
              />
            )}
          </Field>
        )}
        {showOrders ? (
          <Field
            label="Purchase order"
            optional
            hint="Pick the order this invoice bills. The page reloads with the order's lines."
          >
            {(control) => (
              <PickExisting
                // A new vendor starts a fresh picker: the last vendor's search results are never offered.
                key={vendorId}
                control={control}
                // Not read by the save: picking an order reloads the page with it as ?po=.
                name="orderPicker"
                options={orderOptions}
                value=""
                disabled={busy}
                search={searchOrders}
                placeholder="Search purchase orders"
                noMatchText="No purchase order matches."
                onChange={(id) => {
                  if (id !== '') router.push(`/payables/bills/new?po=${encodeURIComponent(id)}`);
                }}
              />
            )}
          </Field>
        ) : null}
        <Field label="Vendor invoice number" error={errors['vendorInvoiceNo']}>
          {(control) => (
            <Input
              name="vendorInvoiceNo"
              value={invoiceNo}
              onChange={(e) => setInvoiceNo(e.target.value)}
              maxLength={64}
              required
              {...control}
            />
          )}
        </Field>
        <Field label="Invoice date (AD)" error={errors['invoiceDate']}>
          {(control) => (
            <DatePicker
              name="invoiceDate"
              value={invoiceDate}
              onChange={setInvoiceDate}
              // A vendor invoice cannot be dated after today in the tenant's calendar.
              max={entry.today}
              required
              {...control}
            />
          )}
        </Field>
        <Field label="Kind" error={errors['kind']}>
          {(control) => (
            <Select
              name="kind"
              value={kind}
              disabled={busy}
              onChange={(e) => {
                const next =
                  e.target.value === 'vendor_credit_note' ? 'vendor_credit_note' : 'bill';
                setKind(next);
                onKindChange?.(next);
                setCreditsBillId('');
                if (next === 'vendor_credit_note') {
                  setCurrency('NPR');
                  onCurrencyChange?.('NPR');
                }
              }}
              {...control}
            >
              <option value="bill">Bill</option>
              <option value="vendor_credit_note">Credit note</option>
            </Select>
          )}
        </Field>
        {kind === 'vendor_credit_note' ? (
          <Field
            label="Credited bill"
            hint={
              vendorCreditBills.length === 0
                ? 'This vendor has no approved bill to credit.'
                : undefined
            }
            error={errors['creditsBillId']}
          >
            {(control) => (
              <Select
                name="creditsBillId"
                value={creditsBillId}
                disabled={busy || vendorCreditBills.length === 0}
                onChange={(e) => {
                  const id = e.target.value;
                  setCreditsBillId(id);
                  const bill = vendorCreditBills.find((b) => b.id === id);
                  if (
                    bill &&
                    (bill.currency === 'NPR' || bill.currency === 'USD' || bill.currency === 'INR')
                  ) {
                    setCurrency(bill.currency);
                    onCurrencyChange?.(bill.currency);
                  }
                }}
                {...control}
              >
                <option value="">Choose a bill</option>
                {vendorCreditBills.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="Currency" error={errors['currency']}>
          {(control) => (
            <Select
              name="currency"
              value={currency}
              disabled={busy || kind === 'vendor_credit_note'}
              onChange={(e) => {
                const v = e.target.value;
                const next: Currency = v === 'USD' || v === 'INR' ? v : 'NPR';
                setCurrency(next);
                onCurrencyChange?.(next);
              }}
              {...control}
            >
              <option value="NPR">NPR</option>
              <option value="USD">USD</option>
              <option value="INR">INR</option>
            </Select>
          )}
        </Field>
        {kind === 'vendor_credit_note' ? (
          <input type="hidden" name="currency" value={currency} />
        ) : null}
        {kind === 'bill' && currency !== 'NPR' ? (
          <>
            <Field label="Rate (NPR per unit)" error={errors['fxRate']}>
              {(control) => (
                <Input
                  name="fxRate"
                  inputMode="decimal"
                  value={fxRate}
                  onChange={(e) => setFxRate(e.target.value)}
                  required
                  {...control}
                />
              )}
            </Field>
            <Field label="Rate source" error={errors['fxSource']}>
              {(control) => (
                <Input
                  name="fxSource"
                  placeholder="Nepal Rastra Bank"
                  maxLength={60}
                  value={fxSource}
                  onChange={(e) => setFxSource(e.target.value)}
                  required
                  {...control}
                />
              )}
            </Field>
            <Field label="Rate date" error={errors['fxDate']}>
              {(control) => (
                <DatePicker
                  name="fxDate"
                  value={fxDate}
                  onChange={setFxDate}
                  max={entry.today}
                  required
                  {...control}
                />
              )}
            </Field>
          </>
        ) : null}
      </div>
      <Field
        label="Invoice file"
        hint="Up to 25 MB. Upload the vendor's original invoice before creating the bill."
        error={errors['documentId']}
      >
        {(control) => (
          // The native picker covers the zone, invisible, so a click, a drop or the keyboard all reach it.
          <div className={styles.drop}>
            <Icon name="file-text" size={24} />
            {file !== null ? (
              <span className={styles.fileName}>{file.name}</span>
            ) : (
              <span>Drop the invoice here or choose a file</span>
            )}
            <input
              ref={fileRef}
              type="file"
              accept={ALLOWED_MIME.join(',')}
              disabled={busy}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setDocumentId('');
                onReady(false);
              }}
              {...control}
            />
          </div>
        )}
      </Field>
      <div>
        <Button
          type="button"
          variant="secondary"
          disabled={busy || !vendorId || !file}
          onClick={() => {
            void upload();
          }}
        >
          {uploading ? 'Uploading invoice…' : 'Upload invoice'}
        </Button>
      </div>
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {documentId ? (
        <p role="status" className={styles.note}>
          The invoice file must pass its checks before the bill can be submitted for approval.
        </p>
      ) : null}
    </>
  );
}
