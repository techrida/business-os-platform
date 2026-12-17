import type { IntegrationCallDto, IntegrationConnectionDto } from '@bos/contracts';

type Tone = 'success' | 'warning' | 'error' | 'info' | 'neutral';

export const CONNECTION_STATUS: Record<
  IntegrationConnectionDto['status'],
  { label: string; tone: Tone }
> = {
  draft: { label: 'Not tested yet', tone: 'info' },
  active: { label: 'Active', tone: 'success' },
  error: { label: 'Needs attention', tone: 'error' },
  disabled: { label: 'Disabled', tone: 'neutral' },
};

export const CALL_STATUS: Record<IntegrationCallDto['status'], { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'info' },
  running: { label: 'Running', tone: 'info' },
  succeeded: { label: 'Succeeded', tone: 'success' },
  dead: { label: 'Failed', tone: 'error' },
};

export const CALL_DIRECTION: Record<IntegrationCallDto['direction'], string> = {
  out: 'Outgoing',
  in: 'Incoming',
};
