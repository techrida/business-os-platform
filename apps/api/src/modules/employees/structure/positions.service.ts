// Job positions per department (P7 unit H03; US-106).
import type {
  CreatePositionBody,
  ListPositionsQuery,
  PositionDto,
  UpdatePositionBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { EmployeesCaller } from '../employees.caller';

@Injectable()
export class PositionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
  ) {}

  list(query: ListPositionsQuery): Promise<{ items: PositionDto[]; total: number }> {
    void query;
    throw new Error('not implemented');
  }

  create(body: CreatePositionBody, idempotencyKey: string): Promise<PositionDto> {
    void [body, idempotencyKey];
    throw new Error('not implemented');
  }

  update(id: string, body: UpdatePositionBody): Promise<PositionDto> {
    void [id, body];
    throw new Error('not implemented');
  }

  retire(id: string, expectedVersion: number): Promise<PositionDto> {
    void [id, expectedVersion];
    throw new Error('not implemented');
  }
}
