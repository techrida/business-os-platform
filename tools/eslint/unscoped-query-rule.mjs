// security#7: API code reads and writes tenant data only inside withTx, and every query names its tenant.
// `bos/no-bare-pool-statement` fails a statement sent on the injected pool `this.db`, which runs outside any
// transaction, so the tenant and the actor are not set. `bos/no-unscoped-query` fails a query on a table from
// @bos/db whose where() has no tenant filter (scoped(), scopeWhereFor() or a tenantId condition), even with
// row-level security on. tools/eslint/unscoped-baseline.json lists, per file, the violations that existed when
// the rules were added. A file may have exactly that many: more fails, and fewer fails too, with the number to
// lower the entry to. The counts may only go down.
// Shared by eslint.config.mjs and the rule tests (tools/unscoped-query-rule.test.mjs,
// apps/api/src/lint/unscoped-query.test.ts).
import path from 'node:path';

/** Methods that send a statement when called (or, for `query`, read) on the bare pool `this.db`. */
export const BARE_POOL_METHODS = [
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  'execute',
  'transaction',
  '$count',
  'with',
  'query',
  'refreshMaterializedView',
];

/** Query builder calls whose first argument names the table a query reads or changes. */
export const QUERY_ANCHORS = ['from', 'update', 'delete', '$count'];

/** Functions whose result is a condition that already contains the tenant filter. */
export const TENANT_CALLS = ['scoped', 'scopeWhereFor', 'purchaseRequestScopeWhere'];

const BASELINE_SCHEMA = [
  {
    type: 'object',
    properties: {
      allowed: { type: 'object', additionalProperties: { type: 'integer', minimum: 1 } },
    },
    additionalProperties: false,
  },
];

const BASELINE_TOO_HIGH =
  'tools/eslint/unscoped-baseline.json allows {{allowed}} in section {{section}} for this file, but {{found}} were found. Lower it to {{found}} (remove the entry when that is 0). Never raise it.';

function isThisDb(node) {
  return (
    node.type === 'MemberExpression' &&
    node.computed === false &&
    node.object.type === 'ThisExpression' &&
    node.property.type === 'Identifier' &&
    node.property.name === 'db'
  );
}

/** The baseline key of the linted file: its path from the lint root, with forward slashes. */
function fileKey(context) {
  return path.relative(context.cwd, context.filename).split(path.sep).join('/');
}

/**
 * Compares the nodes counted in this file with the file's baseline entry. Over the count, every counted
 * node is reported, because the rule cannot tell which one is new. Under it, one report asks to lower it.
 */
function ratchet(context, section, nodes, messageId) {
  const allowed = context.options[0]?.allowed?.[fileKey(context)] ?? 0;
  const found = nodes.length;
  if (found > allowed) {
    for (const node of nodes) {
      context.report({
        node,
        messageId,
        data: { allowed: String(allowed), found: String(found) },
      });
    }
  } else if (found < allowed) {
    context.report({
      loc: { line: 1, column: 0 },
      messageId: 'baselineTooHigh',
      data: { allowed: String(allowed), found: String(found), section },
    });
  }
}

/** ESLint rule `bos/no-bare-pool-statement`. */
export const noBarePoolStatement = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'No statement on the bare pool this.db: run it on tx inside withTx (security#7).',
    },
    schema: BASELINE_SCHEMA,
    messages: {
      barePool:
        'Statement on the bare pool this.db. Run it on tx inside withTx, not on this.db. This file is allowed {{allowed}} and has {{found}} (tools/eslint/unscoped-baseline.json, section barePool).',
      baselineTooHigh: BASELINE_TOO_HIGH,
    },
  },
  create(context) {
    const counted = [];
    return {
      MemberExpression(node) {
        if (
          isThisDb(node.object) &&
          node.computed === false &&
          node.property.type === 'Identifier' &&
          BARE_POOL_METHODS.includes(node.property.name)
        ) {
          counted.push(node);
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'inTransaction' &&
          node.arguments[0] &&
          isThisDb(node.arguments[0])
        ) {
          counted.push(node);
        }
      },
      'Program:exit'() {
        ratchet(context, 'barePool', counted, 'barePool');
      },
    };
  },
};

/** ESLint rule `bos/no-unscoped-query`. */
export const noUnscopedQuery = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Every query names the tenant in its where(): scoped(), scopeWhereFor() or a tenantId condition (security#7).',
    },
    schema: BASELINE_SCHEMA,
    messages: {
      noTenant:
        'Query with no tenant filter. Put scoped(scope).where(table, ...), scopeWhereFor(...) or an eq(table.tenantId, ...) condition in its .where(). This file is allowed {{allowed}} and has {{found}} (tools/eslint/unscoped-baseline.json, section noTenant).',
      baselineTooHigh: BASELINE_TOO_HIGH,
    },
  },
  create() {
    return {};
  },
};

/** ESLint plugin, registered as `bos` in eslint.config.mjs. */
export const unscopedQueryPlugin = {
  meta: { name: 'bos' },
  rules: {
    'no-bare-pool-statement': noBarePoolStatement,
    'no-unscoped-query': noUnscopedQuery,
  },
};
