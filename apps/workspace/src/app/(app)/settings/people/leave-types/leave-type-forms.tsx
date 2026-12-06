'use client';

import type { LeaveTypeDto, LeaveYearBasis } from '@bos/contracts';

// The client forms of Settings > People > Leave types (P7 unit H11).

export function AddLeaveTypeButton(): React.JSX.Element {
  throw new Error('not implemented');
}

export function LeaveTypeForm(_props: { type: LeaveTypeDto }): React.JSX.Element {
  throw new Error('not implemented');
}

export function ActivateButton(_props: { id: string; version: number }): React.JSX.Element {
  throw new Error('not implemented');
}

export function RetireButton(_props: {
  id: string;
  version: number;
  name: string;
}): React.JSX.Element {
  throw new Error('not implemented');
}

export function AddRuleButton(_props: {
  typeId: string;
  version: number;
  defaultFrom: string;
}): React.JSX.Element {
  throw new Error('not implemented');
}

export function ConfirmRuleButton(_props: {
  typeId: string;
  policyId: string;
  version: number;
}): React.JSX.Element {
  throw new Error('not implemented');
}

export function BasisForm(_props: {
  basis: LeaveYearBasis;
  version: number | null;
}): React.JSX.Element {
  throw new Error('not implemented');
}

export function OpenYearButton(_props: {
  label: string;
  startDate: string;
  endDate: string;
}): React.JSX.Element {
  throw new Error('not implemented');
}

export function CloseYearButton(_props: {
  id: string;
  version: number;
  label: string;
}): React.JSX.Element {
  throw new Error('not implemented');
}
