import type { DbTransaction, TxScope } from '../db/tx';

export interface SetupStep {
  key: string;
  label: string;
  href: string;
  order: number;
  isDone(tx: DbTransaction, scope: TxScope): Promise<boolean>;
}
