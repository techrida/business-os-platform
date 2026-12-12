'use client';

import { ROLE_KEYS, type RoleKey } from '@bos/contracts';
import { useId, type ReactElement } from 'react';

import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/field';

import styles from './editor.module.css';
import { roleLabel } from './labels';
import { MAX_FALLBACK_ROLES } from './spec-form';

/** The ordered fallback roles of a department_head or fact_user step: one select per role, 1 to 4 roles. */
export function FallbackRoles({
  title,
  roles,
  onChange,
}: {
  title: string;
  roles: readonly RoleKey[];
  onChange: (next: RoleKey[]) => void;
}): ReactElement {
  const titleId = useId();
  const nextRole = ROLE_KEYS.find((r) => !roles.includes(r));
  return (
    <div role="group" aria-labelledby={titleId} className={styles.subgroup}>
      <p id={titleId} className={styles.subgroupTitle}>
        {title}
      </p>
      {roles.map((role, n) => (
        <div key={n} className={styles.grid}>
          <Field label={`Fallback role ${n + 1}`}>
            {(control) => (
              <Select
                {...control}
                value={role}
                onChange={(e) =>
                  onChange(roles.map((r, m) => (m === n ? (e.target.value as RoleKey) : r)))
                }
              >
                {ROLE_KEYS.map((r) => (
                  <option key={r} value={r}>
                    {roleLabel(r)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {roles.length > 1 ? (
            <div className={styles.addRow}>
              <Button
                size="small"
                variant="ghost"
                onClick={() => onChange(roles.filter((_, m) => m !== n))}
              >
                Remove<span className="sr-only"> fallback role {n + 1}</span>
              </Button>
            </div>
          ) : null}
        </div>
      ))}
      {roles.length < MAX_FALLBACK_ROLES && nextRole !== undefined ? (
        <div className={styles.addRow}>
          <Button size="small" variant="secondary" onClick={() => onChange([...roles, nextRole])}>
            Add fallback role
          </Button>
        </div>
      ) : null}
    </div>
  );
}
