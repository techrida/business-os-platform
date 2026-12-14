'use client';
import { useActionState, useState } from 'react';
import Link from 'next/link';
import type { AssetAssignmentDto, FixedAssetDetailDto } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Field } from '@/components/ui/field';
import { Table, Th, Td } from '@/components/ui/table';
import { Radio, RadioGroup } from '@/components/ui/checkbox';
import { Select } from '@/components/ui/select';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { ExampleBadge } from '@/components/ui/example-badge';
import { money } from '@/lib/kernel-format';
import { activateAssetAction, assignAssetAction, updateAssetAction } from '../[id]/actions';
import { ASSET_STATUS_LABELS, HOLDER_KIND_LABELS, type ActionState } from '../_lib/model';
function AssignmentRows({ items }: { items: AssetAssignmentDto[] }) {
  return items.length ? (
    <Table caption="Holder history">
      <thead>
        <tr>
          <Th>Holder</Th>
          <Th>Kind</Th>
          <Th>From</Th>
          <Th>To</Th>
          <Th>Note</Th>
          <Th>Recorded by</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((x) => (
          <tr key={x.id}>
            <Td>{x.holderName}</Td>
            <Td>{HOLDER_KIND_LABELS[x.holderKind]}</Td>
            <Td>{x.fromDate}</Td>
            <Td>{x.toDate ?? 'Now'}</Td>
            <Td>{x.note ?? '—'}</Td>
            <Td>{x.createdByName}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  ) : (
    <p>Not assigned yet.</p>
  );
}
export function AssetDetail({
  asset,
  employees = [],
  departments = [],
  canWrite = true,
  today,
}: {
  asset: FixedAssetDetailDto;
  employees?: readonly EmployeeOption[];
  departments?: readonly { id: string; name: string }[];
  canWrite?: boolean;
  today: string;
}) {
  const [holderKind, setHolderKind] = useState(
    employees.length ? 'employee' : departments.length ? 'department' : 'location',
  );
  const [state, assign, pending] = useActionState(assignAssetAction, {
    status: 'idle',
  } as ActionState);
  const [activateState, activate, activatePending] = useActionState(activateAssetAction, {
    status: 'idle',
  } as ActionState);
  const [editState, edit, editPending] = useActionState(updateAssetAction, {
    status: 'idle',
  } as ActionState);
  return (
    <>
      <section>
        <h2>Details</h2>
        <dl>
          <dt>Class</dt>
          <dd>
            {asset.assetClassName} <ExampleBadge reviewed={!asset.assetClassIsExample} />
          </dd>
          <dt>Cost</dt>
          <dd>{money(asset.cost, 'NPR')}</dd>
          <dt>Depreciation already taken</dt>
          <dd>{money(asset.accumulatedNpr, 'NPR')}</dd>
          <dt>Net value</dt>
          <dd>{money(asset.netBookValueNpr, 'NPR')}</dd>
          <dt>Date acquired</dt>
          <dd>{asset.acquiredOn}</dd>
          <dt>In use since</dt>
          <dd>{asset.inServiceOn ?? '—'}</dd>
          <dt>Serial number</dt>
          <dd>{asset.serialNo ?? '—'}</dd>
          <dt>Location</dt>
          <dd>{asset.location ?? '—'}</dd>
          <dt>Status</dt>
          <dd>
            <Badge tone={asset.status === 'active' ? 'success' : 'neutral'}>
              {ASSET_STATUS_LABELS[asset.status]}
            </Badge>
          </dd>
        </dl>
      </section>
      <section>
        <h2>Source</h2>
        {asset.source.purchaseOrderId || asset.source.receiptId || asset.source.vendorBillId ? (
          <ul>
            {asset.source.purchaseOrderId ? (
              <li>
                Purchase order{' '}
                <Link href={`/procurement/orders/${asset.source.purchaseOrderId}`}>
                  {asset.source.purchaseOrderNumber}
                </Link>
              </li>
            ) : null}
            {asset.source.receiptId ? (
              <li>
                Goods receipt{' '}
                <Link href={`/procurement/receipts/${asset.source.receiptId}`}>
                  {asset.source.receiptNumber}
                </Link>
              </li>
            ) : null}
            {asset.source.vendorBillId ? (
              <li>
                Bill{' '}
                <Link href={`/payables/bills/${asset.source.vendorBillId}`}>
                  {asset.source.vendorBillNumber}
                </Link>
              </li>
            ) : null}
          </ul>
        ) : (
          <p>Added by hand.</p>
        )}
      </section>
      <section>
        <h2>Holders</h2>
        <AssignmentRows items={asset.assignments} />
      </section>
      {canWrite && asset.status !== 'disposed' ? (
        <>
          <details>
            <summary>Put into use</summary>
            <form action={activate} noValidate>
              <input type="hidden" name="id" value={asset.id} />
              <input type="hidden" name="expectedVersion" value={asset.version} />
              <Field label="In use since">
                {(c) => <DatePicker {...c} name="inServiceOn" required defaultValue={today} />}
              </Field>
              {activateState.status === 'error' ? (
                <p role="alert">{activateState.message}</p>
              ) : null}
              <Button type="submit" disabled={activatePending}>
                Put into use
              </Button>
            </form>
          </details>
          <details>
            <summary>Edit asset</summary>
            <form action={edit} noValidate>
              <input type="hidden" name="id" value={asset.id} />
              <input type="hidden" name="expectedVersion" value={asset.version} />
              <label>
                Name
                <input name="name" defaultValue={asset.name} />
              </label>
              <label>
                Serial number
                <input name="serialNo" defaultValue={asset.serialNo ?? ''} />
              </label>
              <label>
                Location
                <input name="location" defaultValue={asset.location ?? ''} />
              </label>
              {asset.status === 'draft' ? (
                <>
                  <Field label="Date acquired">
                    {(c) => (
                      <DatePicker
                        {...c}
                        name="acquiredOn"
                        defaultValue={asset.acquiredOn}
                        required
                      />
                    )}
                  </Field>
                  <label>
                    Cost
                    <input name="cost" defaultValue={asset.cost} />
                  </label>
                  <label>
                    Depreciation
                    <input name="openingAccumulated" defaultValue={asset.openingAccumulated} />
                  </label>
                </>
              ) : null}
              {editState.status === 'error' ? <p role="alert">{editState.message}</p> : null}
              <Button type="submit" disabled={editPending}>
                Save
              </Button>
            </form>
          </details>
        </>
      ) : null}
      {canWrite && asset.status !== 'disposed' ? (
        <details>
          <summary>Assign</summary>
          <form action={assign} noValidate>
            <input type="hidden" name="id" value={asset.id} />
            <input type="hidden" name="expectedVersion" value={asset.version} />
            <fieldset>
              <legend>Holder kind</legend>
              <RadioGroup
                name="holderKind"
                value={holderKind}
                onValueChange={setHolderKind}
                aria-label="Holder kind"
              >
                {employees.length ? (
                  <label>
                    <Radio value="employee" />
                    Person
                  </label>
                ) : null}
                {departments.length ? (
                  <label>
                    <Radio value="department" />
                    Department
                  </label>
                ) : null}
                <label>
                  <Radio value="location" />
                  Place
                </label>
              </RadioGroup>
            </fieldset>
            {holderKind === 'employee' ? (
              <Field label="Person">
                {(c) => (
                  <EmployeePicker
                    name="holderId"
                    employees={employees}
                    required
                    label="Person"
                    labelledBy={c['aria-labelledby']}
                    describedBy={c['aria-describedby']}
                    invalid={Boolean(c['aria-invalid'])}
                  />
                )}
              </Field>
            ) : holderKind === 'department' ? (
              <Field label="Department">
                {(c) => (
                  <Select {...c} name="holderId" required>
                    <option value="">Choose a department</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : (
              <Field label="Place">{(c) => <input {...c} name="holderLabel" required />}</Field>
            )}
            <Field label="From">
              {(c) => <DatePicker {...c} name="fromDate" required defaultValue={today} />}
            </Field>
            <label>
              Note
              <input name="note" />
            </label>
            {state.status === 'error' ? <p role="alert">{state.message}</p> : null}
            <Button type="submit" disabled={pending}>
              Assign
            </Button>
          </form>
        </details>
      ) : null}
    </>
  );
}
