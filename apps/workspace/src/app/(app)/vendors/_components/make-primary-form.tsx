'use client';

import type { JSX } from 'react';

export interface MakePrimaryFormProps {
  vendorId: string;
  contactId: string;
  contactName: string;
  version: number;
  idempotencyKey: string;
}

/** The `Make primary` button of one contact on the vendor page. */
export function MakePrimaryForm(props: MakePrimaryFormProps): JSX.Element | null {
  void props;
  return null;
}
