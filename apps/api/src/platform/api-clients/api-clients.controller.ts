// HTTP routes of API clients (X-S08). Thin: parsing here, the rules in ApiClientsService.
import type { ApiClientCreatedDto, ApiClientDto } from '@bos/contracts';
import { Controller } from '@nestjs/common';

import { ApiClientsService } from './api-clients.service';

@Controller('v1/api-clients')
export class ApiClientsController {
  constructor(private readonly clients: ApiClientsService) {}

  list(): Promise<{ items: ApiClientDto[] }> {
    throw new Error('not implemented');
  }

  create(_key: string | undefined, _raw: unknown): Promise<ApiClientCreatedDto> {
    throw new Error('not implemented');
  }

  revoke(_id: string, _key: string | undefined): Promise<ApiClientDto> {
    throw new Error('not implemented');
  }
}
