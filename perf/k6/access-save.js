import { check, fail } from 'k6';
import { request, staffToken } from './lib/staff.js';
import { command, summaryTrendStats } from './lib/workload.js';

export const options = {
  scenarios: {
    save: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 60,
      maxDuration: '10m',
      exec: 'save',
    },
  },
  summaryTrendStats,
  thresholds: {
    checks: ['rate==1'],
    'http_req_duration{flow:save-access-policy}': ['p(95)<80'],
  },
};

export function setup() {
  return { founder: staffToken('founder') };
}

export function save({ founder }) {
  const policy = request(founder, 'prepare-access', 'GET', '/v1/admin/access', null, 200).json();
  const rule = policy.levelRules[0];
  if (!rule) fail('No level rule to toggle');

  const saved = command(
    founder,
    'save-access-policy',
    'POST',
    '/v1/admin/access',
    {
      expectedRevision: policy.revision,
      changes: [
        {
          kind: 'levelRule',
          area: rule.area,
          managersSeeDepartment: !rule.managersSeeDepartment,
        },
      ],
    },
    200,
  );
  check(saved, {
    'access save advanced the policy revision': (result) => result.revision !== policy.revision,
  });
}
