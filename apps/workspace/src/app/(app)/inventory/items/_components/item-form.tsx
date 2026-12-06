'use client';

import {
  CATALOG_ITEM_TRACKINGS,
  CATALOG_ITEM_TYPES,
  type CatalogCategoryView,
  type CatalogItemOptions,
  type CatalogItemView,
} from '@bos/contracts';
import { useActionState, useState, type JSX } from 'react';

import { Button, LinkButton } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { Panel } from '@/components/ui/panel';

import { IDLE } from '../../../settings/action-state';
import { FormStatus } from '../../../settings/ui';
import { createItemAction, updateItemAction } from '../actions';
import { ITEM_TYPE_LABEL, TRACKING_LABEL } from '../copy';

import styles from '../items.module.css';

/** The add and edit form of an item. Values are controlled, so a refused save keeps what was typed. */
export function ItemForm(props: {
  mode: 'create' | 'edit';
  item?: CatalogItemView;
  options: CatalogItemOptions;
  categories: readonly CatalogCategoryView[];
  showCost: boolean;
}): JSX.Element {
  const { mode, item, options, categories, showCost } = props;
  const [state, formAction, pending] = useActionState(
    mode === 'create' ? createItemAction : updateItemAction,
    IDLE,
  );
  // One key per mount: a double click or a retry after a lost answer writes once.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState(() => ({
    code: item?.code ?? '',
    name: item?.name ?? '',
    description: item?.description ?? '',
    itemType: item?.itemType ?? 'stock',
    tracking: item?.tracking ?? 'none',
    unitId: item?.unitId ?? '',
    categoryId: item?.categoryId ?? '',
    hsCode: item?.hsCode ?? '',
    defaultTaxCodeId: item?.defaultTaxCodeId ?? '',
    brand: item?.brand ?? '',
    model: item?.model ?? '',
    warrantyMonths:
      item?.warrantyMonths === null || item === undefined ? '' : String(item.warrantyMonths),
    standardCost: item?.standardCost ?? '',
  }));
  const [isSold, setIsSold] = useState(item?.isSold ?? true);
  const [isPurchased, setIsPurchased] = useState(item?.isPurchased ?? true);
  const set =
    (name: keyof typeof values) =>
    (event: { target: { value: string } }): void =>
      setValues((current) => ({ ...current, [name]: event.target.value }));
  const errors = state.fieldErrors ?? {};
  const stock = values.itemType === 'stock';
  const costShown = showCost && !stock;
  const cancelHref = item ? `/inventory/items/${encodeURIComponent(item.id)}` : '/inventory/items';

  return (
    <form noValidate action={formAction} className={styles.form}>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {item ? (
        <>
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="expectedVersion" value={item.version} />
        </>
      ) : null}
      {/* A stock item takes no standard cost: an emptied field clears an old one when the type changes. */}
      {showCost && stock ? <input type="hidden" name="standardCost" value="" /> : null}
      <Panel title="Details">
        <div className={styles.fields}>
          {mode === 'create' ? (
            <Field label="Code" error={errors.code}>
              {(control) => (
                <Input
                  name="code"
                  value={values.code}
                  onChange={set('code')}
                  maxLength={40}
                  autoComplete="off"
                  required
                  {...control}
                />
              )}
            </Field>
          ) : (
            <Field label="Code">
              {(control) => <Input value={values.code} readOnly {...control} />}
            </Field>
          )}
          <Field label="Name" error={errors.name}>
            {(control) => (
              <Input
                name="name"
                value={values.name}
                onChange={set('name')}
                maxLength={200}
                autoComplete="off"
                required
                {...control}
              />
            )}
          </Field>
          <Field
            label="Description"
            optional
            error={errors.description}
            className={styles.wide ?? ''}
          >
            {(control) => (
              <Textarea
                name="description"
                value={values.description}
                onChange={set('description')}
                maxLength={2000}
                rows={3}
                {...control}
              />
            )}
          </Field>
          <Field label="Type" error={errors.itemType}>
            {(control) => (
              <Select
                name="itemType"
                value={values.itemType}
                onChange={set('itemType')}
                {...control}
              >
                {CATALOG_ITEM_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {ITEM_TYPE_LABEL[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="Tracking"
            hint="Serial numbers and batches are for stock items only."
            error={errors.tracking}
          >
            {(control) => (
              <Select
                name="tracking"
                value={stock ? values.tracking : 'none'}
                onChange={set('tracking')}
                disabled={!stock}
                {...control}
              >
                {CATALOG_ITEM_TRACKINGS.map((t) => (
                  <option key={t} value={t}>
                    {TRACKING_LABEL[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Unit" error={errors.unitId}>
            {(control) => (
              <Select
                name="unitId"
                value={values.unitId}
                onChange={set('unitId')}
                required
                {...control}
              >
                <option value="">Choose a unit</option>
                {options.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Category" hint="Required for a stock item." error={errors.categoryId}>
            {(control) => (
              <Select
                name="categoryId"
                value={values.categoryId}
                onChange={set('categoryId')}
                {...control}
              >
                <option value="">No category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {values.itemType !== 'service' ? (
            <Field label="HS code" optional error={errors.hsCode}>
              {(control) => (
                <Input
                  name="hsCode"
                  value={values.hsCode}
                  onChange={set('hsCode')}
                  inputMode="numeric"
                  autoComplete="off"
                  {...control}
                />
              )}
            </Field>
          ) : null}
          <Field label="Tax code" error={errors.defaultTaxCodeId}>
            {(control) => (
              <Select
                name="defaultTaxCodeId"
                value={values.defaultTaxCodeId}
                onChange={set('defaultTaxCodeId')}
                {...control}
              >
                <option value="">No default</option>
                {options.taxCodes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {`${t.code} ${t.name}`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Brand" optional error={errors.brand}>
            {(control) => (
              <Input
                name="brand"
                value={values.brand}
                onChange={set('brand')}
                maxLength={120}
                autoComplete="off"
                {...control}
              />
            )}
          </Field>
          <Field label="Model" optional error={errors.model}>
            {(control) => (
              <Input
                name="model"
                value={values.model}
                onChange={set('model')}
                maxLength={120}
                autoComplete="off"
                {...control}
              />
            )}
          </Field>
          <Field label="Warranty (months)" optional error={errors.warrantyMonths}>
            {(control) => (
              <Input
                name="warrantyMonths"
                value={values.warrantyMonths}
                onChange={set('warrantyMonths')}
                inputMode="numeric"
                autoComplete="off"
                {...control}
              />
            )}
          </Field>
          {costShown ? (
            <Field
              label="Standard cost"
              optional
              hint="In NPR. Used as the cost of this item."
              error={errors.standardCost}
            >
              {(control) => (
                <Input
                  name="standardCost"
                  value={values.standardCost}
                  onChange={set('standardCost')}
                  inputMode="decimal"
                  autoComplete="off"
                  {...control}
                />
              )}
            </Field>
          ) : null}
          <div className={`${styles.checks} ${styles.wide}`}>
            <label className={styles.checkLabel}>
              <Checkbox
                name="isSold"
                checked={isSold}
                onCheckedChange={(next) => setIsSold(next === true)}
              />
              Sold
            </label>
            <label className={styles.checkLabel}>
              <Checkbox
                name="isPurchased"
                checked={isPurchased}
                onCheckedChange={(next) => setIsPurchased(next === true)}
              />
              Purchased
            </label>
          </div>
        </div>
      </Panel>
      <FormStatus state={state} pending={pending} />
      <div className={styles.footer}>
        <LinkButton href={cancelHref} variant="secondary">
          Cancel
        </LinkButton>
        <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
          {mode === 'create' ? 'Save item' : 'Save changes'}
        </Button>
      </div>
    </form>
  );
}
