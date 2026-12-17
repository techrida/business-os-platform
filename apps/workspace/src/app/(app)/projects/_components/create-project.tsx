'use client';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useRouter } from 'next/navigation';
import {
  CreateManualProjectBodySchema,
  PROJECT_BUSINESS_CATEGORIES,
  PROJECT_TYPES,
} from '@bos/contracts';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Textarea, Select } from '@/components/ui/field';
import { Combobox } from '@/components/ui/combobox';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { Alert } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { BUSINESS_CATEGORY_LABEL, canCreateProject, label, projectCommand } from '../_lib/model';
import { QuickCreateCustomer } from './quick-create-customer';
import styles from './projects.module.css';

const FIELD_MESSAGES: Record<string, string> = {
  name: 'Enter a project name (up to 200 characters)',
  type: 'Choose a project type',
  customerPartyId: 'Choose a customer or leave this empty for an internal project',
  projectManagerUserId: 'Choose a project manager',
  salesOrderId: 'Enter a valid sales order ID',
  description: 'Enter a description (up to 2,000 characters)',
};

export function CreateProject({
  roles,
  granted,
  canCreateCustomer,
  people,
  customers,
}: {
  roles: readonly string[];
  granted: boolean;
  canCreateCustomer: boolean;
  people: MemberOption[];
  customers: { value: string; label: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [addedCustomers, setAddedCustomers] = useState<typeof customers>([]);
  const [customer, setCustomer] = useState('');
  const [customerOpen, setCustomerOpen] = useState(false);
  const [newCustomer, setNewCustomer] = useState<string | null>(null);
  const customerRef = useRef<HTMLInputElement>(null);
  const key = useRef('');
  const clear = (field: string) => setErrors((previous) => ({ ...previous, [field]: '' }));
  if (!canCreateProject(roles, granted)) return null;
  return (
    <>
      <Button
        onClick={() => {
          key.current = crypto.randomUUID();
          setError('');
          setErrors({});
          setCustomer('');
          setCustomerOpen(false);
          setOpen(true);
        }}
      >
        Create Project
      </Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        locked={busy}
        title="Create Project"
        description="Create a customer or internal project without an accepted handover."
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="create-project" disabled={busy}>
              Create Project
            </Button>
          </>
        }
      >
        <form
          id="create-project"
          className={styles.stack}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const fields = Object.fromEntries(new FormData(form));
            const parsed = CreateManualProjectBodySchema.safeParse({
              ...fields,
              customerPartyId: fields.customerPartyId || null,
              salesOrderId: fields.salesOrderId || null,
              businessCategory: fields.businessCategory || null,
            });
            if (!parsed.success || (!customer && fields.salesOrderId)) {
              const next: Record<string, string> = {};
              if (!parsed.success) {
                for (const issue of parsed.error.issues) {
                  const field = String(issue.path[0]);
                  next[field] = FIELD_MESSAGES[field] ?? 'Check this field';
                }
              }
              if (!customer && fields.salesOrderId) {
                next.customerPartyId = 'Choose the customer for this sales order';
              }
              flushSync(() => setErrors(next));
              form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
              return;
            }
            void (async () => {
              setBusy(true);
              setError('');
              try {
                const created = await projectCommand(
                  '/api/projects',
                  'POST',
                  parsed.data,
                  key.current,
                );
                toast.success('Project created');
                setOpen(false);
                router.push(`/projects/${created.id}`);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Could not create project.');
                toast.error('Could not create project');
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          {error && (
            <Alert tone="error" role="alert">
              {error}
            </Alert>
          )}
          <Field label="Name" error={errors.name}>
            {(p) => (
              <Input {...p} name="name" required maxLength={200} onChange={() => clear('name')} />
            )}
          </Field>
          <Field label="Type" error={errors.type}>
            {(p) => (
              <Select
                {...p}
                name="type"
                defaultValue="service"
                options={PROJECT_TYPES.map((value) => ({ value, label: label(value) }))}
                onChange={() => clear('type')}
              />
            )}
          </Field>
          <Field label="Business category" optional>
            {(p) => (
              <Select
                {...p}
                name="businessCategory"
                defaultValue=""
                placeholder="Not set"
                options={PROJECT_BUSINESS_CATEGORIES.map((value) => ({
                  value,
                  label: BUSINESS_CATEGORY_LABEL[value],
                }))}
              />
            )}
          </Field>
          <Field label="Customer" optional error={errors.customerPartyId}>
            {(p) => (
              <Combobox
                id={p.id}
                labelledBy={p['aria-labelledby']}
                describedBy={p['aria-describedby']}
                invalid={Boolean(errors.customerPartyId)}
                inputRef={customerRef}
                name="customerPartyId"
                value={customer}
                onChange={(id) => {
                  setCustomer(id);
                  clear('customerPartyId');
                }}
                onInputChange={() => clear('customerPartyId')}
                open={customerOpen}
                onOpenChange={setCustomerOpen}
                placeholder="Internal project"
                searchIcon
                options={[
                  ...customers,
                  ...addedCustomers.filter(
                    (added) => !customers.some((c) => c.value === added.value),
                  ),
                ].map(({ value, label }) => ({ id: value, label }))}
                {...(canCreateCustomer
                  ? {
                      addOption: {
                        emptyLabel: 'Add Customer',
                        label: (name: string) => `Add Customer "${name}"`,
                        onAdd: setNewCustomer,
                      },
                    }
                  : {})}
              />
            )}
          </Field>
          <Field label="Project Manager" error={errors.projectManagerUserId}>
            {(p) => (
              <MemberPicker
                labelledBy={p['aria-labelledby']}
                describedBy={p['aria-describedby']}
                invalid={Boolean(errors.projectManagerUserId)}
                name="projectManagerUserId"
                people={people}
                required
                onChange={() => clear('projectManagerUserId')}
              />
            )}
          </Field>
          <Field label="Sales Order ID" optional error={errors.salesOrderId}>
            {(p) => (
              <Input
                {...p}
                name="salesOrderId"
                onChange={() => {
                  clear('salesOrderId');
                  clear('customerPartyId');
                }}
              />
            )}
          </Field>
          <Field label="Description" error={errors.description}>
            {(p) => (
              <Textarea
                {...p}
                name="description"
                required
                maxLength={2000}
                onChange={() => clear('description')}
              />
            )}
          </Field>
        </form>
      </Dialog>
      {canCreateCustomer && newCustomer !== null && (
        <QuickCreateCustomer
          name={newCustomer}
          onClose={() => setNewCustomer(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            customerRef.current?.focus();
          }}
          onCreated={(created) => {
            setAddedCustomers((previous) => [
              ...previous,
              { value: created.id, label: created.legalName },
            ]);
            setCustomer(created.id);
            clear('customerPartyId');
            setNewCustomer(null);
          }}
        />
      )}
    </>
  );
}
