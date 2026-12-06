'use client';

export function NewApiClientButton({
  permissions,
}: {
  permissions: readonly { key: string; label: string }[];
}) {
  void permissions;
  throw new Error('not implemented');
}

export function RevokeApiClientButton({ id, name }: { id: string; name: string }) {
  void id;
  void name;
  throw new Error('not implemented');
}
