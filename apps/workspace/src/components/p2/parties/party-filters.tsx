'use client';

import { PARTY_ROLES } from '@bos/contracts/constants';

import { Checkbox } from '@/components/ui/checkbox';
import { FilterBar, useFilterNavigation } from '@/components/ui/filter-bar';
import { Select } from '@/components/ui/select';

import { ROLE_LABEL } from './model';
import styles from './parties.module.css';

function Controls({ role, incomplete }: { role: string | undefined; incomplete: boolean }) {
  const { setParam } = useFilterNavigation();
  return (
    <>
      <Select
        name="role"
        aria-label="Role"
        value={role ?? ''}
        options={[
          { value: '', label: 'All roles' },
          ...PARTY_ROLES.map((value) => ({ value, label: ROLE_LABEL[value] })),
        ]}
        onChange={(event) =>
          setParam('role', event.target.value === '' ? undefined : event.target.value)
        }
      />
      <label className={styles.check}>
        <Checkbox
          checked={incomplete}
          onCheckedChange={(next) => setParam('incomplete', next ? 'true' : undefined)}
        />
        Incomplete only
      </label>
      {incomplete ? <input type="hidden" name="incomplete" value="true" /> : null}
    </>
  );
}

/** The search box, role filter and incomplete filter of the shared parties list; the URL is the state. */
export function PartyFilters({
  role,
  incomplete,
  rows,
}: {
  role: string | undefined;
  incomplete: boolean;
  /** Kept in the URL by a no-JavaScript submit. */
  rows: number | undefined;
}) {
  return (
    <FilterBar
      search={{
        label: 'Search parties',
        placeholder: 'Legal name, party code, PAN/VAT or legacy code',
      }}
      preserve={{ rows: rows === undefined ? undefined : String(rows) }}
    >
      <Controls role={role} incomplete={incomplete} />
    </FilterBar>
  );
}
