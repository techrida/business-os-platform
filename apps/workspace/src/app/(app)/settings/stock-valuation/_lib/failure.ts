import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

export interface StockValuationFailure {
  message: string;
  reload: boolean;
}

export function stockValuationFailure(err: unknown): StockValuationFailure {
  if (!(err instanceof ApiError)) {
    return { message: 'The platform did not respond. Try again in a moment.', reload: false };
  }
  const parsed = ErrorBodySchema.safeParse(err.body);
  const error = parsed.success ? parsed.data.error : undefined;
  if (err.status === 403) {
    return {
      message: 'Your roles do not include setting the stock valuation date.',
      reload: false,
    };
  }
  if (error?.code === 'stock_valuation_already_started') {
    return { message: 'Stock valuation has already started. Reload the page.', reload: true };
  }
  if (error?.code === 'stock_valuation_not_available') {
    return {
      message: 'Stock valuation can start once receiving and billing are both in place.',
      reload: false,
    };
  }
  if (error?.code === 'stock_valuation_links_missing') {
    const categories = error.details?.categories;
    const categoryText = typeof categories === 'string' && categories ? `: ${categories}` : '';
    return {
      message: `These item categories need an inventory account first${categoryText}.`,
      reload: false,
    };
  }
  if (error?.code === 'conflict') {
    return {
      message: 'The books changed since you opened this page. Reload the page.',
      reload: true,
    };
  }
  return { message: error?.message ?? err.message, reload: false };
}
