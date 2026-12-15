export async function withAfterLease<T>(_fn: () => Promise<T>): Promise<T> {
  throw new Error('not implemented');
}

export function afterLease(_step: () => Promise<void>): Promise<void> {
  throw new Error('not implemented');
}
