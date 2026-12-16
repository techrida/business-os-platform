'use client';

import { useActionState, useState } from 'react';

import { Alert } from '@/components/ui/alert';
import { Button, LinkButton } from '@/components/ui/button';
import { Checkbox, Radio, RadioGroup } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { MultiSelect } from '@/components/ui/multi-select';
import { LocationPicker, WarehousePicker } from '@/components/supply/warehouse-picker';

import { createCountAction, type CountFormState } from '../actions';
import styles from '../counts.module.css';

export interface CountFormProps {
  blindDefault: boolean;
  categories: { id: string; code: string; name: string }[];
  idempotencyKey: string;
}

export function CountForm({ blindDefault, categories, idempotencyKey }: CountFormProps) {
  const [state, action, pending] = useActionState<CountFormState, FormData>(createCountAction, {
    key: idempotencyKey,
  });
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [scopeKind, setScopeKind] = useState('all');
  const [locations, setLocations] = useState<string[]>(['']);
  const [blind, setBlind] = useState(blindDefault);

  return (
    <form noValidate action={action} className={styles.form}>
      {state.error ? (
        <Alert tone="error" role="alert">
          {state.error}
        </Alert>
      ) : null}
      <input type="hidden" name="idempotencyKey" value={state.key} />
      <Field label="Warehouse">
        {() => <WarehousePicker name="warehouseId" value={warehouseId} onChange={setWarehouseId} />}
      </Field>
      <Field label="Scope">
        {(control) => (
          <RadioGroup
            aria-labelledby={control['aria-labelledby']}
            aria-describedby={control['aria-describedby']}
            name="scopeKind"
            value={scopeKind}
            onValueChange={setScopeKind}
            className={styles.scopeOptions}
          >
            {[
              ['all', 'Everything'],
              ['locations', 'Chosen locations'],
              ['categories', 'Chosen categories'],
            ].map(([value, label]) => (
              <label key={value} className={styles.choice}>
                <Radio value={value!} />
                {label}
              </label>
            ))}
          </RadioGroup>
        )}
      </Field>
      {scopeKind === 'locations' ? (
        <div className={styles.locations} aria-label="Chosen locations">
          {locations.map((locationId, index) => (
            <div key={index} className={styles.locationRow}>
              <LocationPicker
                name="locationIds"
                label={`Location ${index + 1}`}
                warehouseId={warehouseId}
                value={locationId || null}
                kinds={['storage', 'quarantine']}
                onChange={(value) =>
                  setLocations((current) =>
                    current.map((item, i) => (i === index ? (value ?? '') : item)),
                  )
                }
              />
              {locations.length > 1 ? (
                <Button
                  type="button"
                  variant="tertiary"
                  aria-label={`Remove location ${index + 1}`}
                  onClick={() => setLocations((current) => current.filter((_, i) => i !== index))}
                >
                  Remove
                </Button>
              ) : null}
            </div>
          ))}
          <div>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setLocations((current) => [...current, ''])}
            >
              Add location
            </Button>
          </div>
        </div>
      ) : null}
      {scopeKind === 'categories' ? (
        <MultiSelect
          name="categoryIds"
          label="Categories"
          options={categories.map(({ id, code, name }) => ({
            value: id,
            label: `${code} ${name}`,
          }))}
          allLabel="Choose categories"
          pluralLabel="categories"
        />
      ) : null}
      <label className={styles.choice}>
        <Checkbox name="blind" value="1" checked={blind} onCheckedChange={setBlind} />
        Hide the system quantity while counting
      </label>
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Creating…' : 'Create count'}
        </Button>
        <LinkButton href="/inventory/counts" variant="secondary">
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}
