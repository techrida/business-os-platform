'use client';

import type { MergeField } from '@bos/contracts';

import { Button } from '@/components/ui/button';

export function InsertFieldMenu(_props: {
  fields: readonly MergeField[];
  onInsert: (token: string) => void;
  disabled: boolean;
}) {
  return (
    <Button variant="tertiary" size="small" disabled={_props.disabled}>
      Insert field
    </Button>
  );
}
