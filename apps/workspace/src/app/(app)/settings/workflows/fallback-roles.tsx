'use client';

import type { RoleKey } from '@bos/contracts';
import type { ReactElement } from 'react';

/** The ordered fallback roles of a department_head or fact_user step: one select per role, 1 to 4 roles. */
export function FallbackRoles(_props: {
  title: string;
  roles: readonly RoleKey[];
  onChange: (next: RoleKey[]) => void;
}): ReactElement {
  throw new Error('not implemented');
}
