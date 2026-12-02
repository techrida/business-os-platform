import { readFileSync } from 'node:fs';

interface Shape {
  columns: string[];
  names: { check: string[]; index: string[] };
}

/** Read the unquoted ALTERs and indexes of 0230/0231 for tables in this migration group. */
export function addClassificationShape(tables: Map<string, Shape>) {
  for (const file of ['0230_sales_line_classification', '0231_sales_supply_type']) {
    const sql = readFileSync(new URL(`../../migrations/${file}.sql`, import.meta.url), 'utf8');
    for (const [, table, additions] of sql.matchAll(/ALTER TABLE app\.(\w+)\s+([^;]+);/g)) {
      const shape = tables.get(table!);
      if (!shape) continue;
      for (const [, column, inlineCheck] of additions!.matchAll(
        /ADD COLUMN (\w+) text( CHECK)?/g,
      )) {
        shape.columns.push(column!);
        if (inlineCheck) shape.names.check.push(`${table}_${column}_check`);
      }
      for (const [, name] of additions!.matchAll(/ADD CONSTRAINT (\w+) CHECK/g))
        shape.names.check.push(name!);
    }
    for (const [, name, table, columns] of sql.matchAll(
      /CREATE INDEX (\w+) ON app\.(\w+) \(([^)]+)\)/g,
    )) {
      tables.get(table!)?.names.index.push(`${name} (${columns!.replaceAll(' ', '')})`);
    }
  }
}
