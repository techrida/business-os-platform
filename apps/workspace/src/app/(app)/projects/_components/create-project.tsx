'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CreateManualProjectBodySchema, PROJECT_TYPES } from '@bos/contracts';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Textarea, Select } from '@/components/ui/field';
import { MemberPicker, type MemberOption } from '@/components/ui/member-picker';
import { Alert } from '@/components/ui/alert';
import { toast } from '@/components/ui/toast';
import { canCreateProject, label, projectCommand } from '../_lib/model';
import styles from './projects.module.css';

export function CreateProject({
  roles,
  granted,
  people,
  customers,
}: {
  roles: readonly string[];
  granted: boolean;
  people: MemberOption[];
  customers: { value: string; label: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const key = useRef('');
  if (!canCreateProject(roles, granted)) return null;
  return (
    <>
      <Button
        onClick={() => {
          key.current = crypto.randomUUID();
          setError('');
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
        description="Create a project without an accepted handover. Your reason will be recorded."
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
            const fields = Object.fromEntries(new FormData(event.currentTarget));
            const parsed = CreateManualProjectBodySchema.safeParse({
              ...fields,
              salesOrderId: fields.salesOrderId || null,
            });
            if (!parsed.success) {
              setError(parsed.error.issues.map((i) => i.message).join('. '));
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
          <Field label="Name">{(p) => <Input {...p} name="name" required maxLength={200} />}</Field>
          <Field label="Type">
            {(p) => (
              <Select
                {...p}
                name="type"
                defaultValue="service"
                options={PROJECT_TYPES.map((value) => ({ value, label: label(value) }))}
              />
            )}
          </Field>
          <Field label="Customer">
            {(p) => (
              <Select
                {...p}
                name="customerPartyId"
                required
                defaultValue=""
                placeholder="Choose customer"
                options={customers}
              />
            )}
          </Field>
          <Field label="Project Manager">
            {(p) => (
              <MemberPicker
                label="Project Manager"
                describedBy={p['aria-describedby']}
                name="projectManagerUserId"
                people={people}
                required
              />
            )}
          </Field>
          <Field label="Sales Order ID" optional>
            {(p) => <Input {...p} name="salesOrderId" />}
          </Field>
          <Field label="Reason">
            {(p) => <Textarea {...p} name="reason" required maxLength={2000} />}
          </Field>
        </form>
      </Dialog>
    </>
  );
}
