// A kind of business record that takes comments (US-113, unit C01). The module that owns the record registers one
// subject into CommentsService on init, so the comment service never imports a record module (no cycle) and who
// may read a comment always follows the parent record's own read reach.
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

export interface CommentSubject {
  type: string;
  /** True when `id` is a record of this type the principal may read (false for every portal caller). */
  read(tx: DbTransaction, principal: Principal, id: string): Promise<boolean>;
  /** The record's name in a notice title; '' when it is missing. */
  label(tx: DbTransaction, scope: TxScope, id: string): Promise<string>;
  /** Who gets the "New comment" notice; null when the record has no staff owner or is missing. */
  ownerUserId(tx: DbTransaction, scope: TxScope, id: string): Promise<string | null>;
  /** The record's workspace path. */
  link(id: string): string;
}

/** The subjects C01 registers (names/commercial/keys.md 8.2; `contract` comes with C15). */
export const COMMENT_SUBJECT_TYPES = [
  'lead',
  'opportunity',
  'customer',
  'quotation',
  'sales_order',
  'invoice',
  'payment',
  'project',
] as const;
