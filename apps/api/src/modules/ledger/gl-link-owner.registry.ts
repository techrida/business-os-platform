// Lists the rows each link owner type offers on the links tab (P7 unit F01). A unit registers one source per owner
// type in its module's onModuleInit: F04 (expense_account, company_bank_account, withholding_code), F17, F23, F28, S22.
import { GL_LINK_OWNERS } from '@bos/contracts';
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
    const { ownerType } = source;
    if (!GL_LINK_OWNERS.some((owner) => owner.ownerType === ownerType)) {
      throw new Error(`unknown link owner type "${ownerType}"`);
    }
    if (ownerType === 'gl_account') throw new Error('link owner type "gl_account" lists no rows');
    if (this.bySource.has(ownerType)) {
      throw new Error(`link owner type "${ownerType}" is already registered`);
    }
    this.bySource.set(ownerType, source);
  }

  sources(): readonly GlLinkOwnerSource[] {
    return GL_LINK_OWNERS.flatMap((owner) => {
      const source = this.bySource.get(owner.ownerType);
      return source ? [source] : [];
    });
  }
}
