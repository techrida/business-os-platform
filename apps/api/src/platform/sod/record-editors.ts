// Who changed the content of a draft (US-129, unit C10). A lane that wants "editors cannot approve" calls note()
// on every save that changed a material field, and adds userIds() to the approval's sodUserIds at submit.
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

export type RecordEditorSubjectType = 'quotation_version' | 'contract_version';

export const RecordEditors: {
  note(
    tx: DbTransaction,
    scope: TxScope,
    subjectType: RecordEditorSubjectType,
    subjectId: string,
    userId: string,
  ): Promise<void>;
  userIds(
    tx: DbTransaction,
    scope: TxScope,
    subjectType: RecordEditorSubjectType,
    subjectId: string,
  ): Promise<string[]>;
} = {
  note() {
    return Promise.reject(new Error('not implemented'));
  },
  userIds() {
    return Promise.reject(new Error('not implemented'));
  },
};
