import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';

export type ConstraintKind = 'foreignKey' | 'unique' | 'check' | 'index';

export interface TableShape {
  columns: string[];
  columnTypes: string[];
  names: Record<ConstraintKind, string[]>;
}

export interface SchemaShapeOptions {
  /** Include column SQL types and constraint/index column lists (default: true). */
  detailed?: boolean;
  /** Foreign keys added in SQL that Drizzle omits on purpose (e.g. cycles). */
  sqlOnlyForeignKeys?: readonly string[];
}

export const emptyTableShape = (): TableShape => ({
  columns: [],
  columnTypes: [],
  names: { foreignKey: [], unique: [], check: [], index: [] },
});

/** `"a", "b"` -> `a,b`. */
const cols = (list: string) => list.replaceAll('"', '').replaceAll(' ', '');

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
  const sqlOnlyForeignKeys = options.sqlOnlyForeignKeys ?? [];
  const tables = new Map<string, TableShape>();
  const shapeOf = (table: string) => {
    const shape = tables.get(table) ?? emptyTableShape();
    tables.set(table, shape);
    return shape;
  };
  for (const block of text.matchAll(/CREATE TABLE "app"\."(\w+)" \(\n([\s\S]*?)\n\);/g)) {
    const shape = shapeOf(block[1] ?? '');
    for (const line of (block[2] ?? '').split('\n')) {
      const constraint = /^\s*CONSTRAINT "(\w+)" (.*?),?$/.exec(line);
      if (constraint) {
        const kind = kindOf(constraint[2] ?? '');
        shape.names[kind].push(sqlEntry(kind, constraint[1] ?? '', constraint[2] ?? '', detailed));
        continue;
      }
      if (detailed) {
        const column =
          /^\s*"(\w+)" (.+?)(?: GENERATED ALWAYS AS \(.*\) STORED)?(?: PRIMARY KEY)?(?: DEFAULT .+?)?( NOT NULL)?,?$/.exec(
            line,
          );
        if (column) {
          shape.columns.push(column[1] ?? '');
          shape.columnTypes.push(
            `${column[1] ?? ''} ${column[2] ?? ''}${column[3] !== undefined || line.includes('PRIMARY KEY') ? ' not null' : ''}`,
          );
        }
      } else {
        const column = /^\s*"(\w+)" /.exec(line);
        if (column) shape.columns.push(column[1] ?? '');
      }
    }
  }
  for (const m of text.matchAll(
    /ALTER TABLE "app"\."(\w+)" (?:ADD CONSTRAINT "(\w+)" (.*)|DROP CONSTRAINT "(\w+)"|ADD COLUMN "(\w+)" (.*));/g,
  )) {
    const shape = shapeOf(m[1] ?? '');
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
      if (detailed) {
        const column = /^(.+?)(?: DEFAULT .+?)?( NOT NULL)?$/.exec(m[6] ?? '');
        if (!column) throw new Error(`unparsed column ${m[5]} in ${m[6] ?? ''}`);
        shape.columnTypes.push(
          `${m[5]} ${column[1] ?? ''}${column[2] !== undefined ? ' not null' : ''}`,
        );
      }
      continue;
    }
    if (sqlOnlyForeignKeys.includes(m[2] ?? '')) continue;
    const kind = kindOf(m[3] ?? '');
    shape.names[kind].push(sqlEntry(kind, m[2] ?? '', m[3] ?? '', detailed));
  }
  if (detailed) {
    for (const m of text.matchAll(
      /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)" USING btree \(([^)]*)\)/g,
    )) {
      shapeOf(m[2] ?? '').names.index.push(`${m[1] ?? ''} (${cols(m[3] ?? '')})`);
    }
  } else {
    for (const m of text.matchAll(/CREATE (?:UNIQUE )?INDEX "(\w+)" ON "app"\."(\w+)"/g)) {
      shapeOf(m[2] ?? '').names.index.push(m[1] ?? '');
    }
  }
  return tables;
}

export function drizzleShape(table: PgTable, options: SchemaShapeOptions = {}): TableShape {
  const detailed = options.detailed ?? true;
  const config = getTableConfig(table);
  if (!detailed) {
    return {
      columns: config.columns.map((column) => column.name),
      columnTypes: [],
      names: {
        foreignKey: config.foreignKeys.map((foreignKey) => foreignKey.getName()),
        unique: config.uniqueConstraints.map((unique) => unique.getName() ?? '(unnamed)'),
        check: config.checks.map((check) => check.name),
        index: config.indexes.map((index) => index.config.name ?? '(unnamed)'),
      },
    };
  }
  return {
    columns: config.columns.map((c) => c.name),
    columnTypes: config.columns.map(
      (c) => `${c.name} ${c.getSQLType()}${c.notNull ? ' not null' : ''}`,
    ),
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
      index: config.indexes.map(
        (i) =>
          `${i.config.name ?? '(unnamed)'} (${i.config.columns
            .map((c) => ('name' in c ? c.name : '(sql)'))
            .join(',')})`,
      ),
    },
  };
}

export const sortedTableShape = (shape: TableShape): TableShape => ({
  columns: [...shape.columns].sort(),
  columnTypes: [...shape.columnTypes]
    .map((type) => type.toLowerCase().replace(/\s+/g, ' ').replace(/,\s*/g, ', '))
    .sort(),
  names: {
    foreignKey: [...shape.names.foreignKey].sort(),
    unique: [...shape.names.unique].sort(),
    check: [...shape.names.check].sort(),
    index: [...shape.names.index].sort(),
  },
});
