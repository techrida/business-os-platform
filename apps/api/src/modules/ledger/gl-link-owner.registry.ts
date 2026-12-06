// Lists the rows each link owner type offers on the links tab (P7 unit F01). A unit registers one source per owner
// type in its module's onModuleInit: F04 (expense_account, company_bank_account, withholding_code), F17, F23, F28, S22.
import { Injectable } from '@nestjs/common';

import type { DbTransaction, TxScope } from '../../platform/db/tx';

export interface GlLinkOwnerRow {
  ownerId: string;
  label: string;
  active: boolean;
}

export interface GlLinkOwnerSource {
  /** A value of GL_LINK_OWNERS. */
  ownerType: string;
  listRows(tx: DbTransaction, scope: TxScope): Promise<GlLinkOwnerRow[]>;
}

@Injectable()
export class GlLinkOwnerRegistry {
  private readonly bySource = new Map<string, GlLinkOwnerSource>();

  register(source: GlLinkOwnerSource): void {
    throw new Error('not implemented');
  }

  sources(): readonly GlLinkOwnerSource[] {
    throw new Error('not implemented');
  }
}
