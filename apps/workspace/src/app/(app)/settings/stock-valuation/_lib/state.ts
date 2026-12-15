export interface StockValuationFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
}

export const initialStockValuationFormState = (key: string): StockValuationFormState => ({ key });
