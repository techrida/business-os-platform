import type { LineClassificationIssue, SupplyType } from '@bos/contracts';
import { hsCodes } from '@bos/db';
import { UnprocessableEntityException } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { readSetting } from '../../platform/settings/settings.service';
import {
  gateIssues,
  resolveLines,
  type ClassifiableInput,
  type GateOrigin,
  type StoredLine,
} from './classification';

function invalid(issues: LineClassificationIssue[]): never {
  throw new UnprocessableEntityException({
    code: 'line_classification',
    message: 'Check the classification of the listed lines',
    issues,
  });
}

export function inheritedType(stored: SupplyType | null, input?: SupplyType) {
  if (input !== undefined && input !== stored) {
    throw new UnprocessableEntityException({
      code: 'supply_type_mismatch',
      message: 'The supply type differs from the original document',
    });
  }
  return stored;
}

export class SalesClassificationService {
  static async classifyAuthored(
    tx: DbTransaction,
    scope: TxScope,
    header: SupplyType | null,
    lines: readonly ClassifiableInput[],
  ) {
    const codes = lines.flatMap((line) => (line.hsCode ? [line.hsCode] : []));
    const [activeHs, policy] = await Promise.all([
      tx
        .select({ code: hsCodes.code, description: hsCodes.description })
        .from(hsCodes)
        .where(and(eq(hsCodes.tenantId, scope.tenantId), inArray(hsCodes.code, codes))),
      readSetting(tx, scope, 'tax.hs_code'),
    ]);
    const result = resolveLines(header, lines, {
      activeHs: new Map(activeHs.map((row) => [row.code, row.description])),
      policy: policy.value,
    });
    if (!result.ok) invalid(result.issues);
    const candidates = lines.map(({ description, uom, hsCode }) => ({
      title: description,
      unit: uom,
      hs_code: hsCode ?? null,
    }));
    await tx.execute(sql`
      INSERT INTO app.sales_line_suggestions (tenant_id,title,unit,hs_code)
      SELECT ${scope.tenantId}, l.title,l.unit,l.hs_code
      FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb) AS l(title text, unit text, hs_code text)
      WHERE NOT EXISTS (SELECT FROM app.sales_line_titles t WHERE t.tenant_id=${scope.tenantId} AND lower(t.title)=lower(l.title))
         OR NOT EXISTS (SELECT FROM app.sales_units u WHERE u.tenant_id=${scope.tenantId} AND lower(u.code)=lower(l.unit))
         OR (l.hs_code IS NOT NULL AND NOT EXISTS (SELECT FROM app.hs_codes h WHERE h.tenant_id=${scope.tenantId} AND h.code=l.hs_code))
      ORDER BY lower(l.title), l.hs_code, lower(l.unit)
      ON CONFLICT DO NOTHING
    `);
    return result.lines;
  }

  static async assertGate(
    tx: DbTransaction,
    scope: TxScope,
    origin: GateOrigin,
    lines: readonly StoredLine[],
  ) {
    if (
      origin === 'derived' ||
      !lines.some((line) => line.supplyKind === 'goods' && line.hsCode === null)
    )
      return;
    const policy = await readSetting(tx, scope, 'tax.hs_code');
    const issues = gateIssues(origin, lines, policy.value);
    if (issues.length) invalid(issues);
  }
}
