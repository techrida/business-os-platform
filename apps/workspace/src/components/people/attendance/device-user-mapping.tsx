'use client';

import type {
  AttendanceDeviceDto,
  AttendanceDeviceUserDto,
  UnmappedDeviceUserDto,
} from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import {
  createMappingAction,
  updateMappingAction,
} from '@/app/(app)/settings/people/attendance/actions';
import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Dialog } from '@/components/ui/dialog';
import { EmployeePicker, type EmployeeOption } from '@/components/ui/employee-picker';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input, Select } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { when } from '@/lib/kernel-format';

import admin from './attendance-admin.module.css';

export const MAPPING_FORM_ID = 'attendance-mapping-form';

const noSubscription = () => () => {};
const readToday = () => kathmanduDateString(new Date());
const readTodayOnServer = () => '';

export interface DeviceUserMappingProps {
  mappings: readonly AttendanceDeviceUserDto[];
  unmapped: readonly UnmappedDeviceUserDto[];
  devices: readonly AttendanceDeviceDto[];
  employees: readonly EmployeeOption[];
}

export interface MappingFormProps {
  mapping?: AttendanceDeviceUserDto | undefined;
  preset?: { deviceId: string; deviceUserId: string } | undefined;
  devices: readonly AttendanceDeviceDto[];
  employees: readonly EmployeeOption[];
  onDone?: (() => void) | undefined;
}

/** Maps one device user id to an employee for a date range; all devices when no device is chosen. */
export function MappingForm({
  mapping,
  preset,
  devices,
  employees,
  onDone,
}: MappingFormProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    mapping ? updateMappingAction : createMappingAction,
    IDLE,
  );
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.status === 'ok') onDone?.();
  }, [state, onDone]);
  useEffect(() => {
    if (Object.keys(state.fieldErrors ?? {}).length === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state]);

  const errors = state.fieldErrors ?? {};
  const kept: Record<string, string> = state.status === 'error' ? (state.fields ?? {}) : {};
  // The Kathmandu day, computed after mount so the server and client markup agree.
  const today = useSyncExternalStore(noSubscription, readToday, readTodayOnServer);
  const activeDevices = devices.filter((device) => device.status === 'active');

  return (
    <form
      ref={formRef}
      id={MAPPING_FORM_ID}
      aria-label={mapping ? 'Edit mapping' : 'Map device user'}
      action={formAction}
      noValidate
    >
      {mapping ? (
        <>
          <input type="hidden" name="id" value={mapping.id} />
          <input type="hidden" name="expectedVersion" value={mapping.version} />
          <p>Device: {mapping.deviceName ?? 'All devices'}</p>
          <p>Device user: {mapping.deviceUserId}</p>
        </>
      ) : (
        <>
          <Field label="Device" error={errors.deviceId}>
            {(control) => (
              <Select
                {...control}
                name="deviceId"
                defaultValue={kept.deviceId ?? preset?.deviceId ?? ''}
              >
                <option value="">All devices</option>
                {activeDevices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Device user id" error={errors.deviceUserId}>
            {(control) => (
              <Input
                {...control}
                name="deviceUserId"
                maxLength={40}
                required
                autoComplete="off"
                defaultValue={kept.deviceUserId ?? preset?.deviceUserId ?? ''}
              />
            )}
          </Field>
        </>
      )}
      <Field label="Employee" error={errors.employeeId}>
        {(control) => (
          <EmployeePicker
            name="employeeId"
            employees={employees}
            required
            labelledBy={control['aria-labelledby']}
            describedBy={control['aria-describedby']}
            defaultValue={kept.employeeId ?? mapping?.employeeId ?? ''}
          />
        )}
      </Field>
      <Field label="From" error={errors.effectiveFrom}>
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveFrom"
            defaultValue={kept.effectiveFrom ?? mapping?.effectiveFrom ?? today}
            required
            validation="aria"
            key={today}
          />
        )}
      </Field>
      <Field
        label="To"
        optional
        hint="Leave empty for no end. When a device id is given to someone else, end the old mapping first."
        error={errors.effectiveTo}
      >
        {(control) => (
          <DatePicker
            {...control}
            name="effectiveTo"
            defaultValue={kept.effectiveTo ?? mapping?.effectiveTo ?? undefined}
            validation="aria"
          />
        )}
      </Field>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

function MapUnmappedButton({
  user,
  devices,
  employees,
}: {
  user: UnmappedDeviceUserDto;
} & Pick<DeviceUserMappingProps, 'devices' | 'employees'>): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label={`Map ${user.deviceUserId} on ${user.deviceName}`}>
          Map
        </Button>
      }
      title="Map device user"
      footer={
        <Button type="submit" form={MAPPING_FORM_ID}>
          Save
        </Button>
      }
    >
      <MappingForm
        preset={{ deviceId: user.deviceId, deviceUserId: user.deviceUserId }}
        devices={devices}
        employees={employees}
        onDone={() => {
          setOpen(false);
          toast.success('Device user mapped.');
        }}
      />
    </Dialog>
  );
}

