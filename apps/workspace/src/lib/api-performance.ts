import 'server-only';

import type {
  CreatePerformanceCycleBody,
  CreatePerformanceTemplateBody,
  PerformanceCycleDetailDto,
  PerformanceCycleDto,
  PerformanceTemplateDto,
  PutCycleParticipantsBody,
  SavePerformanceTemplateVersionBody,
  UpdatePerformanceCycleBody,
} from '@bos/contracts';

import type { Session } from './session';

// The workspace's client of `/v1/performance/templates` and `/v1/performance/cycles` (P7 unit H24). H25 and H26 add
// their review routes to this file and reuse its private helpers.

export function listPerformanceTemplates(_session: Session): Promise<PerformanceTemplateDto[]> {
  throw new Error('not implemented');
}

export function getPerformanceTemplate(
  _session: Session,
  _id: string,
): Promise<PerformanceTemplateDto | null> {
  throw new Error('not implemented');
}

export function createPerformanceTemplate(
  _session: Session,
  _body: CreatePerformanceTemplateBody,
): Promise<PerformanceTemplateDto> {
  throw new Error('not implemented');
}

export function savePerformanceTemplateVersion(
  _session: Session,
  _id: string,
  _body: SavePerformanceTemplateVersionBody,
): Promise<PerformanceTemplateDto> {
  throw new Error('not implemented');
}

export function publishPerformanceTemplateVersion(
  _session: Session,
  _id: string,
  _versionId: string,
  _expectedVersion: number,
): Promise<PerformanceTemplateDto> {
  throw new Error('not implemented');
}

export function listPerformanceCycles(_session: Session): Promise<PerformanceCycleDto[]> {
  throw new Error('not implemented');
}

export function getPerformanceCycle(
  _session: Session,
  _id: string,
): Promise<PerformanceCycleDetailDto> {
  throw new Error('not implemented');
}

export function createPerformanceCycle(
  _session: Session,
  _body: CreatePerformanceCycleBody,
): Promise<PerformanceCycleDto> {
  throw new Error('not implemented');
}

export function updatePerformanceCycle(
  _session: Session,
  _id: string,
  _body: UpdatePerformanceCycleBody,
): Promise<PerformanceCycleDto> {
  throw new Error('not implemented');
}

export function putCycleParticipants(
  _session: Session,
  _id: string,
  _body: PutCycleParticipantsBody,
): Promise<PerformanceCycleDetailDto> {
  throw new Error('not implemented');
}

export function movePerformanceCycle(
  _session: Session,
  _id: string,
  _move: 'open' | 'advance' | 'close' | 'discard',
  _expectedVersion: number,
): Promise<PerformanceCycleDto> {
  throw new Error('not implemented');
}
