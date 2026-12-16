'use client';

import type { LegacySerialView } from '@bos/contracts';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogClose } from '@/components/ui/dialog';
import { Input } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

import styles from '../adjustments.module.css';

export interface LegacySerialsDialogProps {
  open: boolean;
  onClose: () => void;
  onPick: (serialNos: string[]) => void;
  already: readonly string[];
}

/** Picks serial numbers from earlier confirmed receipts for an opening-balance line. */
export function LegacySerialsDialog({ open, onClose, onPick, already }: LegacySerialsDialogProps) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<LegacySerialView[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const taken = new Set(already.map((serialNo) => serialNo.toLowerCase()));
  const chosenKeys = new Set(chosen.map((serialNo) => serialNo.toLowerCase()));

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const q = query.trim();
    fetch(`/inventory/adjustments/legacy-serials${q === '' ? '' : `?q=${encodeURIComponent(q)}`}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Serial search failed with ${res.status}`);
        return (await res.json()) as { serials?: LegacySerialView[] };
      })
      .then((body) => {
        if (!controller.signal.aborted) setRows(body.serials ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, query]);

  function close() {
    setChosen([]);
    onClose();
  }

  function toggle(row: LegacySerialView, next: boolean) {
    const key = row.serialNo.toLowerCase();
    setChosen((current) =>
      next
        ? [...current.filter((serialNo) => serialNo.toLowerCase() !== key), row.serialNo]
        : current.filter((serialNo) => serialNo.toLowerCase() !== key),
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title="Serial numbers from earlier receipts"
      size="large"
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </DialogClose>
          <Button
            disabled={chosen.length === 0}
            onClick={() => {
              onPick(chosen);
              close();
            }}
          >
            Add chosen
          </Button>
        </>
      }
    >
      <Input
        type="search"
        aria-label="Find a serial number"
        placeholder="Find a serial number"
        value={query}
        onChange={(event) => {
          setLoading(true);
          setFailed(false);
          setQuery(event.target.value);
        }}
      />
      {loading ? <p>Loading…</p> : null}
      {!loading && failed ? <p role="alert">Serial numbers could not be loaded.</p> : null}
      {!loading && !failed && rows.length === 0 ? <p>No earlier serial numbers found</p> : null}
      {!loading && !failed && rows.length > 0 ? (
        <div className={styles.dialogTable}>
          <Table caption="Earlier receipt serial numbers" minWidth={620}>
            <thead>
              <tr>
                <Th>Serial</Th>
                <Th>Receipt</Th>
                <Th>Received</Th>
                <Th>Item description</Th>
                <Th>Note</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const key = row.serialNo.toLowerCase();
                const disabled =
                  row.inRegister || taken.has(key) || (row.duplicate && chosenKeys.has(key));
                const checked = chosenKeys.has(key);
                const notes = [
                  row.duplicate ? 'Appears on more than one receipt' : null,
                  row.inRegister ? 'Already in stock records' : null,
                ].filter((note): note is string => note !== null);
                return (
                  <tr key={`${row.serialNo}-${row.receiptNumber ?? ''}-${index}`}>
                    <Th scope="row">
                      <label>
                        <Checkbox
                          checked={checked}
                          disabled={disabled && !checked}
                          onCheckedChange={(value) => toggle(row, value === true)}
                        />{' '}
                        {row.serialNo}
                      </label>
                    </Th>
                    <Td>{row.receiptNumber ?? '—'}</Td>
                    <Td>{when(row.receivedAt, 'date')}</Td>
                    <Td>{row.description}</Td>
                    <Td>{notes.join(' · ') || '—'}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      ) : null}
    </Dialog>
  );
}
