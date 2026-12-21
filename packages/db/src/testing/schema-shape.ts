import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';

export type ConstraintKind = 'foreignKey' | 'unique' | 'check' | 'index';

export interface TableShape {
  columns: string[];
  columnTypes: string[];
  defaults?: string[];
  names: Record<ConstraintKind, string[]>;
}

export interface SchemaShapeOptions {
  /** Include constraint/index column lists (default: true). */
  detailed?: boolean;
  /** Include column SQL types when detailed is true (default: detailed). */
  includeColumnTypes?: boolean;
  /** Include column DEFAULT presence (default: false). */
  includeDefaults?: boolean;
  /** Include indexes in comparison (default: true). */
  includeIndexes?: boolean;
  /** Which tables ALTER TABLE / CREATE INDEX apply to: 'all' (default), 'existing' (CREATE TABLE only), or 'none'. */
  alterMode?: 'all' | 'existing' | 'none';
  /** Foreign keys or other SQL-only constraints omitted from Drizzle on purpose (e.g. cycles, EXCLUDE). */
  sqlOnlyForeignKeys?: readonly string[];
  /** Alias for sqlOnlyForeignKeys covering any SQL-only constraint (e.g. EXCLUDE). */
  sqlOnlyConstraints?: readonly string[];
}

export const emptyTableShape = (includeDefaults = false): TableShape => ({
  columns: [],
  columnTypes: [],
  ...(includeDefaults ? { defaults: [] } : {}),
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

/** An index column list as one comparable string; an expression such as lower("code") becomes (sql). */
const indexColumns = (list: string) =>
  list
    .split(/,(?![^()]*\))/)
    .map((c) => (c.includes('(') ? '(sql)' : c.replaceAll('"', '').trim()))
    .join(',');

export function kindOf(definition: string): ConstraintKind {
  if (definition.startsWith('FOREIGN KEY')) return 'foreignKey';
  if (definition.startsWith('UNIQUE')) return 'unique';
  if (definition.startsWith('CHECK')) return 'check';
  throw new Error(`unknown constraint: ${definition}`);
}

function sqlEntry(
  kind: ConstraintKind,
  name: string,
  definition: string,
  detailed: boolean,
): string {
  if (!detailed) return name;
  if (kind === 'foreignKey') {
    const m = /^FOREIGN KEY \(([^)]*)\) REFERENCES "app"\."(\w+)"\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed foreign key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')}) -> ${m[2] ?? ''}(${cols(m[3] ?? '')})`;
  }
  if (kind === 'unique') {
    const m = /^UNIQUE\(([^)]*)\)/.exec(definition);
    if (!m) throw new Error(`unparsed unique key ${name}: ${definition}`);
    return `${name} (${cols(m[1] ?? '')})`;
  }
  return name;
}

