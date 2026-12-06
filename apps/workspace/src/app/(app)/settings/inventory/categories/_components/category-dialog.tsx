'use client';

import type { CatalogCategoryView } from '@bos/contracts';
import { useActionState, useId, useRef, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/field';
import { toast } from '@/components/ui/toast';

import { IDLE, type ActionState } from '../../../action-state';
import { FormStatus } from '../../../ui';
import { createCategoryAction, setCategoryStatusAction, updateCategoryAction } from '../actions';
import styles from '../categories.module.css';

type CategoryProps =
  | { mode: 'create'; categories: readonly CatalogCategoryView[]; category?: undefined }
  | { mode: 'edit'; categories: readonly CatalogCategoryView[]; category: CatalogCategoryView };

/**
 * Add category (the page's primary button) or a row's Edit. Each opening makes its own Idempotency-Key (in the
 * click, never in the server render) and mounts a fresh dialog, so no earlier error shows.
 */
export function CategoryDialog(props: CategoryProps) {
  const [key, setKey] = useState<string | null>(null);
  const label = props.mode === 'edit' ? `${props.category.code} ${props.category.name}` : '';
  return (
    <>
      <Button
        variant={props.mode === 'create' ? 'primary' : 'secondary'}
        size={props.mode === 'create' ? undefined : 'small'}
        aria-label={props.mode === 'edit' ? `Edit ${label}` : undefined}
        onClick={() => setKey(crypto.randomUUID())}
      >
        {props.mode === 'create' ? 'Add category' : 'Edit'}
      </Button>
      {key !== null ? (
        <CategoryForm {...props} idempotencyKey={key} onClose={() => setKey(null)} />
      ) : null}
    </>
  );
}

function CategoryForm({
  mode,
  categories,
  category,
  idempotencyKey,
  onClose,
}: CategoryProps & { idempotencyKey: string; onClose: () => void }) {
  const formId = useId();
  const [code, setCode] = useState('');
  const [name, setName] = useState(category?.name ?? '');
  const [parentId, setParentId] = useState(category?.parentId ?? '');
  const [state, formAction, pending] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const action = mode === 'create' ? createCategoryAction : updateCategoryAction;
      const next = await action(previous, formData);
      if (next.status === 'ok') {
        toast.success(next.message);
        onClose();
      }
      return next;
    },
    IDLE,
  );
  const errors = state.fieldErrors ?? {};
  const parents = categories.filter((c) => c.id !== category?.id);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={mode === 'create' ? 'Add category' : 'Edit category'}
      size="small"
      locked={pending}
      closeOnOutsideClick={false}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={pending}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="submit" form={formId} disabled={pending} aria-busy={pending || undefined}>
            {mode === 'create' ? 'Save category' : 'Save changes'}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate action={formAction} className={styles.dialogForm}>
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
        {category ? (
          <>
            <input type="hidden" name="id" value={category.id} />
            <input type="hidden" name="expectedVersion" value={category.version} />
          </>
        ) : null}
        {mode === 'create' ? (
          <Field label="Code" hint="Fixed once added." error={errors.code}>
            {(control) => (
              <Input
                name="code"
                value={code}
                onChange={(event) => setCode(event.currentTarget.value)}
                autoComplete="off"
                required
                maxLength={40}
                {...control}
              />
            )}
          </Field>
        ) : null}
        <Field label="Name" error={errors.name}>
          {(control) => (
            <Input
              name="name"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              autoComplete="off"
              required
              maxLength={200}
              {...control}
            />
          )}
        </Field>
        <Field label="Parent category" error={errors.parentId}>
          {(control) => (
            <Select
              name="parentId"
              value={parentId}
              onChange={(event) => setParentId(event.target.value)}
              {...control}
            >
              <option value="">None</option>
              {parents.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <FormStatus state={state} pending={pending} successToast={false} />
      </form>
    </Dialog>
  );
}

/** One key per status button: kept across failed tries, renewed after a change succeeds. */
function useStatusKey() {
  const held = useRef<string | null>(null);
  return {
    current: () => (held.current ??= crypto.randomUUID()),
    renew: () => {
      held.current = null;
    },
  };
}

/** Retire asks first and says what keeps working; Restore is one press. Nothing is deleted. */
export function CategoryStatusButton({ category }: { category: CatalogCategoryView }) {
  const key = useStatusKey();
  const [pending, startTransition] = useTransition();
  const label = `${category.code} ${category.name}`;
  if (category.status === 'active') {
    return (
      <ConfirmDialog
        trigger={
          <Button type="button" variant="secondary" size="small" aria-label={`Retire ${label}`}>
            Retire
          </Button>
        }
        title={`Retire ${label}?`}
        description="Items in it keep it. It is no longer offered for new items."
        confirmLabel="Retire category"
        onConfirm={async () => {
          const result = await setCategoryStatusAction(
            category.id,
            'retired',
            category.version,
            key.current(),
          );
          if (result.status === 'error') {
            toast.error(result.message);
            return false;
          }
          key.renew();
          toast.success(result.message);
          return true;
        }}
      />
    );
  }
  return (
    <Button
      type="button"
      variant="secondary"
      size="small"
      aria-label={`Restore ${label}`}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={() =>
        startTransition(async () => {
          const result = await setCategoryStatusAction(
            category.id,
            'active',
            category.version,
            key.current(),
          );
          if (result.status === 'error') toast.error(result.message);
          else {
            key.renew();
            toast.success(result.message);
          }
        })
      }
    >
      Restore
    </Button>
  );
}
