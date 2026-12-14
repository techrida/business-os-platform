import type {
  BounceChequeBody,
  CancelChequeBody,
  ChequeDto,
  ChequeListQuery,
  ClearChequeBody,
  RegisterChequeBody,
} from '@bos/contracts';
import { Injectable } from '@nestjs/common';

@Injectable()
export class ChequesService {
  list(_query: ChequeListQuery): Promise<{ items: ChequeDto[]; total: number }> {
    throw new Error('not implemented');
  }

  register(_body: RegisterChequeBody, _key: string): Promise<ChequeDto> {
    throw new Error('not implemented');
  }

  clear(_id: string, _body: ClearChequeBody, _key: string): Promise<ChequeDto> {
    throw new Error('not implemented');
  }

  bounce(_id: string, _body: BounceChequeBody, _key: string): Promise<ChequeDto> {
    throw new Error('not implemented');
  }

  cancel(_id: string, _body: CancelChequeBody, _key: string): Promise<ChequeDto> {
    throw new Error('not implemented');
  }
}
