// The gl_rule_set approval subject (P7 unit F06): what a decision does to its rule set, in the deciding transaction
// (ApprovalsService.act). Approved activates the set; returned or rejected puts it back to draft. No `link`: the
// decided email allows only inbox, memos, quotations and projects.
import { GL_RULE_SET_DOCUMENT_TYPE } from '@bos/contracts';

import type { DbTransaction } from '../../../platform/db/tx';
import type { ApprovalSubject } from '../../approvals/requests.service';
import type { GlRulesService } from './gl-rules.service';

export class GlRuleSetSubject implements ApprovalSubject {
  readonly documentType = GL_RULE_SET_DOCUMENT_TYPE;

  constructor(private readonly rules: GlRulesService) {}

  onDecided(
    tx: DbTransaction,
    documentId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    return outcome === 'approved'
      ? this.rules.activate(tx, documentId)
      : this.rules.returnToDraft(tx, documentId);
  }
}
