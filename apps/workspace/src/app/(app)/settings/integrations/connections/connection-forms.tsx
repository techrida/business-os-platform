'use client';

import type { IntegrationAdapterInfoDto } from '@bos/contracts';

export function AddConnectionButton({
  adapters: _adapters,
}: {
  adapters: readonly IntegrationAdapterInfoDto[];
}) {
  throw new Error('not implemented');
}

export function TestConnectionButton({ id: _id, name: _name }: { id: string; name: string }) {
  throw new Error('not implemented');
}

export function DisableConnectionButton({
  id: _id,
  name: _name,
  version: _version,
}: {
  id: string;
  name: string;
  version: number;
}) {
  throw new Error('not implemented');
}

export function RetryCallButton({
  connectionId: _connectionId,
  callId: _callId,
  label: _label,
}: {
  connectionId: string;
  callId: string;
  label: string;
}) {
  throw new Error('not implemented');
}
