// API clients in the API process (X-S08). The lead's wire PR imports it in app.module.ts.
import { Global, Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { ApiClientDirectory } from '../authz/api-client-directory';
import { UsersCoreModule } from '../users/users.core.module';
import { ApiClientsController } from './api-clients.controller';
import { ApiClientsService } from './api-clients.service';
import { RequestLimiter } from './request-limiter';
import { UploadBudget } from './upload-budget';

/** API only. Global so the tenancy interceptor and DocumentsService can inject the port and the budget. */
@Global()
@Module({
  imports: [UsersCoreModule, AuditModule],
  controllers: [ApiClientsController],
  providers: [
    ApiClientsService,
    RequestLimiter,
    UploadBudget,
    { provide: ApiClientDirectory, useExisting: ApiClientsService },
  ],
  exports: [ApiClientDirectory, UploadBudget],
})
export class ApiClientsModule {}
