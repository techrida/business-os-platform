// The stock split of a vendor bill line (P7 unit S27; names/supply/api.md 3.21).

/** Bill statuses whose lines are in the books (cleared receipt value counts only for these). */
export const POSTED_BILL_STATUSES = ['approved', 'partially_paid', 'paid'] as const;
