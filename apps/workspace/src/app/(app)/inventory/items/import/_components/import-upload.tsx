'use client';

import type { StockImportKind } from '@bos/contracts';
import { useId, useRef, useState, type DragEvent, type ChangeEvent } from 'react';

import { Button, LinkButton } from '@/components/ui/button';
import { Select } from '@/components/ui/select';

import { STOCK_IMPORT_TEMPLATES } from '../_lib/import-view';

import styles from './import-upload.module.css';

export function ImportUpload({
  kind,
  warehouses,
}: {
  kind: StockImportKind;
  warehouses: { id: string; label: string }[] | null;
}) {
  const fileId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const template = STOCK_IMPORT_TEMPLATES[kind];

  function submitSelectedFile() {
    const form = formRef.current;
    if (!form?.reportValidity()) return;
    setUploading(true);
    form.requestSubmit();
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    if (event.currentTarget.files?.length) submitSelectedFile();
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(true);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(false);
    const input = fileRef.current;
    if (!input || event.dataTransfer.files.length === 0) return;
    input.files = event.dataTransfer.files;
    submitSelectedFile();
  }

  return (
    <form
      ref={formRef}
      className={styles.form}
      method="post"
      action="/inventory/items/import/upload"
      encType="multipart/form-data"
      onSubmit={() => setUploading(true)}
    >
      <input type="hidden" name="kind" value={kind} />
      <p className={styles.intro}>
        {kind === 'items'
          ? 'Columns: code, name, item_type, unit, and optional tracking, category_code, hs_code, brand, model, warranty_months, sale_price, sale_currency, standard_cost. An item whose code already exists is left as it is.'
          : 'One row per batch, or one row per serial number. The import makes one opening balance adjustment as a draft; it changes stock only after it is submitted and approved.'}
      </p>

      {kind === 'opening_stock' ? (
        <div className={styles.field}>
          <label htmlFor="stock-import-warehouse">Warehouse</label>
          <Select
            id="stock-import-warehouse"
            name="warehouseId"
            required
            disabled={warehouses === null || warehouses.length === 0}
            options={(warehouses ?? []).map(({ id, label }) => ({ value: id, label }))}
            placeholder="Choose a warehouse"
          />
        </div>
      ) : null}

      <div
        className={styles.dropZone}
        data-dragging={dragging ? '' : undefined}
        role="group"
        aria-label="CSV file upload"
        onDragOver={onDragOver}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div>
          <label htmlFor={fileId} className={styles.fileLabel}>
            CSV file
          </label>
          <p id={`${fileId}-hint`} className={styles.hint}>
            Drop a CSV file here or choose one. It uploads as soon as you select it.
          </p>
        </div>
        <input
          ref={fileRef}
          id={fileId}
          className={styles.fileInput}
          type="file"
          name="file"
          accept=".csv,text/csv"
          required
          aria-describedby={`${fileId}-hint`}
          onChange={onFileChange}
        />
        <div className={styles.templateRow}>
          <LinkButton
            href={`/inventory/items/import/template?kind=${kind}`}
            variant="tertiary"
            native
          >
            Download the template
          </LinkButton>
          <span role="status" aria-live="polite" className={styles.uploadStatus}>
            {uploading ? 'Uploading file…' : ''}
          </span>
        </div>
      </div>

      <div className={styles.submit}>
        <Button type="submit" disabled={uploading}>
          {uploading ? 'Uploading…' : 'Check file'}
        </Button>
      </div>
    </form>
  );
}
