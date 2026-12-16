import type { PortalContractState, SignerDto } from '@bos/contracts';

export const CONTRACT_STATE_LABELS: Record<PortalContractState, string> = {
  awaiting_signature: 'Waiting for signature',
  signed: 'Signed',
  declined: 'Declined',
  expired: 'Expired',
  ended: 'Ended',
};

export const CONTRACT_STATE_TONES: Record<
  PortalContractState,
  'info' | 'success' | 'error' | 'disabled' | 'neutral'
> = {
  awaiting_signature: 'info',
  signed: 'success',
  declined: 'error',
  expired: 'disabled',
  ended: 'neutral',
};

export const SIGNER_STATUS_LABELS: Record<SignerDto['status'], string> = {
  pending: 'Waiting',
  signed: 'Signed',
  declined: 'Declined',
};
