import { ErrorBodySchema, type ErrorBody } from '@bos/contracts';

import {
  failureWith,
  type ProcFailure,
  type Words,
} from '@/app/(app)/procurement/orders/_lib/failure-core';
import { ApiError } from '@/lib/api';

export type ParsedApiError = ErrorBody['error'];

export interface InventoryFailureOptions {
  apiWorded: ReadonlySet<string>;
  reloadCodes?: ReadonlySet<string> | undefined;
  nonDefiniteCodes?: ReadonlySet<string> | undefined;
  /** Custom handling for parsed API errors before `apiWorded` or fallback runs. */
  onParsed?: ((error: ParsedApiError, status: number) => ProcFailure | undefined) | undefined;
  /** Delegates unrecognised errors to `failureWith` when set. */
  words?: ((parsed: ParsedApiError | undefined) => Words) | undefined;
  /** Fallback mode (when `words` is omitted): 403 and unrecognised errors use these strings. */
  noPermission?: string | undefined;
  sodMessage?: string | undefined;
  fallback?: string | undefined;
}

export function parseApiError(err: unknown): { status: number; error: ParsedApiError } | undefined {
  if (!(err instanceof ApiError)) return undefined;
  const parsed = ErrorBodySchema.safeParse(err.body);
  return parsed.success ? { status: err.status, error: parsed.data.error } : undefined;
}

export function inventoryFailure(err: unknown, options: InventoryFailureOptions): ProcFailure {
  const parsed = parseApiError(err);
  if (parsed !== undefined) {
    const custom = options.onParsed?.(parsed.error, parsed.status);
    if (custom !== undefined) return custom;
    if (options.apiWorded.has(parsed.error.code)) {
      return {
        message: parsed.error.message,
        reload: options.reloadCodes?.has(parsed.error.code) ?? false,
        definite: !(options.nonDefiniteCodes?.has(parsed.error.code) ?? false),
        status: parsed.status,
      };
    }
  }
  if (options.words !== undefined) {
    return failureWith(err, options.words(parsed?.error));
  }
  if (err instanceof ApiError && err.status === 403) {
    const message =
      parsed?.error.reason === 'separation_of_duties' && options.sodMessage !== undefined
        ? options.sodMessage
        : (options.noPermission ?? options.fallback ?? '');
    return { message, reload: false, definite: true, status: 403 };
  }
  return {
    message: options.fallback ?? '',
    reload: false,
    definite: false,
    status: err instanceof ApiError ? err.status : 0,
  };
}
