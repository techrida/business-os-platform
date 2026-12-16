import { ApiError } from '@/lib/api-error';
export function assetFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return 'The change could not be saved. Try again.';
  const b = error.body as { code?: string; message?: string } | undefined;
  switch (b?.code) {
    case 'asset_class_name_taken':
      return 'Another asset class already has this name.';
    case 'ASSET_SOURCE_TAKEN':
      return 'This item already has a fixed asset.';
    case 'ASSET_COST_LOCKED':
      return 'The cost, class, date acquired and links of an asset in use cannot change.';
    case 'ASSET_CLASS_LINKS_MISSING':
      return 'The asset class has no accounts yet. Link them on Ledger > Chart of accounts > Roles and links.';
    case 'ASSET_HOLDER_INVALID':
      return 'Choose an active person, an active department or a place.';
    case 'unprocessable':
    case 'bad_request':
    case 'invalid_transition':
      return b.message ?? 'The change could not be saved. Try again.';
    case 'conflict':
      return 'Someone else changed this asset. Reload the page and try again.';
    case 'forbidden':
    case 'no_permission':
      return 'Your roles do not allow this.';
    default:
      return 'The change could not be saved. Try again.';
  }
}
