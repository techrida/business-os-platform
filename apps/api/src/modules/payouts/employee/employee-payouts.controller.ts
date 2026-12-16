import type {
  DocumentVersionDto,
  EmployeePayableDto,
  EmployeePayableListQuery,
  EmployeePayoutProofFileBody,
  PayoutDetailDto,
  RecordEmployeePayoutBody,
} from '@bos/contracts';
import { Controller } from '@nestjs/common';
import type { Readable } from 'node:stream';

import { EmployeePayoutsService } from './employee-payouts.service';

@Controller('v1/employee-payables')
export class EmployeePayoutsController {
  constructor(_payouts: EmployeePayoutsService) {}

  list(_query: EmployeePayableListQuery): Promise<{ rows: EmployeePayableDto[]; total: number }> {
    throw new Error('not implemented');
  }

  record(_body: RecordEmployeePayoutBody, _idempotencyKey: string): Promise<PayoutDetailDto> {
    throw new Error('not implemented');
  }

  createProofFile(
    _body: EmployeePayoutProofFileBody,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    throw new Error('not implemented');
  }

  receiveProofFile(
    _documentId: string,
    _versionId: string,
    _src: Readable,
    _contentLength: number,
  ): Promise<DocumentVersionDto> {
    throw new Error('not implemented');
  }
}
