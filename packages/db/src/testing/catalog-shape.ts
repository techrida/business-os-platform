import type { PgTable } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

import { drizzleShape } from './schema-shape.js';

export interface CatalogShape {
  columns: string[];
  constraints: string[];
  indexes: string[];
}

export const sortedCatalogShape = (shape: CatalogShape): CatalogShape => ({
  columns: [...shape.columns].sort(),
  constraints: [...shape.constraints].sort(),
  indexes: [...shape.indexes].sort(),
});

/** Drizzle table shape (columns, named FK/unique/check constraints, and standalone indexes) via schema-shape.ts. */
export function drizzleCatalogShape(table: PgTable): CatalogShape {
  const shape = drizzleShape(table, { detailed: false });
  return {
    columns: shape.columns,
    constraints: [...shape.names.foreignKey, ...shape.names.unique, ...shape.names.check],
    indexes: shape.names.index,
  };
}

/** Live Postgres catalog shape: columns, FK/unique/check constraints, and indexes not backing a constraint. */
export async function catalogShape(pool: Pool, qualified: string): Promise<CatalogShape> {
  const fullName = qualified.includes('.') ? qualified : `app.${qualified}`;
  const [schema, table] = fullName.split('.');
  const columns = await pool.query<{ name: string }>(
    `SELECT column_name AS name FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2`,
    [schema, table],
  );
  const constraints = await pool.query<{ name: string }>(
    `SELECT conname AS name FROM pg_catalog.pg_constraint
      WHERE conrelid = $1::regclass AND contype IN ('f', 'u', 'c')`,
    [fullName],
  );
  const indexes = await pool.query<{ name: string }>(
    `SELECT i.relname AS name
       FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE x.indrelid = $1::regclass
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.conindid = x.indexrelid)`,
    [fullName],
  );
  return {
    columns: columns.rows.map((r) => r.name),
    constraints: constraints.rows.map((r) => r.name),
    indexes: indexes.rows.map((r) => r.name),
  };
}
