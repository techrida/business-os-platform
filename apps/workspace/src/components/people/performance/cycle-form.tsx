'use client';

import type { PerformanceCycleDto } from '@bos/contracts';
import type { ReactNode } from 'react';

// The create and edit form of a review cycle (P7 unit H24), and the confirm-then-post button its pages share.

export interface CycleFormProps {
  versions: readonly { id: string; label: string }[];
  cycle?: PerformanceCycleDto | undefined;
}

export function CycleForm(_props: CycleFormProps): React.JSX.Element {
  throw new Error('not implemented');
}

export interface ConfirmSubmitProps {
  /** A Server Action, or a `useActionState` dispatcher. */
  action: (formData: FormData) => void | Promise<void>;
  /** Hidden fields the form posts. */
  fields: Readonly<Record<string, string>>;
  /** The trigger button's text. */
  label: string;
  title: string;
  description?: string | undefined;
  confirmLabel: string;
  destructive?: boolean | undefined;
  variant?: 'primary' | 'secondary' | undefined;
  children?: ReactNode;
}

/** A button that asks first, then posts a form of hidden fields. */
export function ConfirmSubmit(_props: ConfirmSubmitProps): React.JSX.Element {
  throw new Error('not implemented');
}