function EditMappingButton({
  mapping,
  devices,
  employees,
}: {
  mapping: AttendanceDeviceUserDto;
} & Pick<DeviceUserMappingProps, 'devices' | 'employees'>): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label={`Edit mapping for device user ${mapping.deviceUserId}`}>
          Edit
        </Button>
      }
      title="Edit mapping"
      footer={
        <Button type="submit" form={MAPPING_FORM_ID}>
          Save
        </Button>
      }
    >
      <MappingForm
        mapping={mapping}
        devices={devices}
        employees={employees}
        onDone={() => {
          setOpen(false);
          toast.success('Mapping saved.');
        }}
      />
    </Dialog>
  );
}

export function DeviceUserMapping({
  mappings,
  unmapped,
  devices,
  employees,
}: DeviceUserMappingProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={
          <Button disabledReason={devices.length === 0 ? 'Add a device first' : undefined}>
            Map user
          </Button>
        }
        title="Map device user"
        footer={
          <Button type="submit" form={MAPPING_FORM_ID}>
            Save
          </Button>
        }
      >
        <MappingForm
          devices={devices}
          employees={employees}
          onDone={() => {
            setOpen(false);
            toast.success('Device user mapped.');
          }}
        />
      </Dialog>
      {unmapped.length > 0 ? (
        <>
          <h3>Unmapped device users</h3>
          <Table caption="Unmapped device users">
            <thead>
              <tr>
                <Th>Device</Th>
                <Th>Device user</Th>
                <Th align="end">Punches</Th>
                <Th>First punch</Th>
                <Th>Last punch</Th>
                <Th align="end">
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {unmapped.map((user) => (
                <tr key={`${user.deviceId}:${user.deviceUserId}`}>
                  <Td>{user.deviceName}</Td>
                  <Td>{user.deviceUserId}</Td>
                  <Td align="end">{user.punches}</Td>
                  <Td>{when(user.firstPunchAt, 'datetime')}</Td>
                  <Td>{when(user.lastPunchAt, 'datetime')}</Td>
                  <Td align="end">
                    <MapUnmappedButton user={user} devices={devices} employees={employees} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      ) : null}
      {mappings.length === 0 ? (
        <EmptyState title="No device users mapped yet" headingLevel={3} />
      ) : (
        <Table caption="Device users">
          <thead>
            <tr>
              <Th>Device</Th>
              <Th>Device user</Th>
              <Th>Employee</Th>
              <Th>From</Th>
              <Th>To</Th>
              <Th align="end">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {mappings.map((mapping) => (
              <tr key={mapping.id}>
                <Td>{mapping.deviceName ?? 'All devices'}</Td>
                <Td>{mapping.deviceUserId}</Td>
                <Td>
                  <div>{mapping.employee.displayName}</div>
                  <div className={admin.muted}>{mapping.employee.employeeNo}</div>
                </Td>
                <Td>{when(mapping.effectiveFrom, 'date')}</Td>
                <Td>{mapping.effectiveTo === null ? 'Open' : when(mapping.effectiveTo, 'date')}</Td>
                <Td align="end">
                  <EditMappingButton mapping={mapping} devices={devices} employees={employees} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
