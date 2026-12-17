// The "My documents" tile of My work (P7 unit H07): the caller's own shared files, counted again in this read.
import { Inject, Injectable } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../platform/db/tx';
import type { MyWorkProvider, MyWorkTile } from '../me/work-summary.ports';
import { EmployeeDocumentsCaller } from './employee-documents.caller';
import { EmployeeDocumentsService } from './employee-documents.service';

@Injectable()
export class EmployeeDocumentsTileProvider implements MyWorkProvider {
  readonly key = 'documents' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeeDocumentsCaller,
    private readonly service: EmployeeDocumentsService,
  ) {}

  async summaryFor(principal: Principal, employeeId: string | null): Promise<MyWorkTile | null> {
    if (employeeId === null || !principal.grants.has('employee.document.read')) return null;
    const { scope, actor } = this.caller.current();
    const count = await withTx(
      this.db,
      scope,
      actor,
      (tx) => this.service.countShared(tx, scope, employeeId),
      READ_ONLY,
    );
    if (count.total === 0) return null;
    return {
      key: 'documents',
      title: 'My documents',
      headline: count.total === 1 ? '1 document' : `${count.total} documents`,
      lines: count.expiringSoon > 0 ? [`${count.expiringSoon} expiring within 30 days`] : [],
      links: [{ label: 'Open my documents', href: '/me/documents' }],
    };
  }
}
