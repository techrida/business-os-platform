'use client';

import type { ClientCatalogItem, ClientCatalogResponse } from '@bos/contracts';
import { useRouter } from 'next/navigation';
import { useTransition, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Select } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';
import { toast } from '@/components/ui/toast';
import { TransferList, type TransferListItem } from '@/components/ui/transfer-list';

import { saveClientAccessItemsAction } from './actions';
import styles from './client-access-items.module.css';

const toTransferItem = (item: ClientCatalogItem): TransferListItem => ({
  id: item.id,
  label: item.name,
  detail: `${item.code} · ${item.unitName}${item.unitPrice === null ? '' : ` · ${item.unitPrice} NPR`}`,
});

export interface ClientAccessItemsFormProps {
  customerId: string | null;
  customerOptions: readonly { value: string; label: string }[];
  snapshot: ClientCatalogResponse;
}

/**
 * Settings > Sales and purchasing > Client access items. The scope picker chooses the organisation default or one
 * client; a client uses the organisation default until "Use custom list for this client" is turned on.
 */
export function ClientAccessItemsForm({
  customerId,
  customerOptions,
  snapshot,
}: ClientAccessItemsFormProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [useCustom, setUseCustom] = useState(snapshot.useCustomItems);
  const [available, setAvailable] = useState<TransferListItem[]>(() =>
    snapshot.available.map(toTransferItem),
  );
  const [visible, setVisible] = useState<TransferListItem[]>(() =>
    snapshot.visible.map(toTransferItem),
  );
  const isCustomer = customerId !== null;
  const editable = !isCustomer || useCustom;
  const scopeOptions = [
    { value: '', label: 'Organisation default (all clients)' },
    ...customerOptions,
  ];

  function changeScope(value: string): void {
    router.push(
      value === ''
        ? '/settings/client-access-items'
        : `/settings/client-access-items?${new URLSearchParams({ customerId: value }).toString()}`,
    );
  }

  function save(): void {
    if (pending) return;
    startTransition(async () => {
      try {
        const state = await saveClientAccessItemsAction({
          customerId,
          useCustomItems: isCustomer ? useCustom : false,
          itemIds: visible.map((item) => item.id),
        });
        if (state.status === 'error') {
          toast.error(state.message);
          return;
        }
        toast.success(state.message);
        router.refresh();
      } catch {
        toast.error('That change could not be saved. Try again.');
      }
    });
  }

  return (
    <div className={styles.form}>
      <Panel
        title="Scope"
        description="Choose whether to edit the list every client sees, or one client's own list."
      >
        <div className={styles.scope}>
          <Field label="Apply to">
            {(control) => (
              <Select
                {...control}
                value={customerId ?? ''}
                options={scopeOptions}
                onChange={(event) => changeScope(event.target.value)}
              />
            )}
          </Field>
          {isCustomer ? (
            <label className={styles.toggle}>
              <Checkbox checked={useCustom} onCheckedChange={(checked) => setUseCustom(checked)} />
              <span>Use custom list for this client</span>
            </label>
          ) : null}
        </div>
        {isCustomer && !useCustom ? (
          <Alert tone="info" role="status">
            This client uses the organisation default list. Turn on &ldquo;Use custom list for this
            client&rdquo; to choose its own items.
          </Alert>
        ) : null}
      </Panel>

      <Panel
        title="Portal catalog"
        description="Only the items on the Visible side appear in the customer portal and can be requested. Nothing is visible until you pick items."
      >
        <TransferList
          available={available}
          visible={visible}
          onChange={(next) => {
            setAvailable(next.available);
            setVisible(next.visible);
          }}
          disabled={!editable || pending}
        />
        <div className={styles.actions}>
          <p className={styles.summary}>
            {visible.length} of {available.length + visible.length} items visible
          </p>
          <Button onClick={save} disabled={pending}>
            {pending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </Panel>
    </div>
  );
}
