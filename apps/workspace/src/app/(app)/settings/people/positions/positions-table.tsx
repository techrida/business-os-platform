'use client';

import { useActionState } from 'react';
import type { PositionDto } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Th, Td } from '@/components/ui/table';
import { IDLE } from '../../action-state';
import { createPositionAction, retirePositionAction, updatePositionAction } from './actions';

type Department = { id: string; name: string };
function PositionForm({
  position,
  departments,
  idempotencyKey,
}: {
  position?: PositionDto;
  departments: readonly Department[];
  idempotencyKey: string;
}) {
  const [state, action, pending] = useActionState(
    position ? updatePositionAction : createPositionAction,
    IDLE,
  );
  return (
    <form noValidate action={action}>
      {position ? (
        <>
          <input type="hidden" name="positionId" value={position.id} />
          <input type="hidden" name="expectedVersion" value={position.version} />
        </>
      ) : (
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      )}
      <Field label="Title">
        {(control) => (
          <Input name="title" required defaultValue={position?.title ?? ''} {...control} />
        )}
      </Field>
      <Field label="Department">
        {(control) => (
          <Select
            name="departmentId"
            required
            defaultValue={position?.departmentId ?? ''}
            {...control}
          >
            <option value="">Choose a department</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label="Grade" optional>
        {(control) => <Input name="grade" defaultValue={position?.grade ?? ''} {...control} />}
      </Field>
      {state.status === 'error' ? <p role="alert">{state.message}</p> : null}
      <Button type="submit" disabled={pending}>
        {pending ? 'Saving' : 'Save'}
      </Button>
    </form>
  );
}
function RetireForm({ position }: { position: PositionDto }) {
  const [state, action, pending] = useActionState(retirePositionAction, IDLE);
  return (
    <form noValidate action={action}>
      <input type="hidden" name="positionId" value={position.id} />
      <input type="hidden" name="expectedVersion" value={position.version} />
      <Button type="submit" variant="secondary" disabled={pending}>
        Retire
      </Button>
      {state.status === 'error' ? <p role="alert">{state.message}</p> : null}
    </form>
  );
}

export function PositionsTable({
  positions,
  departments,
  idempotencyKey,
}: {
  positions: readonly PositionDto[];
  departments: readonly Department[];
  idempotencyKey: string;
}) {
  return (
    <>
      <Dialog title="Add position" trigger={<Button>Add position</Button>}>
        <PositionForm departments={departments} idempotencyKey={idempotencyKey} />
      </Dialog>
      {positions.length ? (
        <Table caption="Positions">
          <thead>
            <tr>
              <Th>Title</Th>
              <Th>Department</Th>
              <Th>People</Th>
              <Th pinned>Status</Th>
            </tr>
          </thead>
          <tbody>
            {positions.map((position) => (
              <tr key={position.id}>
                <Td>{position.title}</Td>
                <Td>{position.departmentName}</Td>
                <Td>{position.holders}</Td>
                <Td pinned>
                  <Badge tone={position.status === 'active' ? 'success' : 'neutral'}>
                    {position.status === 'active' ? 'Active' : 'Retired'}
                  </Badge>
                  {position.status === 'active' ? (
                    <>
                      <Dialog
                        title="Edit position"
                        trigger={<Button variant="secondary">Edit</Button>}
                      >
                        <PositionForm
                          position={position}
                          departments={departments}
                          idempotencyKey={idempotencyKey}
                        />
                      </Dialog>
                      <RetireForm position={position} />
                    </>
                  ) : null}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <EmptyState title="No positions yet" />
      )}
    </>
  );
}