export function parseSql(text: string, options: SchemaShapeOptions = {}): Map<string, TableShape> {
  const detailed = options.detailed ?? true;
  const includeColumnTypes = options.includeColumnTypes ?? detailed;
  const includeDefaults = options.includeDefaults ?? false;
  const includeIndexes = options.includeIndexes ?? true;
  const alterMode = options.alterMode ?? 'all';
  const sqlOnly = new Set([
    ...(options.sqlOnlyForeignKeys ?? []),
    ...(options.sqlOnlyConstraints ?? []),
  ]);
  const tables = new Map<string, TableShape>();
  const shapeOf = (table: string) => {
    const shape = tables.get(table) ?? emptyTableShape(includeDefaults);
    tables.set(table, shape);
    return shape;
  };
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape = shapeOf(block[1] ?? '');
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" (.*?),?$/.exec(line);
      if (constraint) {
        if (sqlOnly.has(constraint[1] ?? '')) continue;
        const kind = kindOf(constraint[2] ?? '');
        shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? '', detailed));
        continue;
      }
      if (includeColumnTypes) {
        const column =
          /^\s*"(\w+)" (.+?)(?: GENERATED ALWAYS AS \(.*\) STORED)?(?: PRIMARY KEY)?(?: DEFAULT .+?)?( NOT NULL)?,?$/.exec(
            line,
          );
        if (column) {
          shape.columns.push(column[1] ?? '');
          shape.columnTypes.push(
            `${column[1] ?? ''} ${column[2] ?? ''}${column[3] !== undefined || line.includes('PRIMARY KEY') ? ' not null' : ''}`,
          );
          if (includeDefaults && /\bDEFAULT\b/.test(line)) shape.defaults?.push(column[1] ?? '');
        }
      } else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) {
          shape.columns.push(column[1] ?? '');
          if (includeDefaults && /\bDEFAULT\b/.test(line)) shape.defaults?.push(column[1] ?? '');
        }
      }
    }
  }
  if (alterMode !== 'none') {
    for (const m of text.matchAll(
      /ALTER TABLE "app"\."(\w+)"\s+(?:ADD CONSTRAINT "(\w+)" (.*)|DROP CONSTRAINT "(\w+)"|ADD COLUMN "(\w+)" (.*));/g,
    )) {
      const tableName = m[1] ?? '';
      if (alterMode === 'existing' && !tables.has(tableName)) continue;
      const shape = shapeOf(tableName);
      if (m[4] !== undefined) {
        for (const kind of Object.keys(shape.names) as ConstraintKind[]) {
          shape.names[kind] = shape.names[kind].filter(
            (entry) => entry !== m[4] && !entry.startsWith(`${m[4]} `),
          );
        }
        continue;
      }
      if (m[5] !== undefined) {
        shape.columns.push(m[5]);
        if (includeDefaults && /\bDEFAULT\b/.test(m[6] ?? '')) shape.defaults?.push(m[5]);
        if (includeColumnTypes) {
          const column = /^(.+?)(?: DEFAULT .+?)?( NOT NULL)?$/.exec(m[6] ?? '');
          if (!column) throw new Error(`unparsed column ${m[5]} in ${m[6] ?? ''}`);
          shape.columnTypes.push(
            `${m[5]} ${column[1] ?? ''}${column[2] !== undefined ? ' not null' : ''}`,
          );
        }
        continue;
      }
      if (sqlOnly.has(m[2] ?? '')) continue;
      const kind = kindOf(m[3] ?? '');
      shape.names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? '', detailed));
    }
  }
  if (includeIndexes) {
    if (detailed) {
      for (const m of text.matchAll(
        /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \((.*?)\)(?: WHERE [^;]*)?;$/gm,
      )) {
        const tableName = m[2] ?? '';
        if (alterMode === 'existing' && !tables.has(tableName)) continue;
        shapeOf(tableName).names.index.push(`${m[1] ?? ''} (${indexColumns(m[3] ?? '')})`);
      }
    } else {
      for (const m of text.matchAll(/CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)"/g)) {
        const tableName = m[2] ?? '';
        if (alterMode === 'existing' && !tables.has(tableName)) continue;
        shapeOf(tableName).names.index.push(m[1] ?? '');
      }
    }
  }
  return tables;
}

export function drizzleShape(table: PgTable, options: SchemaShapeOptions = {}): TableShape {
  const detailed = options.detailed ?? true;
  const includeColumnTypes = options.includeColumnTypes ?? detailed;
  const includeDefaults = options.includeDefaults ?? false;
  const includeIndexes = options.includeIndexes ?? true;
  const config = getTableConfig(table);
  const defaults = includeDefaults
    ? { defaults: config.columns.filter((c) => c.hasDefault).map((c) => c.name) }
    : {};
  if (!detailed) {
    return {
      columns: config.columns.map((column) => column.name),
      columnTypes: [],
      ...defaults,
      names: {
        foreignKey: config.foreignKeys.map((foreignKey) => foreignKey.getName()),
        unique: config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
        check: config.checks.map((check) => check.name),
        index: includeIndexes
          ? config.indexes.map((index) => index.config.name ?? '(unnamed)')
          : [],
      },
    };
  }
  return {
    columns: config.columns.map((c) => c.name),
    columnTypes: includeColumnTypes
      ? config.columns.map((c) => `${c.name} ${c.getSQLType()}${c.notNull ? ' not null' : ''}`)
      : [],
    ...defaults,
    names: {
      foreignKey: config.foreignKeys.map((fk) => {
        const ref = fk.reference();
        const parent = getTableConfig(ref.foreignTable).name;
        const own = ref.columns.map((c) => c.name).join(',');
        const theirs = ref.foreignColumns.map((c) => c.name).join(',');
        return `${fk.getName()} (${own}) -> ${parent}(${theirs})`;
      }),
      unique: config.uniqueConstraints.map(
        (u) => `${u.getName() ?? '(unnamed)'} (${u.columns.map((c) => c.name).join(',')})`,
      ),
      check: config.checks.map((c) => c.name),
      index: includeIndexes
        ? config.indexes.map(
            (i) =>
              `${i.config.name ?? '(unnamed)'} (${i.config.columns
                .map((c) => ('name' in c ? c.name : '(sql)'))
                .join(',')})`,
          )
        : [],
    },
  };
}

export const sortedTableShape = (shape: TableShape): TableShape => ({
  columns: [...shape.columns].sort(),
  columnTypes: [...shape.columnTypes]
    .map((type) => type.toLowerCase().replace(/\s+/g, ' ').replace(/,\s*/g, ', '))
    .sort(),
  ...(shape.defaults !== undefined ? { defaults: [...shape.defaults].sort() } : {}),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});
