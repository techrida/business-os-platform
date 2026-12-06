'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { HANDOVER_STATUSES } from '@bos/contracts/constants';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { command, statusMeta } from './shared';
import styles from './handover.module.css';

export function StatusFilter({ status, limit }: { status: string; limit: number }) {
  const router = useRouter();
  const [value, setValue] = useState(status);
  const [previous, setPrevious] = useState(status);
  if (previous !== status) {
    setPrevious(status);
    setValue(status);
  }
  return (
    <div className={styles.filter}>
      <Select
        aria-label="Status"
        value={value}
        onChange={({ target }) => {
          setValue(target.value);
          const query = new URLSearchParams({ limit: String(limit) });
          if (target.value) query.set('status', target.value);
          router.push('/handovers?' + query.toString(), { scroll: false });
        }}
      >
        <option value="">All</option>
        {HANDOVER_STATUSES.map((s) => (
          <option key={s} value={s}>
            {statusMeta[s].label}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function NewHandover() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create() {
    if (!order.trim()) {
      setError('Enter a confirmed sales order ID.');
      return;
    }
    setBusy(true);
    try {
      const result = await command('/api/handovers', 'POST', {
        salesOrderId: order.trim(),
      });
      toast.success('Handover created');
      setOpen(false);
      router.push('/handovers/' + result.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create handover.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      trigger={<Button>New handover</Button>}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError('');
      }}
      title="New handover"
      description="Create a draft from a confirmed sales order."
      locked={busy}
      footer={
        <>
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          <Button form="new-handover" type="submit" disabled={busy}>
            Create draft
          </Button>
        </>
      }
    >
      <form
        noValidate
        id="new-handover"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label="Sales order ID" error={error || undefined}>
          {(control) => (
            <Input
              {...control}
              value={order}
              onChange={(e) => setOrder(e.target.value)}
              disabled={busy}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}
