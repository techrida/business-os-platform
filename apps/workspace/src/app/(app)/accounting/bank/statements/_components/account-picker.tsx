'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';

import styles from '../../bank.module.css';

export function StatementAccountPicker({
  accounts,
}: {
  accounts: readonly { id: string; name: string }[];
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  return (
    <form
      noValidate
      method="get"
      className={styles.actions}
      onSubmit={(event) => {
        event.preventDefault();
        if (accountId !== '')
          router.push(`/accounting/bank/${encodeURIComponent(accountId)}/import`);
      }}
    >
      <Field label="Bank account">
        {(control) => (
          <Select
            name="bankAccountId"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            {...control}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Button
        type="submit"
        disabledReason={accounts.length === 0 ? 'Add a bank account first' : undefined}
      >
        Import statement
      </Button>
    </form>
  );
}
