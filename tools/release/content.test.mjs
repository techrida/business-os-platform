import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyMountSource,
  collectMounts,
  copyList,
  devContentViolations,
  devServiceViolations,
  mountViolations,
} from './lib.mjs';

test('mount classification: inside infra is copied, repo root is a violation, ${VAR:-../../.dev} is runtime', () => {
  assert.deepEqual(classifyMountSource('../postgres/pgbackrest.conf'), {
    kind: 'copy',
    rel: 'postgres/pgbackrest.conf',
  });
  assert.deepEqual(classifyMountSource('../backup'), { kind: 'copy', rel: 'backup' });
  assert.deepEqual(classifyMountSource('./local.conf'), {
    kind: 'copy',
    rel: 'compose/local.conf',
  });
  assert.deepEqual(classifyMountSource('${BOS_RUNTIME_DIR:-../../.dev}/zitadel.env'), {
    kind: 'runtime',
  });
  assert.deepEqual(classifyMountSource('${BOS_RUNTIME_DIR:?set it}/caddy-root.crt'), {
    kind: 'runtime',
  });
  for (const [src, re] of [
    ['../..', /repo root/],
    ['../../.dev', /\.dev/],
    ['../../perf/k6', /perf\/k6/],
    ['../../.github/qa/flow-limits.json', /\.github/],
    ['../../apps/api', /apps\/api/],
    ['../../tools', /tools/],
    ['/etc/passwd', /absolute/],
    ['./compose.dev.yaml', /dev compose/],
  ]) {
    const c = classifyMountSource(src);
    assert.equal(c.kind, 'violation', src);
    assert.match(c.reason, re, src);
  }
});

test('collectMounts covers binds, env_file (both forms) and file configs of prod-set services only', () => {
  const model = {
    volumes: { pgdata: {}, files: {} },
    configs: { prom: { file: '../prometheus/prometheus.yml' }, inline: { content: 'x' } },
    services: {
      postgres: {
        volumes: [
          { type: 'volume', source: 'pgdata', target: '/d' },
          { type: 'bind', source: '../postgres/pgbackrest.conf', target: '/e' },
        ],
      },
      'bootstrap-prod': {
        volumes: [
          { type: 'bind', source: '../..', target: '/repo' },
          { type: 'volume', source: '${BOS_RUNTIME_DIR:?x}', target: '/runtime' },
        ],
      },
      api: {
        volumes: ['files:/var/lib/bos/files'],
        env_file: [
          { path: '${BOS_RUNTIME_DIR:-../../.dev}/zitadel.env', required: false },
          '../api.env',
        ],
      },
      prometheus: { configs: [{ source: 'prom' }, 'inline'] },
      k6: {
        volumes: [{ type: 'bind', source: '../../perf/k6', target: '/perf' }],
        env_file: ['../../.dev/k6.env'],
      },
    },
  };
  const mounts = collectMounts(model);
  assert.deepEqual(mountViolations(mounts), [
    'service bootstrap-prod: mount "../.." resolves outside infra/ (repo root)',
  ]);
  assert.deepEqual(copyList(mounts), [
    'api.env',
    'postgres/pgbackrest.conf',
    'prometheus/prometheus.yml',
  ]);
  assert.equal(mounts.filter((m) => m.kind === 'runtime').length, 2);
  assert.ok(!mounts.some((m) => m.service === 'k6'));
});

test('dev content is rejected: dev compose, personas, .dev, test dirs and files, mailpit', () => {
  const ok = [
    'compose',
    'compose/compose.yaml',
    'backup',
    'backup/backup.sh',
    'env.example',
    'RELEASE.md',
    'latest/x.sh',
  ];
  assert.deepEqual(devContentViolations(ok), []);
  const cases = {
    'compose/compose.dev.yaml': /dev compose file/,
    'zitadel/personas.json': /personas/,
    'seed/dev-personas/a.json': /personas/,
    '.dev': /\.dev directory/,
    '.dev/zitadel.env': /\.dev directory/,
    'backup/helper.test.mjs': /test file/,
    'backup/helper.spec.ts': /test file/,
    'backup/tests/run.sh': /test fixtures directory/,
    'backup/test/run.sh': /test fixtures directory/,
    'backup/fixtures/a.json': /test fixtures directory/,
    'backup/__fixtures__/a.json': /test fixtures directory/,
    'mailpit/config.yaml': /mailpit/,
  };
  for (const [p, re] of Object.entries(cases)) {
    const v = devContentViolations([p]);
    assert.equal(v.length, 1, p);
    assert.match(v[0], re, p);
    assert.ok(v[0].includes(p), p);
  }
  assert.equal(devContentViolations(Object.keys(cases)).length, Object.keys(cases).length);
});

test('a mailpit service in the prod set is a violation, by name or image', () => {
  assert.deepEqual(devServiceViolations({ services: { api: { image: 'bos/api' } } }), []);
  const v = devServiceViolations({
    services: {
      mail: { image: 'axllent/mailpit:v1' },
      'mailpit-relay': { image: 'busybox' },
      mailpit: { image: 'axllent/mailpit' },
    },
  });
  // `mailpit` itself is in the dev-only list and so outside the prod set; the other two are caught.
  assert.equal(v.length, 2);
  assert.match(v.join('\n'), /service mail:/);
  assert.match(v.join('\n'), /service mailpit-relay:/);
});
