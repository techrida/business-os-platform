import Link from 'next/link';

import type { PostingRuleDto, PostingRuleSetDto } from '@bos/contracts';
import { postingEventType } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { ExampleBadge } from '@/components/ui/example-badge';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

import { accountText, conditionText, SIDE_LABEL, STATUS_LABEL } from './_lib/rules-model';

export interface RuleSetViewProps {
  sets: readonly PostingRuleSetDto[];
  shown: PostingRuleSetDto;
}

export interface RuleTableProps {
  rules: readonly PostingRuleDto[];
  accounts: ReadonlyMap<string, { code: string; name: string }>;
}

const STATUS_TONE = {
  draft: 'neutral',
  pending_approval: 'warning',
  active: 'success',
  retired: 'neutral',
} as const;

export function RuleSetView({ sets, shown }: RuleSetViewProps) {
  return (
    <Panel
      title="Rule sets"
      description="The rules in force on a date come from the newest set that started on or before it."
    >
      <Table caption="Rule sets">
        <thead>
          <tr>
            <Th>Set</Th>
            <Th>Status</Th>
            <Th>Starts on</Th>
            <Th align="end">Rules</Th>
          </tr>
        </thead>
        <tbody>
          {sets.map((set) => (
            <tr key={set.id}>
              <Th scope="row">
                <Link
                  href={`/settings/posting-rules?set=${set.id}`}
                  aria-current={set.id === shown.id ? 'true' : undefined}
                >
                  Set {set.version}
                </Link>{' '}
                <ExampleBadge reviewed={!set.isExample} />
              </Th>
              <Td>
                <Badge tone={STATUS_TONE[set.status]}>{STATUS_LABEL[set.status]}</Badge>
              </Td>
              <Td>{set.effectiveFrom ?? 'Not set'}</Td>
              <Td align="end">{set.ruleCount}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

export function RuleTable({ rules, accounts }: RuleTableProps) {
  return (
    <Table caption="Rules of this kind of document">
      <thead>
        <tr>
          <Th>Part</Th>
          <Th>Line</Th>
          <Th>Side</Th>
          <Th>Account</Th>
          <Th>Condition</Th>
          <Th>Dimensions</Th>
        </tr>
      </thead>
      <tbody>
        {rules.map((rule) => {
          const part = postingEventType(rule.eventType)?.components.find(
            (component) => component.key === rule.componentKey,
          );
          return (
            <tr key={rule.id}>
              <Th scope="row">{part?.meaning ?? rule.componentKey}</Th>
              <Td>{rule.lineNo}</Td>
              <Td>{SIDE_LABEL[rule.side]}</Td>
              <Td>{accountText(rule, accounts)}</Td>
              <Td>{conditionText(rule.condition)}</Td>
              <Td>{rule.carryDimensions.length > 0 ? rule.carryDimensions.join(', ') : 'None'}</Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}
