import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REQUIRED_MODES = ['baseline', 'off', 'structured', 'synthetic', 'saturated', 'unreachable'];
const REQUIRED_CELLS = ['workspace-lead', 'workspace-telemetry-pref', 'portal-invoices', 'portal-vendor-quote'];
const REQUIRED_SURFACES = ['workspace', 'portal'];
const REQUIRED_VARIANT_KEYS = ['id', 'engine', 'device', 'network', 'input', 'navigation', 'minActions'];
const DEFAULT_MATRIX = path.join(REPO_ROOT, 'perf', 'activity-matrix.json');
const DEFAULT_RESULTS_DIR = path.join(REPO_ROOT, '.dev', 'activity-compare');

const REQUIRED_BUDGET_KEYS = {
  baseline: [
    'pageGoodMs',
    'pageGateMs',
    'pagePoorMs',
    'actionBackendGoodMs',
    'actionBackendPoorMs',
    'readBackendGoodMs',
    'readBackendPoorMs',
    'jobGoodMs',
    'jobPoorMs',
  ],
  off: ['initialGzipExtraBytes', 'activityRequests', 'activityListeners'],
  on: [
    'deferredGzipExtraBytes',
    'earlyGzipExtraBytes',
    'hotDispatchP95Ms',
    'batchTaskP95Ms',
    'attributableLongTask50Ms',
    'extraRetainedHeapBytes',
    'heapSlopeBytesPerMinute',
    'averageTrafficKbPerSecPerTab',
    'ingestP95Ms',
    'ingestErrorRate',
    'normalKnownDrops',
    'cpuRisePercentagePoints',
    'pairedP95DeltaMs',
  ],
};

const REQUIRED_K6_KEYS = [
  'script',
  'warmupSeconds',
  'blockMinutes',
  'blocks',
  'concurrency',
  'roles',
  'burstMultiplier',
  'bursts',
  'soakMinutes',
  'observedBatchSizesBytes',
  'eventsPerBatch',
  'normalEventsPerSecond',
  'burstEventsPerSecond',
  'sustainedEventsPerSecond',
  'ingestP95Ms',
  'ingestErrorRate',
  'maxKnownDrops',
  'cpuRisePercentagePoints',
];

