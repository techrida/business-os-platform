import type { PostingRuleSetStatus } from '@bos/contracts';

export interface RulesFormState {
  key: string;
  done?: boolean;
  error?: string;
  errors?: Record<string, string>;
  reload?: boolean;
  status?: PostingRuleSetStatus;
}

export const initialRulesFormState = (key: string): RulesFormState => ({ key });
