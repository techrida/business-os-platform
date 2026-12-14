import { Injectable } from '@nestjs/common';
import type {
  LeaveCancelRequestBody,
  CreateLeaveRequestBody,
  DecideLeaveCancelBody,
  LeaveOverviewDto,
  LeaveRequestDto,
  LeaveRequestInput,
  LeaveRequestPreviewDto,
  ListLeaveRequestsQuery,
  UpdateLeaveRequestBody,
} from '@bos/contracts';
import type { z } from 'zod';
import { PeopleVersionBodySchema } from '@bos/contracts';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { LeaveCaller } from '../leave.caller';
type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export type LeaveRequestRow = Record<string, unknown>;
export interface RequestHead {
  row: any;
  employeeUserId: string | null;
  typeName: string;
  typeSensitive: boolean;
  typePaid: boolean;
  typeStatus: string;
}

@Injectable()
export class LeaveRequestsService {
  constructor(private readonly caller: LeaveCaller) {}
  preview(_input: LeaveRequestInput): Promise<LeaveRequestPreviewDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  create(_body: CreateLeaveRequestBody): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  update(_id: string, _body: UpdateLeaveRequestBody): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  submit(_id: string, _body: PeopleVersionBody, _key: string): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  cancel(_id: string, _body: PeopleVersionBody): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  askToCancel(_id: string, _body: LeaveCancelRequestBody): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  decideCancel(_id: string, _body: DecideLeaveCancelBody): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  markEvidenceSeen(_id: string, _body: PeopleVersionBody): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  list(_query: ListLeaveRequestsQuery): Promise<{ items: LeaveRequestDto[]; total: number }> {
    this.caller.current();
    throw new Error('not implemented');
  }
  get(_id: string): Promise<LeaveRequestDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  overview(): Promise<LeaveOverviewDto> {
    this.caller.current();
    throw new Error('not implemented');
  }
  loadHead(
    _tx: DbTransaction,
    _scope: TxScope,
    _id: string,
    _lock: 'update' | 'share' | null,
  ): Promise<RequestHead | null> {
    throw new Error('not implemented');
  }
}