export class ComparisonError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ComparisonError';
  }
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function nonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function loadMatrix(file = DEFAULT_MATRIX) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    throw new ComparisonError(`Cannot read matrix ${file}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ComparisonError(`Matrix ${file} is not valid JSON: ${error.message}`);
  }
  validateMatrix(parsed);
  return parsed;
}

export function validateMatrix(matrix) {
  const errors = [];
  if (!isObject(matrix)) throw new ComparisonError('Matrix must be a JSON object');
  if (matrix.version !== 1) errors.push('matrix.version must be 1');
  if (!isObject(matrix.isolation)) {
    errors.push('matrix.isolation is required');
  } else {
    if (typeof matrix.isolation.isolatedFlag !== 'string' || !matrix.isolation.isolatedFlag) {
      errors.push('matrix.isolation.isolatedFlag must name an environment variable');
    }
    if (!Array.isArray(matrix.isolation.requireExplicitBaseUrls) || matrix.isolation.requireExplicitBaseUrls.length < 2) {
      errors.push('matrix.isolation.requireExplicitBaseUrls must list BASE_URL and PORTAL_E2E_BASE_URL');
    }
    if (!Array.isArray(matrix.isolation.allowedHosts) || matrix.isolation.allowedHosts.length === 0) {
      errors.push('matrix.isolation.allowedHosts must be non-empty');
    }
    if (typeof matrix.isolation.trustEnv !== 'string' || !matrix.isolation.trustEnv) {
      errors.push('matrix.isolation.trustEnv is required');
    }
  }

  if (!Array.isArray(matrix.modes)) {
    errors.push('matrix.modes must be an array');
  } else {
    const ids = matrix.modes.map((mode) => mode?.id);
    for (const required of REQUIRED_MODES) {
      if (!ids.includes(required)) errors.push(`matrix.modes is missing mode "${required}"`);
    }
    if (new Set(ids).size !== ids.length) errors.push('matrix.modes has duplicate ids');
    for (const mode of matrix.modes) {
      if (!isObject(mode) || typeof mode.id !== 'string' || !mode.id) {
        errors.push('every mode needs an id');
        continue;
      }
      if (!['none', 'accepted', 'backpressure', 'failed'].includes(mode.activityTraffic)) {
        errors.push(`mode ${mode.id}: activityTraffic must be none, accepted, backpressure or failed`);
      }
    }
  }

  const requiredBlocks = matrix.blocks?.required;
  if (!Number.isInteger(requiredBlocks) || requiredBlocks < 3) {
    errors.push('matrix.blocks.required must be a whole number >= 3');
  }
  if (!Number.isInteger(matrix.blocks?.minDistinctSuccessfulMatchedActions) || matrix.blocks.minDistinctSuccessfulMatchedActions < 60) {
    errors.push('matrix.blocks.minDistinctSuccessfulMatchedActions must be >= 60');
  }
  if (!Number.isInteger(matrix.blocks?.minMatchedActionsPerBlock) || matrix.blocks.minMatchedActionsPerBlock < 1) {
    errors.push('matrix.blocks.minMatchedActionsPerBlock must be a positive whole number');
  }
  if (!Number.isInteger(matrix.blocks?.maxFailedAttempts) || matrix.blocks.maxFailedAttempts < 0) {
    errors.push('matrix.blocks.maxFailedAttempts must be a whole number >= 0');
  }
  if (!Number.isInteger(matrix.blocks?.maxUnmatchedAttempts) || matrix.blocks.maxUnmatchedAttempts < 0) {
    errors.push('matrix.blocks.maxUnmatchedAttempts must be a whole number >= 0');
  }

  if (!isObject(matrix.browser) || !Array.isArray(matrix.browser.variants) || !Array.isArray(matrix.browser.cells)) {
    errors.push('matrix.browser must contain variants and cells arrays');
  } else {
    const variants = new Map();
    for (const variant of matrix.browser.variants) {
      if (!isObject(variant)) {
        errors.push('every browser variant must be an object');
        continue;
      }
      for (const key of REQUIRED_VARIANT_KEYS) {
        if (!(key in variant)) errors.push(`browser variant ${variant.id ?? '<unknown>'} is missing ${key}`);
      }
      if (typeof variant.id !== 'string' || !variant.id) errors.push('browser variant needs an id');
      if (typeof variant.engine !== 'string' || !variant.engine) errors.push(`browser variant ${variant.id}: engine is required`);
      if (!(variant.engine === 'chromium' || variant.engine === 'webkit' || variant.engine === 'firefox')) {
        errors.push(`browser variant ${variant.id}: unsupported engine ${variant.engine}`);
      }
      if (!Number.isInteger(variant.minActions) || variant.minActions < 0) {
        errors.push(`browser variant ${variant.id}: minActions must be a whole number >= 0`);
      }
      if (variants.has(variant.id)) errors.push(`duplicate browser variant ${variant.id}`);
      variants.set(variant.id, variant);
    }
    const cellIds = new Set();
    for (const cell of matrix.browser.cells) {
      if (!isObject(cell) || typeof cell.id !== 'string' || !cell.id) {
        errors.push('every browser cell needs an id');
        continue;
      }
      if (cellIds.has(cell.id)) errors.push(`duplicate browser cell ${cell.id}`);
      cellIds.add(cell.id);
      if (!REQUIRED_SURFACES.includes(cell.surface)) {
        errors.push(`cell ${cell.id}: surface must be workspace or portal`);
      }
      if (typeof cell.spec !== 'string' || !cell.spec.endsWith('.spec.ts')) {
        errors.push(`cell ${cell.id}: spec must be a .spec.ts path`);
      }
      if (!Number.isInteger(cell.expectedTests) || cell.expectedTests < 1) {
        errors.push(`cell ${cell.id}: expectedTests must be a positive whole number`);
      }
      if (!Number.isInteger(cell.repeatEach) || cell.repeatEach < 1) {
        errors.push(`cell ${cell.id}: repeatEach must be a positive whole number`);
      }
      if (!Array.isArray(cell.variants) || cell.variants.length === 0) {
        errors.push(`cell ${cell.id}: variants must be non-empty`);
      } else {
        for (const variantId of cell.variants) {
          if (!variants.has(variantId)) errors.push(`cell ${cell.id}: unknown variant ${variantId}`);
        }
      }
      if (!Array.isArray(cell.modes) || cell.modes.length === 0) {
        errors.push(`cell ${cell.id}: modes must be non-empty`);
      }
      if (cell.activityTrafficByMode !== undefined) {
        if (!isObject(cell.activityTrafficByMode)) {
          errors.push(`cell ${cell.id}: activityTrafficByMode must be an object`);
        } else {
          for (const [modeId, traffic] of Object.entries(cell.activityTrafficByMode)) {
            if (!['none', 'accepted', 'backpressure', 'failed'].includes(traffic)) {
              errors.push(`cell ${cell.id}: activityTrafficByMode.${modeId} is invalid`);
            }
          }
        }
      }
    }
    for (const required of REQUIRED_CELLS) {
      if (!cellIds.has(required)) errors.push(`matrix.browser.cells is missing cell "${required}"`);
    }
  }

  if (!isObject(matrix.budgets)) {
    errors.push('matrix.budgets is required');
  } else {
    for (const [section, keys] of Object.entries(REQUIRED_BUDGET_KEYS)) {
      if (!isObject(matrix.budgets[section])) {
        errors.push(`matrix.budgets.${section} is required`);
        continue;
      }
      for (const key of keys) {
        if (key === 'pairedP95DeltaMs') {
          if (!isObject(matrix.budgets[section][key])) {
            errors.push(`matrix.budgets.${section}.${key} is required`);
          } else {
            for (const deltaKey of ['acknowledgment', 'resultOrNavigation', 'firstLoad', 'businessBackendAction', 'businessBackendRead', 'job']) {
              if (!positiveNumber(matrix.budgets[section][key][deltaKey])) {
                errors.push(`matrix.budgets.${section}.${key}.${deltaKey} must be a positive number`);
              }
            }
          }
        } else if (!Number.isFinite(matrix.budgets[section][key]) || matrix.budgets[section][key] < 0) {
          errors.push(`matrix.budgets.${section}.${key} must be a non-negative number`);
        }
      }
    }
  }

  if (!isObject(matrix.k6)) {
    errors.push('matrix.k6 is required');
  } else {
    for (const key of REQUIRED_K6_KEYS) {
      if (!(key in matrix.k6)) errors.push(`matrix.k6 is missing ${key}`);
    }
    if (matrix.k6.warmupSeconds < 120) errors.push('matrix.k6.warmupSeconds must be >= 120');
    if (matrix.k6.blockMinutes < 20) errors.push('matrix.k6.blockMinutes must be >= 20');
    if (matrix.k6.blocks < 3) errors.push('matrix.k6.blocks must be >= 3');
    if (matrix.k6.soakMinutes < 30) errors.push('matrix.k6.soakMinutes must be >= 30');
    if (!Array.isArray(matrix.k6.concurrency) || !matrix.k6.concurrency.includes(25) || !matrix.k6.concurrency.includes(50)) {
      errors.push('matrix.k6.concurrency must include 25 and 50');
    }
    for (const role of ['staff', 'customer', 'vendor']) {
      if (!Array.isArray(matrix.k6.roles) || !matrix.k6.roles.includes(role)) {
        errors.push(`matrix.k6.roles must include ${role}`);
      }
    }
    if (!Array.isArray(matrix.k6.observedBatchSizesBytes) || !matrix.k6.observedBatchSizesBytes.includes(1889) || !matrix.k6.observedBatchSizesBytes.includes(2621)) {
      errors.push('matrix.k6.observedBatchSizesBytes must include the observed 1889 and 2621 byte full batches');
    }
    if (matrix.k6.burstMultiplier < 5) errors.push('matrix.k6.burstMultiplier must be >= 5');
    if (matrix.k6.bursts < 5) errors.push('matrix.k6.bursts must be >= 5');
  }

  if (!isObject(matrix.evidence) || !Array.isArray(matrix.evidence.requiredRecordFields) || matrix.evidence.requiredRecordFields.length === 0) {
    errors.push('matrix.evidence.requiredRecordFields must be non-empty');
  }

  if (errors.length > 0) {
    throw new ComparisonError(`Invalid matrix:\n- ${errors.join('\n- ')}`);
  }
  return matrix;
}

function hostMatches(hostname, allowedHosts) {
  const lower = hostname.toLowerCase();
  return allowedHosts.some((pattern) => {
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1).toLowerCase();
      return lower.endsWith(suffix) && lower.length > suffix.length;
    }
    return lower === pattern.toLowerCase();
  });
}

export function isLoopbackUrl(urlString, allowedHosts = ['localhost', '127.0.0.1', '*.localhost']) {
  if (typeof urlString !== 'string' || urlString.trim() === '') return false;
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  if (url.username || url.password) return false;
  if (url.pathname !== '/' && url.pathname !== '') return false;
  if (url.search || url.hash) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return hostMatches(host, allowedHosts);
}

function fileReadableNonEmpty(file) {
  try {
    const info = statSync(file);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

export function assertIsolatedEnvironment(matrix, env = process.env) {
  const errors = [];
  const isolation = matrix.isolation;
  if (env[isolation.isolatedFlag] !== '1') {
    errors.push(`${isolation.isolatedFlag}=1 is required; this harness refuses shared or production stacks`);
  }
  const urls = {};
  for (const name of isolation.requireExplicitBaseUrls) {
    const value = env[name];
    if (!value) {
      errors.push(`${name} must be explicitly set to the isolated stack origin`);
      continue;
    }
    if (!isLoopbackUrl(value, isolation.allowedHosts)) {
      errors.push(`${name} must be an explicit loopback URL matching ${isolation.allowedHosts.join(', ')}`);
      continue;
    }
    urls[name] = new URL(value);
  }
  const needsTrust = Object.values(urls).some((url) => url.protocol === 'https:');
  if (needsTrust) {
    const trust = env[isolation.trustEnv];
    if (!trust) {
      errors.push(`${isolation.trustEnv} must point to the isolated stack CA file for HTTPS origins`);
    } else if (!fileReadableNonEmpty(trust)) {
      errors.push(`${isolation.trustEnv}=${trust} is missing or empty`);
    }
  }
  if (isolation.caFileEnv && env[isolation.caFileEnv] && !fileReadableNonEmpty(env[isolation.caFileEnv])) {
    errors.push(`${isolation.caFileEnv}=${env[isolation.caFileEnv]} is missing or empty`);
  }
  if (errors.length > 0) {
    throw new ComparisonError(`Unsafe comparison environment:\n- ${errors.join('\n- ')}`);
  }
  return { baseUrl: env.BASE_URL, portalBaseUrl: env.PORTAL_E2E_BASE_URL };
}

export function parseArgs(argv) {
  const options = {
    matrix: DEFAULT_MATRIX,
    resultsDir: DEFAULT_RESULTS_DIR,
    mode: undefined,
    cells: [],
    variants: [],
    collect: false,
    run: false,
    list: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--matrix') options.matrix = argv[++i];
    else if (arg.startsWith('--matrix=')) options.matrix = arg.slice('--matrix='.length);
    else if (arg === '--results-dir') options.resultsDir = argv[++i];
    else if (arg.startsWith('--results-dir=')) options.resultsDir = arg.slice('--results-dir='.length);
    else if (arg === '--mode') options.mode = argv[++i];
    else if (arg.startsWith('--mode=')) options.mode = arg.slice('--mode='.length);
    else if (arg === '--cell') options.cells = (argv[++i] ?? '').split(',').filter(Boolean);
    else if (arg.startsWith('--cell=')) options.cells = arg.slice('--cell='.length).split(',').filter(Boolean);
    else if (arg === '--variant') options.variants = (argv[++i] ?? '').split(',').filter(Boolean);
    else if (arg.startsWith('--variant=')) options.variants = arg.slice('--variant='.length).split(',').filter(Boolean);
    else if (arg === '--collect') options.collect = true;
    else if (arg === '--run') options.run = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new ComparisonError(`Unknown argument: ${arg}`);
  }
  if (options.matrix === undefined || options.resultsDir === undefined) {
    throw new ComparisonError('--matrix and --results-dir need a path');
  }
  return options;
}

export function parseListTotal(text) {
  const matches = [...String(text).matchAll(/^Total: (\d+) tests? in \d+ files?\s*$/gm)];
  const last = matches.at(-1);
  if (!last) return undefined;
  return Number(last[1]);
}

export function parseListFiles(text) {
  const files = new Set();
  for (const match of String(text).matchAll(/([\w./-]+\.spec\.ts):\d+:\d+/g)) files.add(match[1]);
  return files;
}

export function parsePlaywrightReport(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ComparisonError(`Playwright JSON report is not valid JSON: ${error.message}`);
  }
  const specFiles = new Set();
  let executed = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let total = 0;

  function visitSuite(suite) {
    if (!isObject(suite)) return;
    for (const spec of suite.specs ?? []) {
      if (!isObject(spec)) continue;
      if (typeof spec.file === 'string') specFiles.add(spec.file);
      for (const test of spec.tests ?? []) {
        total += 1;
        const results = Array.isArray(test.results) ? test.results : [];
        if (results.length === 0) {
          skipped += 1;
          continue;
        }
        executed += 1;
        const statuses = results.map((result) => result?.status);
        const testStatus = test.status;
        if (statuses.includes('failed') || statuses.includes('timedOut') || statuses.includes('interrupted') || testStatus === 'unexpected') {
          failed += 1;
        } else if (statuses.includes('skipped') || testStatus === 'skipped') {
          skipped += 1;
        } else if (statuses.every((status) => status === 'passed') && testStatus !== 'flaky') {
          passed += 1;
        } else if (statuses.includes('passed')) {
          passed += 1;
        } else {
          failed += 1;
        }
      }
    }
    for (const child of suite.suites ?? []) visitSuite(child);
  }

  for (const suite of parsed?.suites ?? []) visitSuite(suite);
  const stats = isObject(parsed?.stats) ? parsed.stats : {};
  if (total === 0 && (stats.expected || stats.unexpected || stats.skipped || stats.flaky)) {
    total = Number(stats.expected ?? 0) + Number(stats.unexpected ?? 0) + Number(stats.skipped ?? 0) + Number(stats.flaky ?? 0);
    executed = total - Number(stats.skipped ?? 0);
    passed = Number(stats.expected ?? 0) + Number(stats.flaky ?? 0);
    failed = Number(stats.unexpected ?? 0);
    skipped = Number(stats.skipped ?? 0);
  }
  if (total === 0) throw new ComparisonError('Playwright JSON report contains zero tests');
  return { total, executed, passed, failed, skipped, specFiles, stats };
}

export function parseEvidenceJsonl(text, file = '<evidence>') {
  const records = [];
  const lines = String(text).split('\n');
  lines.forEach((line, index) => {
    if (line.trim() === '') return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new ComparisonError(`${file}:${index + 1}: invalid JSON evidence (${error.message})`);
    }
    if (!isObject(parsed) || parsed.v !== 1) {
      throw new ComparisonError(`${file}:${index + 1}: evidence record must be an object with v=1`);
    }
    records.push(parsed);
  });
  return records;
}

export function validateEvidenceRecords(records, matrix, expected, file = '<evidence>') {
  const required = matrix.evidence.requiredRecordFields;
  const errors = [];
  records.forEach((record, index) => {
    const where = `${file} record ${index + 1}`;
    for (const field of required) {
      if (!(field in record)) errors.push(`${where}: missing ${field}`);
    }
    if (record.v !== 1) errors.push(`${where}: v must be 1`);
    if (expected.cell && record.cell !== expected.cell) errors.push(`${where}: cell ${record.cell} does not match ${expected.cell}`);
    if (expected.mode && record.mode !== expected.mode) errors.push(`${where}: mode ${record.mode} does not match ${expected.mode}`);
    if (expected.block && Number(record.block) !== Number(expected.block)) {
      errors.push(`${where}: block ${record.block} does not match ${expected.block}`);
    }
    if (!Array.isArray(record.requestIds)) errors.push(`${where}: requestIds must be an array`);
    if (typeof record.action !== 'string' || record.action.trim() === '') errors.push(`${where}: action must be a non-empty id`);
    for (const field of ['pageMs', 'activityRequests', 'activityBytes', 'activityAccepted']) {
      if (!nonNegativeNumber(record[field])) errors.push(`${where}: ${field} must be a non-negative number`);
    }
    if (record.kind === 'action') {
      if (typeof record.matched !== 'boolean') errors.push(`${where}: matched must be boolean on action records`);
      if (typeof record.success !== 'boolean') errors.push(`${where}: success must be boolean on action records`);
    }
  });
  if (errors.length > 0) throw new ComparisonError(`Invalid evidence:\n- ${errors.join('\n- ')}`);
  return records;
}

export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return undefined;
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank - 1))];
}

export function mean(values) {
  if (!Array.isArray(values) || values.length === 0) return undefined;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

export function sampleStdDev(values) {
  if (!Array.isArray(values) || values.length < 2) return 0;
  const average = mean(values);
  const variance = values.reduce((total, value) => total + (value - average) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

const T_CRITICAL_95 = {
  2: 12.706,
  3: 4.303,
  4: 3.182,
  5: 2.776,
  6: 2.571,
  7: 2.447,
  8: 2.365,
  9: 2.306,
  10: 2.262,
  11: 2.228,
  12: 2.201,
  13: 2.179,
  14: 2.16,
  15: 2.145,
  16: 2.131,
  17: 2.12,
  18: 2.11,
  19: 2.101,
  20: 2.093,
};

export function pairedDeltaCi(pairs) {
  if (!Array.isArray(pairs) || pairs.length < 2) return null;
  const deltas = pairs.map(([a, b]) => a - b);
  const average = mean(deltas);
  const sd = sampleStdDev(deltas);
  const n = deltas.length;
  const critical = T_CRITICAL_95[n] ?? 1.96;
  const margin = critical * (sd / Math.sqrt(n));
  return {
    n,
    mean: average,
    sd,
    ci95: [average - margin, average + margin],
    upper: average + margin,
    lower: average - margin,
  };
}

export function resultPath(resultsDir, mode, cellId, variantId, block, file) {
  return path.join(resultsDir, mode, cellId, variantId, `block-${block}`, file);
}

function runCommand(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    env: options.env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 30 * 60 * 1000,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function childOutput(result) {
  const text = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim();
  return text.slice(-600);
}

function pnpmCommand(env = process.env) {
  return env.ACTIVITY_COMPARE_PNPM || 'pnpm';
}

function playwrightBaseArgs(cell) {
  if (cell.surface === 'workspace') {
    return ['--filter', '@bos/workspace', 'exec', 'playwright', 'test'];
  }
  return ['--filter', '@bos/portal', 'exec', 'playwright', 'test'];
}

function cellProjectArgs(cell) {
  if (cell.project) return [`--project=${cell.project}`];
  return [];
}

export function listingMatchesSpec(files, spec) {
  const normalized = spec.replace(/^e2e\//, '');
  for (const file of files) {
    const clean = String(file).replace(/^e2e\//, '');
    if (clean === normalized) return true;
  }
  return false;
}

export function specFileExists(cell, root = REPO_ROOT) {
  const app = cell.surface === 'workspace' ? 'workspace' : 'portal';
  return existsSync(path.join(root, 'apps', app, cell.spec));
}

export function discoverCell(cell, { root = REPO_ROOT, env = process.env, pnpm = pnpmCommand(env) } = {}) {
  if (!specFileExists(cell, root)) {
    throw new ComparisonError(`cell ${cell.id}: spec file apps/${cell.surface}/${cell.spec} is missing`);
  }
  const args = [...playwrightBaseArgs(cell), ...cellProjectArgs(cell), '--list', '--reporter=list', cell.spec];
  const result = runCommand(pnpm, args, { env, timeout: 120_000 });
  if (result.status !== 0) {
    throw new ComparisonError(`cell ${cell.id}: Playwright discovery failed (exit ${result.status}): ${childOutput(result)}`);
  }
  const discovered = parseListTotal(result.stdout);
  if (discovered === undefined || discovered === 0) {
    throw new ComparisonError(`cell ${cell.id}: Playwright discovered zero tests`);
  }
  const files = parseListFiles(result.stdout);
  if (!listingMatchesSpec(files, cell.spec)) {
    throw new ComparisonError(`cell ${cell.id}: discovered tests do not include manifest spec ${cell.spec}`);
  }
  if (discovered !== cell.expectedTests) {
    throw new ComparisonError(`cell ${cell.id}: discovered ${discovered} tests, manifest expects ${cell.expectedTests}`);
  }
  return { discovered, files: [...files] };
}

function selectedCells(matrix, options) {
  let cells = matrix.browser.cells;
  if (options.cells.length > 0) {
    const known = new Set(cells.map((cell) => cell.id));
    for (const id of options.cells) if (!known.has(id)) throw new ComparisonError(`Unknown cell filter: ${id}`);
    cells = cells.filter((cell) => options.cells.includes(cell.id));
  }
  return cells;
}

function selectedVariants(matrix, cell, options) {
  if (options.variants.length === 0) return cell.variants;
  const known = new Map(matrix.browser.variants.map((variant) => [variant.id, variant]));
  for (const id of options.variants) if (!known.has(id)) throw new ComparisonError(`Unknown variant filter: ${id}`);
  const selected = cell.variants.filter((id) => options.variants.includes(id));
  return selected;
}

export function collectMode({ matrix, options, modeId, env = process.env, root = REPO_ROOT, pnpm = pnpmCommand(env) }) {
  const mode = matrix.modes.find((entry) => entry.id === modeId);
  if (!mode) throw new ComparisonError(`Unknown mode: ${modeId}`);
  const urls = assertIsolatedEnvironment(matrix, env);
  const variants = new Map(matrix.browser.variants.map((variant) => [variant.id, variant]));
  const cells = selectedCells(matrix, options);
  if (cells.length === 0) throw new ComparisonError('No cells selected');
  const results = [];
  for (const cell of cells) {
    if (!cell.modes.includes(modeId)) continue;
    const discovery = discoverCell(cell, { root, env, pnpm });
    const discoveryFile = resultPath(options.resultsDir, modeId, cell.id, '_discovery', 0, 'discovery.json');
    mkdirSync(path.dirname(discoveryFile), { recursive: true });
    writeFileSync(
      discoveryFile,
      `${JSON.stringify({ cell: cell.id, discovered: discovery.discovered, files: discovery.files, expectedTests: cell.expectedTests })}\n`,
    );
    for (const variantId of selectedVariants(matrix, cell, options)) {
      const variant = variants.get(variantId);
      for (let block = 1; block <= matrix.blocks.required; block += 1) {
        const evidenceFile = resultPath(options.resultsDir, modeId, cell.id, variantId, block, 'evidence.jsonl');
        const reportFile = resultPath(options.resultsDir, modeId, cell.id, variantId, block, 'report.json');
        const runFile = resultPath(options.resultsDir, modeId, cell.id, variantId, block, 'run.json');
        const artifactDir = resultPath(options.resultsDir, modeId, cell.id, variantId, block, 'artifacts');
        mkdirSync(path.dirname(evidenceFile), { recursive: true });
        rmSync(evidenceFile, { force: true });
        rmSync(reportFile, { force: true });
        const runEnv = {
          ...env,
          BASE_URL: urls.baseUrl,
          PORTAL_E2E_BASE_URL: urls.portalBaseUrl,
          ACTIVITY_EVIDENCE_FILE: evidenceFile,
          ACTIVITY_COMPARE_CELL: cell.id,
          ACTIVITY_COMPARE_MODE: modeId,
          ACTIVITY_COMPARE_BLOCK: String(block),
          ACTIVITY_VARIANT_ID: variant.id,
          ACTIVITY_ENGINE: variant.engine,
          ACTIVITY_DEVICE: variant.device,
          ACTIVITY_NETWORK: variant.network,
          ACTIVITY_INPUT: variant.input,
          ACTIVITY_NAVIGATION: variant.navigation,
          PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile,
        };
        const args = [
          ...playwrightBaseArgs(cell),
          ...cellProjectArgs(cell),
          `--repeat-each=${cell.repeatEach}`,
          '--reporter=json',
          `--output=${artifactDir}`,
          cell.spec,
        ];
        const run = runCommand(pnpm, args, { env: runEnv, timeout: 60 * 60 * 1000 });
        let reportText = '';
        if (existsSync(reportFile)) reportText = readFileSync(reportFile, 'utf8');
        else reportText = run.stdout;
        let report;
        try {
          report = parsePlaywrightReport(reportText);
        } catch (error) {
          throw new ComparisonError(`cell ${cell.id} / ${variantId} / block ${block}: ${error.message}`);
        }
        const expectedExecuted = cell.expectedTests * cell.repeatEach;
        writeFileSync(
          runFile,
          `${JSON.stringify({
            cell: cell.id,
            mode: modeId,
            variant: variantId,
            block,
            expectedTests: cell.expectedTests,
            repeatEach: cell.repeatEach,
            expectedExecuted,
            discovered: discovery.discovered,
            executed: report.executed,
            passed: report.passed,
            failed: report.failed,
            skipped: report.skipped,
            total: report.total,
            exitStatus: run.status,
          })}\n`,
        );
        if (run.error) throw new ComparisonError(`cell ${cell.id}: could not start Playwright: ${run.error.message}`);
        if (report.executed !== expectedExecuted) {
          throw new ComparisonError(`${cell.id}/${variantId}/block-${block}: executed ${report.executed} tests, expected ${expectedExecuted} (discovered ${discovery.discovered})`);
        }
        if (report.skipped !== 0) {
          throw new ComparisonError(`${cell.id}/${variantId}/block-${block}: ${report.skipped} skipped test(s) are forbidden`);
        }
        if (report.failed !== 0 || run.status !== 0) {
          throw new ComparisonError(`${cell.id}/${variantId}/block-${block}: ${report.failed} test failure(s), Playwright exit ${run.status}`);
        }
        if (!existsSync(evidenceFile)) {
          throw new ComparisonError(`${cell.id}/${variantId}/block-${block}: spec emitted no evidence file`);
        }
        const records = validateEvidenceRecords(
          parseEvidenceJsonl(readFileSync(evidenceFile, 'utf8'), evidenceFile),
          matrix,
          { cell: cell.id, mode: modeId, block },
          evidenceFile,
        );
        validateVariantEvidence(records, variant, cell, matrix, `${cell.id}/${variantId}/block-${block}`);
        results.push({ cell: cell.id, mode: modeId, variant: variantId, block, records: records.length });
      }
    }
  }
  return results;
}

function readBlockEvidence(resultsDir, modeId, cellId, variantId, block) {
  const file = resultPath(resultsDir, modeId, cellId, variantId, block, 'evidence.jsonl');
  if (!existsSync(file)) return { file, missing: true, records: [] };
  const records = parseEvidenceJsonl(readFileSync(file, 'utf8'), file);
  return { file, missing: false, records };
}

function readBlockRun(resultsDir, modeId, cellId, variantId, block) {
  const file = resultPath(resultsDir, modeId, cellId, variantId, block, 'run.json');
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function validateVariantEvidence(records, variant, cell, matrix, label) {
  const errors = [];
  for (const record of records) {
    if (record.surface !== cell.surface) errors.push(`${label}: record surface ${record.surface} does not match ${cell.surface}`);
    if (record.flow !== undefined && !cell.flows.includes(record.flow)) {
      errors.push(`${label}: record flow ${record.flow} is not in cell flows`);
    }
    for (const [field, expected] of [
      ['variant', variant.id],
      ['engine', variant.engine],
      ['device', variant.device],
      ['network', variant.network],
      ['input', variant.input],
      ['navigation', variant.navigation],
    ]) {
      if (record[field] !== undefined && record[field] !== expected) {
        errors.push(`${label}: record ${field}=${record[field]} does not match variant ${expected}`);
      }
    }
  }
  if (errors.length > 0) throw new ComparisonError(`Invalid variant evidence:\n- ${errors.join('\n- ')}`);
}

function collectModeSums(records) {
  const summaries = records.filter((record) => record.kind === 'activity-summary');
  const sources = summaries.length > 0 ? summaries : records.filter((record) => record.kind === 'action');
  const requests = sources.reduce((total, record) => total + (record.activityRequests ?? 0), 0);
  const accepted = sources.reduce((total, record) => total + (record.activityAccepted ?? 0), 0);
  const bytes = sources.reduce((total, record) => total + (record.activityBytes ?? 0), 0);
  const statuses = sources.flatMap((record) => (Array.isArray(record.activityStatuses) ? record.activityStatuses : []));
  const losses = sources.reduce((total, record) => total + (record.lossCount ?? 0), 0);
  return { requests, accepted, bytes, statuses, losses };
}

function evaluateModeTraffic(mode, sums, failures, label, variant) {
  if (variant.expectedFailure) return;
  const traffic = mode.activityTraffic;
  if (traffic === 'none') {
    if (sums.requests !== 0 || sums.accepted !== 0) {
      failures.push({ code: 'activity_traffic_off', message: `${label}: expected zero activity traffic, observed ${sums.requests} request(s) and ${sums.accepted} accepted` });
    }
    return;
  }
  if (traffic === 'accepted') {
    if (sums.requests === 0) failures.push({ code: 'activity_traffic_missing', message: `${label}: expected activity traffic, observed zero requests` });
    else if (sums.accepted === 0) failures.push({ code: 'activity_not_accepted', message: `${label}: ${sums.requests} activity request(s) but zero accepted batches` });
    const rejected = sums.statuses.filter((status) => status < 200 || status >= 300);
    if (rejected.length > 0) failures.push({ code: 'activity_rejected', message: `${label}: rejected activity statuses ${rejected.join(',')}` });
  } else if (traffic === 'backpressure') {
    if (sums.requests === 0) failures.push({ code: 'activity_backpressure_missing', message: `${label}: expected attempted activity traffic under backpressure` });
    const pressured = sums.statuses.some((status) => status === 429 || status === 503 || status === 504) || sums.losses > 0 || sums.accepted < sums.requests;
    if (!pressured) failures.push({ code: 'activity_backpressure_not_observed', message: `${label}: saturated mode showed no 429/5xx, loss or boundary admission` });
  } else if (traffic === 'failed') {
    if (sums.requests === 0) failures.push({ code: 'activity_unreachable_missing', message: `${label}: expected attempted activity traffic while ingest is unreachable` });
    if (sums.accepted > 0) failures.push({ code: 'activity_unreachable_accepted', message: `${label}: unreachable mode accepted ${sums.accepted} batch(es)` });
    if (sums.requests > 0 && sums.statuses.length > 0 && sums.statuses.some((status) => status >= 200 && status < 300)) {
      failures.push({ code: 'activity_unreachable_success_status', message: `${label}: unreachable mode returned a success status` });
    }
  }
}

function budgetP95Absolute(records, budget, failures, label) {
  const successes = records.filter(
    (record) => record.kind === 'action' && record.success && record.matched && !record.expectedFailure && !record.slowUpload,
  );
  const pageValues = successes.map((record) => record.pageMs).filter((value) => nonNegativeNumber(value));
  const pageP95 = percentile(pageValues, 95);
  if (pageP95 !== undefined && pageP95 > budget.pageGoodMs) {
    failures.push({ code: 'absolute_page_good', message: `${label}: page p95 ${pageP95.toFixed(2)} ms exceeds good ${budget.pageGoodMs} ms` });
  }
  for (const [budgetClass, goodMs, poorMs] of [
    ['action', budget.actionBackendGoodMs, budget.actionBackendPoorMs],
    ['read', budget.readBackendGoodMs, budget.readBackendPoorMs],
    ['job', budget.jobGoodMs, budget.jobPoorMs],
  ]) {
    const values = successes
      .filter((record) => (record.budgetClass ?? 'action') === budgetClass)
      .map((record) => record.businessMs)
      .filter((value) => nonNegativeNumber(value));
    const p95 = percentile(values, 95);
    if (p95 !== undefined && p95 > goodMs) {
      failures.push({ code: 'absolute_backend_good', message: `${label}: ${budgetClass} business p95 ${p95.toFixed(2)} ms exceeds good ${goodMs} ms (poor ${poorMs} ms)` });
    }
  }
}

export function evaluate({ matrix, resultsDir, root = REPO_ROOT }) {
  const failures = [];
  const summaries = [];
  const variants = new Map(matrix.browser.variants.map((variant) => [variant.id, variant]));
  const evidenceByKey = new Map();

  for (const cell of matrix.browser.cells) {
    if (!specFileExists(cell, root)) failures.push({ code: 'missing_spec', message: `cell ${cell.id}: spec apps/${cell.surface}/${cell.spec} is missing` });
    for (const mode of matrix.modes) {
      if (!cell.modes.includes(mode.id)) continue;
      for (const variantId of cell.variants) {
        const variant = variants.get(variantId);
        const key = `${cell.id}/${mode.id}/${variantId}`;
        const retained = [];
        const blocks = new Set();
        const matchedKeys = new Set();
        const unmatched = [];
        const failed = [];
        const expectedFailures = [];
        for (let block = 1; block <= matrix.blocks.required; block += 1) {
          const run = readBlockRun(resultsDir, mode.id, cell.id, variantId, block);
          if (!run) {
            failures.push({ code: 'missing_run', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: missing run.json` });
            continue;
          }
          if (run.skipped !== 0) failures.push({ code: 'skipped_tests', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: ${run.skipped} skipped` });
          if (run.failed !== 0) failures.push({ code: 'failed_tests', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: ${run.failed} failed` });
          if (run.executed !== run.expectedExecuted || run.executed === 0) {
            failures.push({ code: 'executed_count', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: executed ${run.executed} != expected ${run.expectedExecuted}` });
          }
          if (run.discovered !== run.expectedTests) {
            failures.push({ code: 'discovery_count', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: discovered ${run.discovered} != manifest ${run.expectedTests}` });
          }
          let evidence;
          try {
            evidence = readBlockEvidence(resultsDir, mode.id, cell.id, variantId, block);
          } catch (error) {
            failures.push({ code: 'invalid_evidence', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: ${error.message}` });
            continue;
          }
          if (evidence.missing) {
            failures.push({ code: 'missing_evidence', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: missing evidence.jsonl` });
            continue;
          }
          if (evidence.records.length === 0) {
            failures.push({ code: 'empty_evidence', message: `${cell.id}/${mode.id}/${variantId}/block-${block}: empty evidence.jsonl` });
            continue;
          }
          try {
            validateEvidenceRecords(evidence.records, matrix, { cell: cell.id, mode: mode.id, block }, evidence.file);
            validateVariantEvidence(evidence.records, variant, cell, matrix, `${key}/block-${block}`);
          } catch (error) {
            failures.push({ code: 'invalid_evidence', message: error.message });
            continue;
          }
          retained.push(...evidence.records.map((record) => ({ ...record, block })));
          const actions = evidence.records.filter((record) => record.kind === 'action');
          for (const action of actions) {
            if (action.expectedFailure === true) {
              expectedFailures.push(action);
              continue;
            }
            if (action.success === false) {
              failed.push(action);
              continue;
            }
            if (action.matched !== true) {
              unmatched.push(action);
              continue;
            }
            if (typeof action.action !== 'string' || action.action.trim() === '') {
              unmatched.push(action);
              continue;
            }
            matchedKeys.add(action.action);
            blocks.add(block);
          }
        }
        const minActions = variant.minActions ?? matrix.blocks.minDistinctSuccessfulMatchedActions;
        if (matchedKeys.size < minActions) {
          failures.push({ code: 'min_matched_actions', message: `${key}: ${matchedKeys.size} distinct successful matched actions, need ${minActions}` });
        }
        if (minActions > 0 && blocks.size < matrix.blocks.required) {
          failures.push({ code: 'blocks_covered', message: `${key}: successful matched actions cover ${blocks.size} block(s), need ${matrix.blocks.required}` });
        }
        if (minActions > 0) {
          for (let block = 1; block <= matrix.blocks.required; block += 1) {
            const blockActions = retained.filter((record) => record.block === block && record.kind === 'action' && record.success && record.matched && !record.expectedFailure);
            const distinct = new Set(blockActions.map((action) => action.action)).size;
            if (distinct < matrix.blocks.minMatchedActionsPerBlock) {
              failures.push({ code: 'block_min_actions', message: `${key}/block-${block}: ${distinct} distinct matched actions, need ${matrix.blocks.minMatchedActionsPerBlock}` });
            }
          }
        }
        if (variant.expectedFailure) {
          if (expectedFailures.length === 0) failures.push({ code: 'expected_failure_missing', message: `${key}: offline variant must record an explicit expected failure` });
        }
        if (unmatched.length > matrix.blocks.maxUnmatchedAttempts) {
          failures.push({ code: 'unmatched_attempts', message: `${key}: ${unmatched.length} unmatched attempt(s)` });
        }
        if (failed.length > matrix.blocks.maxFailedAttempts) {
          failures.push({ code: 'failed_attempts', message: `${key}: ${failed.length} failed attempt(s), allowed ${matrix.blocks.maxFailedAttempts}` });
        }
        const modeEntry = matrix.modes.find((entry) => entry.id === mode.id);
        const effectiveMode = cell.activityTrafficByMode?.[mode.id]
          ? { ...modeEntry, activityTraffic: cell.activityTrafficByMode[mode.id] }
          : modeEntry;
        evaluateModeTraffic(effectiveMode, collectModeSums(retained), failures, key, variant);
        budgetP95Absolute(retained, matrix.budgets.baseline, failures, key);
        const modesOn = ['structured', 'synthetic', 'saturated', 'unreachable'];
        if (modesOn.includes(mode.id) && !variant.expectedFailure && effectiveMode.activityTraffic === 'accepted') {
          const sums = collectModeSums(retained);
          if (sums.requests > 0 && sums.accepted === 0) {
            failures.push({ code: 'on_traffic_not_accepted', message: `${key}: no accepted activity batches` });
          }
        }
        evidenceByKey.set(key, retained);
        summaries.push({
          cell: cell.id,
          mode: mode.id,
          variant: variantId,
          matched: matchedKeys.size,
          failed: failed.length,
          unmatched: unmatched.length,
          expectedFailures: expectedFailures.length,
          blocks: [...blocks].sort(),
          records: retained.length,
        });
      }
    }
  }

  const offKey = (cell, variant) => `${cell.id}/off/${variant}`;
  for (const cell of matrix.browser.cells) {
    for (const variantId of cell.variants) {
      const variant = variants.get(variantId);
      if (variant.expectedFailure) continue;
      const off = evidenceByKey.get(offKey(cell, variantId));
      if (!off) continue;
      const offLongTasks = off
        .filter((record) => record.kind === 'browser')
        .flatMap((record) => (Array.isArray(record.longTasks) ? record.longTasks : []))
        .filter((duration) => duration >= 50).length;
      for (const onMode of ['structured', 'synthetic', 'saturated', 'unreachable']) {
        const onKey = `${cell.id}/${onMode}/${variantId}`;
        const onRecords = evidenceByKey.get(onKey);
        if (!onRecords) continue;
        const onLongTasks = onRecords
          .filter((record) => record.kind === 'browser')
          .flatMap((record) => (Array.isArray(record.longTasks) ? record.longTasks : []))
          .filter((duration) => duration >= 50).length;
        if (onLongTasks > offLongTasks) {
          failures.push({
            code: 'long_task_budget',
            message: `${onKey}: ${onLongTasks} long task(s) >= 50 ms attributable above off (${offLongTasks}); budget ${matrix.budgets.on.attributableLongTask50Ms}`,
          });
        }
      }
      for (const onMode of ['structured', 'synthetic']) {
        const onKey = `${cell.id}/${onMode}/${variantId}`;
        const onRecords = evidenceByKey.get(onKey);
        if (!onRecords) continue;
        for (const offMode of ['off', 'baseline']) {
          const baseKey = `${cell.id}/${offMode}/${variantId}`;
          const baseRecords = evidenceByKey.get(baseKey);
          if (!baseRecords) continue;
          const pairs = [];
          const ackPairs = [];
          const firstLoadPairs = [];
          const backendPairs = { action: [], read: [], job: [] };
          for (let block = 1; block <= matrix.blocks.required; block += 1) {
            const baseBlock = baseRecords.filter((record) => record.block === block && record.kind === 'action' && record.success && record.matched && !record.expectedFailure && !record.slowUpload);
            const onBlock = onRecords.filter((record) => record.block === block && record.kind === 'action' && record.success && record.matched && !record.expectedFailure && !record.slowUpload);
            const bp = percentile(baseBlock.map((record) => record.pageMs), 95);
            const op = percentile(onBlock.map((record) => record.pageMs), 95);
            if (bp !== undefined && op !== undefined) pairs.push([op, bp]);
            const bAck = percentile(baseBlock.map((record) => record.ackMs).filter((value) => nonNegativeNumber(value)), 95);
            const oAck = percentile(onBlock.map((record) => record.ackMs).filter((value) => nonNegativeNumber(value)), 95);
            if (bAck !== undefined && oAck !== undefined) ackPairs.push([oAck, bAck]);
            for (const budgetClass of ['action', 'read', 'job']) {
              const bBackend = percentile(
                baseBlock.filter((record) => (record.budgetClass ?? 'action') === budgetClass).map((record) => record.businessMs).filter((value) => nonNegativeNumber(value)),
                95,
              );
              const oBackend = percentile(
                onBlock.filter((record) => (record.budgetClass ?? 'action') === budgetClass).map((record) => record.businessMs).filter((value) => nonNegativeNumber(value)),
                95,
              );
              if (bBackend !== undefined && oBackend !== undefined) backendPairs[budgetClass].push([oBackend, bBackend]);
            }
            const baseLoad = mean(baseRecords.filter((record) => record.block === block && record.kind === 'browser').map((record) => record.firstLoadMs).filter((value) => nonNegativeNumber(value)));
            const onLoad = mean(onRecords.filter((record) => record.block === block && record.kind === 'browser').map((record) => record.firstLoadMs).filter((value) => nonNegativeNumber(value)));
            if (baseLoad !== undefined && onLoad !== undefined) firstLoadPairs.push([onLoad, baseLoad]);
          }
          if (pairs.length < 2) {
            failures.push({ code: 'paired_blocks_missing', message: `${onKey} vs ${offMode}: fewer than 2 paired blocks for delta CI` });
            continue;
          }
          const delta = pairedDeltaCi(pairs);
          if (delta && delta.upper > matrix.budgets.on.pairedP95DeltaMs.resultOrNavigation) {
            failures.push({
              code: 'paired_delta_result',
              message: `${onKey} vs ${offMode}: p95 result delta ${delta.mean.toFixed(2)} ms, 95% CI upper ${delta.upper.toFixed(2)} ms exceeds ${matrix.budgets.on.pairedP95DeltaMs.resultOrNavigation} ms; rerun if noisy`,
            });
          }
          const ackDelta = pairedDeltaCi(ackPairs);
          if (ackDelta && ackDelta.upper > matrix.budgets.on.pairedP95DeltaMs.acknowledgment) {
            failures.push({
              code: 'paired_delta_ack',
              message: `${onKey} vs ${offMode}: acknowledgment delta ${ackDelta.mean.toFixed(2)} ms, 95% CI upper ${ackDelta.upper.toFixed(2)} ms exceeds ${matrix.budgets.on.pairedP95DeltaMs.acknowledgment} ms; rerun if noisy`,
            });
          }
          const firstLoadDelta = pairedDeltaCi(firstLoadPairs);
          if (firstLoadDelta && firstLoadDelta.upper > matrix.budgets.on.pairedP95DeltaMs.firstLoad) {
            failures.push({
              code: 'paired_delta_first_load',
              message: `${onKey} vs ${offMode}: first-load delta ${firstLoadDelta.mean.toFixed(2)} ms, 95% CI upper ${firstLoadDelta.upper.toFixed(2)} ms exceeds ${matrix.budgets.on.pairedP95DeltaMs.firstLoad} ms; rerun if noisy`,
            });
          }
          for (const [budgetClass, budgetKey] of [
            ['action', 'businessBackendAction'],
            ['read', 'businessBackendRead'],
            ['job', 'job'],
          ]) {
            const backendDelta = pairedDeltaCi(backendPairs[budgetClass]);
            if (backendDelta && backendDelta.upper > matrix.budgets.on.pairedP95DeltaMs[budgetKey]) {
              failures.push({
                code: 'paired_delta_backend',
                message: `${onKey} vs ${offMode}: ${budgetClass} backend delta ${backendDelta.mean.toFixed(2)} ms, 95% CI upper ${backendDelta.upper.toFixed(2)} ms exceeds ${matrix.budgets.on.pairedP95DeltaMs[budgetKey]} ms; rerun if noisy`,
              });
            }
          }
        }
      }
    }
  }

  const totalMatched = summaries.reduce((total, entry) => total + entry.matched, 0);
  return { ok: failures.length === 0, failures, summaries, totalMatched };
}

