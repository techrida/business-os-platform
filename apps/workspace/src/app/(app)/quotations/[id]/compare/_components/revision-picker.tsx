import type { QuotationVersionDto } from '@bos/contracts';

import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

import styles from './compare.module.css';

/** Two revision pickers in a GET form: the URL holds the choice, so the page is shareable and needs no state. */
export function RevisionPicker(props: {
  versions: readonly QuotationVersionDto[];
  from: string;
  to: string;
}) {
  const options = [...props.versions]
    .sort((a, b) => b.revisionNo - a.revisionNo)
    .map((v) => ({ value: v.id, label: `Rev ${v.revisionNo}` }));
  return (
    <form method="get" noValidate className={styles.picker}>
      <div className={styles.pickerRow}>
        <Field label="From revision">
          {(control) => (
            <Select {...control} name="from" defaultValue={props.from} options={options} />
          )}
        </Field>
        <Field label="To revision">
          {(control) => (
            <Select {...control} name="to" defaultValue={props.to} options={options} />
          )}
        </Field>
      </div>
      <Button type="submit" variant="secondary">
        Compare
      </Button>
    </form>
  );
}
