import type { AssignDepositAccountBody, UnassignedDepositDto, UnassignedDepositListQuery } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

@Injectable()
export class ReceiptDepositsService {
  listUnassigned(_query: UnassignedDepositListQuery): Promise<{ items: UnassignedDepositDto[]; total: number }> {
    throw new Error('not implemented');
  }

  assign(_paymentId: string, _body: AssignDepositAccountBody, _key: string): Promise<UnassignedDepositDto> {
    throw new Error('not implemented');
  }
}