export function formatReport(result) {
  const lines = [];
  lines.push(`activity compare: ${result.ok ? 'PASS' : 'FAIL'} (${result.summaries.length} cell-mode-variant cells, ${result.totalMatched} distinct matched actions)`);
  lines.push('cell | mode | variant | matched | failed | unmatched | expected-failed | blocks');
  for (const entry of result.summaries) {
    lines.push(`${entry.cell} | ${entry.mode} | ${entry.variant} | ${entry.matched} | ${entry.failed} | ${entry.unmatched} | ${entry.expectedFailures} | ${entry.blocks.join(',') || '-'}`);
  }
  if (!result.ok) {
    lines.push('');
    lines.push(`failures (${result.failures.length}):`);
    for (const failure of result.failures) lines.push(`- [${failure.code}] ${failure.message}`);
  }
  return lines.join('\n');
}

export function usage() {
  return [
    'Usage: node tools/activity/compare.mjs --matrix perf/activity-matrix.json [options]',
    '',
    'Options:',
    '  --collect             Run the selected cells for the active mode and record evidence, without gating',
    '  --run                 Run the active mode before gating (or set ACTIVITY_COMPARE_RUN=1)',
    '  --mode <mode>         Active mode: baseline|off|structured|synthetic|saturated|unreachable',
    '  --cell <csv>          Limit cells (collect only)',
    '  --variant <csv>       Limit variants (collect only)',
    '  --results-dir <dir>   Evidence directory (default .dev/activity-compare)',
    '  --list                Verify Playwright discovery counts against the manifest only',
    '',
    'Isolation is enforced: ACTIVITY_COMPARE_ISOLATED=1, explicit loopback BASE_URL and',
    'PORTAL_E2E_BASE_URL, and NODE_EXTRA_CA_CERTS for HTTPS origins are required.',
    'Set ACTIVITY_COMPARE_PNPM to override the pnpm executable when the repo pins pnpm 11.',
  ].join('\n');
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let options;
  try {
    options = parseArgs(argv);
    if (options.help) {
      process.stdout.write(`${usage()}\n`);
      return 0;
    }
    const matrix = loadMatrix(options.matrix);
    assertIsolatedEnvironment(matrix, env);
    if (options.mode && !matrix.modes.some((mode) => mode.id === options.mode)) {
      throw new ComparisonError(`Unknown mode: ${options.mode}`);
    }
    if (options.list) {
      let count = 0;
      for (const cell of matrix.browser.cells) {
        discoverCell(cell, { env });
        count += 1;
      }
      process.stdout.write(`activity compare: discovery OK for ${count} cells (manifest matches --list)\n`);
      return 0;
    }
    const activeMode = options.mode ?? env.ACTIVITY_COMPARE_MODE;
    const shouldRun = options.collect || options.run || env.ACTIVITY_COMPARE_RUN === '1';
    if (options.collect) {
      if (!activeMode) throw new ComparisonError('--collect requires --mode or ACTIVITY_COMPARE_MODE');
      const runs = collectMode({ matrix, options, modeId: activeMode, env });
      process.stdout.write(`activity compare: collected ${runs.length} block run(s) for mode ${activeMode} into ${options.resultsDir}\n`);
      return 0;
    }
    if (options.run || env.ACTIVITY_COMPARE_RUN === '1') {
      if (!activeMode) {
        const resolved = matrix.modes.filter((mode) => env[`ACTIVITY_${mode.id.toUpperCase()}_BASE_URL`] && env[`ACTIVITY_${mode.id.toUpperCase()}_PORTAL_E2E_BASE_URL`]);
        if (resolved.length === 0) throw new ComparisonError('--run requires --mode/ACTIVITY_COMPARE_MODE or explicit per-mode ACTIVITY_<MODE>_BASE_URL and ACTIVITY_<MODE>_PORTAL_E2E_BASE_URL pairs');
        for (const mode of resolved) {
          collectMode({
            matrix,
            options,
            modeId: mode.id,
            env: {
              ...env,
              BASE_URL: env[`ACTIVITY_${mode.id.toUpperCase()}_BASE_URL`],
              PORTAL_E2E_BASE_URL: env[`ACTIVITY_${mode.id.toUpperCase()}_PORTAL_E2E_BASE_URL`],
            },
          });
        }
      } else {
        collectMode({
          matrix,
          options,
          modeId: activeMode,
          env: {
            ...env,
            ...(env.ACTIVITY_COMPARE_MODE === activeMode ? {} : { BASE_URL: env.BASE_URL, PORTAL_E2E_BASE_URL: env.PORTAL_E2E_BASE_URL }),
          },
        });
      }
    }
    if (shouldRun && (options.cells.length > 0 || options.variants.length > 0)) {
      throw new ComparisonError('--cell/--variant filters are only valid with --collect');
    }
    const result = evaluate({ matrix, resultsDir: options.resultsDir });
    process.stdout.write(`${formatReport(result)}\n`);
    return result.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof ComparisonError) {
      process.stderr.write(`activity compare: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
