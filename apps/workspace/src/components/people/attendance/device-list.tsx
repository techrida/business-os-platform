'use client';

import type { AttendanceDeviceDto } from '@bos/contracts';
import { useActionState, useEffect, useRef, useState } from 'react';

import {
  createDeviceAction,
  setDeviceStatusAction,
  updateDeviceAction,
} from '@/app/(app)/settings/people/attendance/actions';
import { IDLE, type ActionState } from '@/app/(app)/settings/action-state';
import { FormStatus } from '@/app/(app)/settings/ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field, Input } from '@/components/ui/field';
import { Table, Td, Th } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { when } from '@/lib/kernel-format';

import { ATTENDANCE_DEVICE_STATUS_LABELS } from '../labels/attendance';

export const DEVICE_FORM_ID = 'attendance-device-form';

export interface DeviceListProps {
  devices: readonly AttendanceDeviceDto[];
}

export interface DeviceFormProps {
  device?: AttendanceDeviceDto | undefined;
  onDone?: (() => void) | undefined;
}

/** The device form: create a file-import device, or edit its name, serial, model and location. */
export function DeviceForm({ device, onDone }: DeviceFormProps): React.JSX.Element {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    device ? updateDeviceAction : createDeviceAction,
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
  const value = (name: string, own: string | null | undefined): string => kept[name] ?? own ?? '';

  return (
    <form
      ref={formRef}
      id={DEVICE_FORM_ID}
      aria-label={device ? `Edit ${device.name}` : 'Add device'}
      action={formAction}
      noValidate
    >
      {device ? (
        <>
          <input type="hidden" name="id" value={device.id} />
          <input type="hidden" name="expectedVersion" value={device.version} />
        </>
      ) : null}
      <Field label="Name" error={errors.name}>
        {(control) => (
          <Input
            {...control}
            name="name"
            maxLength={120}
            required
            autoComplete="off"
            defaultValue={value('name', device?.name)}
          />
        )}
      </Field>
      <Field label="Serial number" error={errors.serialNo}>
        {(control) => (
          <Input
            {...control}
            name="serialNo"
            maxLength={80}
            required
            autoComplete="off"
            defaultValue={value('serialNo', device?.serialNo)}
          />
        )}
      </Field>
      <Field label="Model" optional error={errors.model}>
        {(control) => (
          <Input
            {...control}
            name="model"
            maxLength={80}
            autoComplete="off"
            defaultValue={value('model', device?.model)}
          />
        )}
      </Field>
      <Field
        label="Location"
        optional
        hint="Where the device hangs, for example Front door."
        error={errors.location}
      >
        {(control) => (
          <Input
            {...control}
            name="location"
            maxLength={160}
            autoComplete="off"
            defaultValue={value('location', device?.location)}
          />
        )}
      </Field>
      <FormStatus state={state} pending={pending} />
    </form>
  );
}

function EditDeviceButton({ device }: { device: AttendanceDeviceDto }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" aria-label={`Edit ${device.name}`}>
          Edit
        </Button>
      }
      title={`Edit ${device.name}`}
      footer={
        <Button type="submit" form={DEVICE_FORM_ID}>
          Save
        </Button>
      }
    >
      <DeviceForm
        device={device}
        onDone={() => {
          setOpen(false);
          toast.success('Device saved.');
        }}
      />
    </Dialog>
  );
}

function RetireDeviceButton({ device }: { device: AttendanceDeviceDto }): React.JSX.Element {
  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" aria-label={`Retire ${device.name}`}>
          Retire
        </Button>
      }
      title="Retire this device?"
      description={`${device.name} can no longer receive imports. Its punches stay.`}
      confirmLabel="Retire"
      destructive
      onConfirm={async () => {
        const state = await setDeviceStatusAction(device.id, device.version, 'retired');
        if (state.status === 'ok') {
          toast.success(state.message);
          return undefined;
        }
        toast.error(state.message);
        return false;
      }}
    />
  );
}

function ReactivateDeviceButton({ device }: { device: AttendanceDeviceDto }): React.JSX.Element {
  const [pending, setPending] = useState(false);
  const reactivate = async () => {
    setPending(true);
    try {
      const state = await setDeviceStatusAction(device.id, device.version, 'active');
      if (state.status === 'ok') toast.success(state.message);
      else toast.error(state.message);
    } finally {
      setPending(false);
    }
  };
  return (
    <Button
      variant="ghost"
      aria-label={`Make ${device.name} active`}
      disabled={pending}
      onClick={() => void reactivate()}
    >
      Make active
    </Button>
  );
}

export function DeviceList({ devices }: DeviceListProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        trigger={<Button>Add device</Button>}
        title="Add device"
        footer={
          <Button type="submit" form={DEVICE_FORM_ID}>
            Save
          </Button>
        }
      >
        <DeviceForm
          onDone={() => {
            setOpen(false);
            toast.success('Device saved.');
          }}
        />
      </Dialog>
      {devices.length === 0 ? (
        <EmptyState title="No devices yet" headingLevel={3}>
          Add each attendance device with the serial number printed on it.
        </EmptyState>
      ) : (
        <Table caption="Devices">
          <thead>
            <tr>
              <Th>Name</Th>
              <Th>Serial number</Th>
              <Th>Location</Th>
              <Th>Last import</Th>
              <Th>Status</Th>
              <Th align="end">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {devices.map((device) => (
              <tr key={device.id}>
                <Td>{device.name}</Td>
                <Td>{device.serialNo}</Td>
                <Td>{device.location ?? '—'}</Td>
                <Td>
                  {device.lastImportAt === null ? 'Never' : when(device.lastImportAt, 'datetime')}
                </Td>
                <Td>
                  <Badge tone={device.status === 'active' ? 'success' : 'neutral'}>
                    {ATTENDANCE_DEVICE_STATUS_LABELS[device.status]}
                  </Badge>
                </Td>
                <Td align="end">
                  <EditDeviceButton device={device} />{' '}
                  {device.status === 'active' ? (
                    <RetireDeviceButton device={device} />
                  ) : (
                    <ReactivateDeviceButton device={device} />
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
