import type { QuotationDetail, QuotationVersionDto } from '@bos/contracts';

import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';

import styles from './compare.module.css';

export function RevisionPicker({
  versions,
  from,
  to,
}: {
  versions: readonly QuotationVersionDto[];
  from: string;
  to: string;
}) {
  const options = [...versions]
    .sort((a, b) => b.revisionNo - a.revisionNo)
    .map((version) => ({ value: version.id, label: `Rev ${version.revisionNo}` }));
  return (
    <form method="get" noValidate className={styles.picker}>
      <Field label="From revision">
        {(control) => <Select {...control} name="from" defaultValue={from} options={options} />}
      </Field>
      <Field label="To revision">
        {(control) => <Select {...control} name="to" defaultValue={to} options={options} />}
      </Field>
      <Button type="submit" variant="secondary" className={styles.submit}>
        Compare
      </Button>
    </form>
  );
}

/** A valid URL pair wins; otherwise compare the current revision with its predecessor. */
export function pickRevisions(
  detail: QuotationDetail,
  from: string | undefined,
  to: string | undefined,
): { from: QuotationVersionDto; to: QuotationVersionDto } | null {
  const versions = detail.versions;
  if (versions.length < 2) return null;
  const find = (id: string | undefined) =>
    id === undefined ? undefined : versions.find((v) => v.id.toLowerCase() === id.toLowerCase());
  const a = find(from);
  const b = find(to);
  if (a && b && a.id.toLowerCase() !== b.id.toLowerCase()) return { from: a, to: b };
  const current = find(detail.quotation.currentVersionId);
  if (!current) return null;
  const previous =
    find(current.supersedesVersionId ?? undefined) ??
    [...versions]
      .filter((v) => v.revisionNo < current.revisionNo)
      .sort((x, y) => y.revisionNo - x.revisionNo)[0];
  return previous && previous.id !== current.id ? { from: previous, to: current } : null;
}
