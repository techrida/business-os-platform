import type { KeyedFormState } from '../../action-state';

export type StockValuationFormState = KeyedFormState;

export const initialStockValuationFormState = (key: string): StockValuationFormState => ({ key });
