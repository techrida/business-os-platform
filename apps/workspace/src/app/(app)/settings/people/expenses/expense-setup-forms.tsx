'use client';

import type { ExpenseAccount, ExpenseCategoryDto, ExpenseLimitDto } from '@bos/contracts';

export const CATEGORY_FORM_ID = 'expense-category-form';
export const LIMIT_FORM_ID = 'expense-limit-form';

export interface CategoryChoices {
  accounts: readonly ExpenseAccount[];
}
export interface LimitChoices {
  categories: readonly ExpenseCategoryDto[];
  departments: readonly { id: string; name: string }[];
}
export interface BandValue {
  value: string;
  version: number | null;
}

export function CategoryForm(_props: {
  category?: ExpenseCategoryDto | undefined;
  accounts: readonly ExpenseAccount[];
  onDone?: (() => void) | undefined;
}): React.JSX.Element {
  throw new Error('not implemented');
}

export function AddCategoryButton(_props: CategoryChoices): React.JSX.Element {
  throw new Error('not implemented');
}

export function EditCategoryButton(
  _props: CategoryChoices & { category: ExpenseCategoryDto },
): React.JSX.Element {
  throw new Error('not implemented');
}

export function LimitForm(
  _props: LimitChoices & { limit?: ExpenseLimitDto | undefined; onDone?: (() => void) | undefined },
): React.JSX.Element {
  throw new Error('not implemented');
}

export function AddLimitButton(_props: LimitChoices): React.JSX.Element {
  throw new Error('not implemented');
}

export function EditLimitButton(
  _props: LimitChoices & { limit: ExpenseLimitDto },
): React.JSX.Element {
  throw new Error('not implemented');
}

export function BandsForm(_props: {
  management: BandValue;
  founder: BandValue;
}): React.JSX.Element {
  throw new Error('not implemented');
}
