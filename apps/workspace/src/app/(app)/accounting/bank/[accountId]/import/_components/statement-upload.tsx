'use client';

import { useId } from 'react';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';

import styles from '../../../bank.module.css';

export function StatementUpload({ accountId }: { accountId: string }) {
  const formId = useId();
  return (
    <form
      noValidate
      id={formId}
      method="post"
      action={`/accounting/bank/${encodeURIComponent(accountId)}/import/upload`}
      encType="multipart/form-data"
      className={styles.form}
    >
      <Field label="Statement file (CSV)">
        {(control) => (
          <input type="file" name="file" accept=".csv,text/csv" required {...control} />
        )}
      </Field>
      <div className={styles.actions}>
        <Button type="submit">Upload</Button>
      </div>
    </form>
  );
}
