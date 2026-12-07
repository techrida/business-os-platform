'use client';

import type { PerformanceCycleDetailDto } from '@bos/contracts';

import {
  addEveryoneAction,
  addParticipantAction,
  removeParticipantAction,
} from '@/app/(app)/performance/cycles/actions';
import { Button } from '@/components/ui/button';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { Table, Td, Th } from '@/components/ui/table';

import styles from './performance-admin.module.css';

// Who takes part in a review cycle (P7 unit H24): add one, add everyone or remove one while the cycle is a draft.

export interface CycleParticipantsProps {
  cycle: PerformanceCycleDetailDto;
  employees: readonly EmployeeOption[];
}

export function CycleParticipants({ cycle, employees }: CycleParticipantsProps): React.JSX.Element {
  const draft = cycle.status === 'draft';
  const taken = new Set(cycle.participantList.map((p) => p.id));
  const current = [...taken].join(',');
  const hidden = (
    <>
      <input type="hidden" name="id" value={cycle.id} />
      <input type="hidden" name="expectedVersion" value={cycle.version} />
      <input type="hidden" name="current" value={current} />
    </>
  );
  return (
    <div className={styles.section}>
      {draft ? (
        <div className={styles.row}>
          <form
            noValidate
            aria-label="Add participant"
            action={addParticipantAction}
            className={styles.row}
          >
            {hidden}
            <EmployeePicker
              label="Participant"
              name="employeeId"
              employees={employees.filter((e) => !taken.has(e.id))}
            />
            <Button type="submit">Add participant</Button>
          </form>
          <form noValidate aria-label="Add everyone" action={addEveryoneAction}>
            {hidden}
            <Button type="submit" variant="secondary">
              Add everyone
            </Button>
          </form>
        </div>
      ) : null}
      {cycle.participantList.length === 0 ? (
        <p className={styles.muted}>No participants yet.</p>
      ) : (
        <Table caption="Participants">
          <thead>
            <tr>
              <Th>Employee</Th>
              <Th>Employee number</Th>
              {draft ? (
                <Th align="end">
                  <span className="sr-only">Actions</span>
                </Th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {cycle.participantList.map((p) => (
              <tr key={p.id}>
                <Td>{p.displayName}</Td>
                <Td>{p.employeeNo}</Td>
                {draft ? (
                  <Td align="end">
                    <form noValidate action={removeParticipantAction}>
                      {hidden}
                      <input type="hidden" name="employeeId" value={p.id} />
                      <Button
                        type="submit"
                        variant="ghost"
                        size="small"
                        aria-label={`Remove ${p.displayName}`}
                      >
                        Remove
                      </Button>
                    </form>
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
