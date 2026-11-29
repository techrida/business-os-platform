import { dirname, resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

// Walk resolved calls from each controller so a new lock in a service helper is covered too. A call through an
// interface member (a document owner policy, an injected port) is followed into every in-repo class or object literal
// that implements it. Calls the checker cannot resolve to a declaration (a function value passed around untyped) are
// still not followed, so this catches the common shapes, not every path.
it('GET handlers only open unlocked transactions outside the first-use lost-reason bootstrap', () => {
  const configPath = resolve(import.meta.dirname, '../../../tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(configPath));
  const sourceRoot = ts.sys.resolvePath(resolve(dirname(configPath), 'src')) + '/';
  // Every source file, not only what controllers import: owner policies are registered from module files.
  const files = parsed.fileNames.filter(
    (file) => file.startsWith(sourceRoot) && !/\.test\.ts$/.test(file),
  );
  const program = ts.createProgram(files, parsed.options);
  const checker = program.getTypeChecker();
  const visited = new Set<ts.Node>();
  const violations: string[] = [];
  let routes = 0;

  function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
  }

  const inRepo = (node: ts.Node) => node.getSourceFile().fileName.startsWith(sourceRoot);
  const repoFiles = program.getSourceFiles().filter((s) => inRepo(s) && !s.isDeclarationFile);

  // interface symbol -> member name -> the functions that implement it.
  let implementations: Map<ts.Symbol, Map<string, ts.Node[]>> | undefined;
  function implementationIndex(): Map<ts.Symbol, Map<string, ts.Node[]>> {
    if (implementations) return implementations;
    const index = new Map<ts.Symbol, Map<string, ts.Node[]>>();
    const add = (iface: ts.Symbol | undefined, name: string, impl: ts.Node) => {
      if (!iface) return;
      const members = index.get(iface) ?? new Map<string, ts.Node[]>();
      members.set(name, [...(members.get(name) ?? []), impl]);
      index.set(iface, members);
    };
    const membersOf = (
      members: ts.NodeArray<ts.ClassElement> | ts.NodeArray<ts.ObjectLiteralElementLike>,
      iface: ts.Symbol | undefined,
    ) => {
      for (const m of members) {
        const name =
          m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name))
            ? m.name.text
            : undefined;
        if (name === undefined) continue;
        if (ts.isMethodDeclaration(m)) add(iface, name, m);
        else if ((ts.isPropertyDeclaration(m) || ts.isPropertyAssignment(m)) && m.initializer) {
          add(iface, name, m.initializer);
        } else if (ts.isShorthandPropertyAssignment(m)) add(iface, name, m.name);
      }
    };
    for (const file of repoFiles) {
      walk(file, (node) => {
        if (ts.isClassLike(node)) {
          for (const clause of node.heritageClauses ?? []) {
            if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue;
            for (const type of clause.types) {
              const symbol = checker.getTypeAtLocation(type).getSymbol();
              membersOf(node.members, symbol);
            }
          }
        } else if (ts.isObjectLiteralExpression(node)) {
          membersOf(node.properties, checker.getContextualType(node)?.getSymbol());
        }
      });
    }
    implementations = index;
    return index;
  }

  /** The function an implementing node stands for: itself, or the function a name or `x.bind(y)` refers to. */
  function functionOf(node: ts.Node): ts.Node | undefined {
    if (ts.isFunctionLike(node)) return node;
    if (ts.isCallExpression(node)) return functionOf(node.expression);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'bind')
      return functionOf(node.expression);
    const symbol = checker.getSymbolAtLocation(node);
    const declared =
      symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
    const decl = declared?.valueDeclaration ?? declared?.declarations?.[0];
    if (!decl) return undefined;
    if (ts.isVariableDeclaration(decl) && decl.initializer) return functionOf(decl.initializer);
    return ts.isFunctionLike(decl) ? decl : undefined;
  }

  /** Every in-repo implementation of a bodyless interface member (`policy.resource`, `canAttach?: (...) => ...`). */
  function implementationsOf(fn: ts.Node): ts.Node[] {
    const member = ts.isMethodSignature(fn)
      ? fn
      : ts.isPropertySignature(fn.parent)
        ? fn.parent
        : undefined;
    if (!member || !ts.isInterfaceDeclaration(member.parent) || !member.name) return [];
    const iface = checker.getSymbolAtLocation(member.parent.name);
    const name = ts.isIdentifier(member.name) ? member.name.text : member.name.getText();
    return iface ? (implementationIndex().get(iface)?.get(name) ?? []) : [];
  }

  function follow(fn: ts.Node): void {
    if (visited.has(fn) || !inRepo(fn)) return;
    visited.add(fn);
    if (!('body' in fn) || !fn.body) {
      for (const impl of implementationsOf(fn)) {
        const target = functionOf(impl);
        if (target) follow(target);
      }
      return;
    }
    const name = ts.isFunctionLike(fn) ? fn.name?.getText() : undefined;
    walk(fn.body as ts.Node, (node) => {
      if (!ts.isCallExpression(node)) return;
      const target = checker.getResolvedSignature(node)?.declaration;
      if (!target || !ts.isFunctionLike(target)) return;
      if (
        target.name?.getText() !== 'withTx' ||
        !target.getSourceFile().fileName.endsWith('/db/tx.ts')
      ) {
        follow(target);
        return;
      }
      // A tenant created since migration 0072 needs a single audited write before its first list.
      if (
        name === 'bootstrapDefaults' &&
        fn.getSourceFile().fileName.endsWith('/leads/lost-reasons.service.ts')
      ) {
        return;
      }
      const options = node.arguments[4];
      const readOnly =
        options?.getText() === 'READ_ONLY' ||
        (options &&
          ts.isObjectLiteralExpression(options) &&
          options.properties.some(
            (p) => ts.isSpreadAssignment(p) && p.expression.getText() === 'READ_ONLY',
          ) &&
          options.properties.every((p) =>
            ts.isSpreadAssignment(p)
              ? p.expression.getText() === 'READ_ONLY'
              : ts.isPropertyAssignment(p) && p.name.getText() === 'statementTimeoutMs',
          ));
      if (!readOnly) {
        const source = node.getSourceFile();
        violations.push(
          source.fileName + ':' + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1),
        );
      }
    });
  }

  for (const file of repoFiles.filter((s) => s.fileName.endsWith('.controller.ts'))) {
    walk(file, (node) => {
      if (
        ts.isMethodDeclaration(node) &&
        ts.getDecorators(node)?.some((d) => d.expression.getText().startsWith('Get('))
      ) {
        routes++;
        follow(node);
      }
    });
  }
  expect(routes).toBeGreaterThan(0);
  // The walk reaches the document owner policies (DocumentsService.assertOwner -> policy.resource).
  expect(
    [...visited].some((n) =>
      n.getSourceFile().fileName.endsWith('/quotations/quotation-owner.policy.ts'),
    ),
  ).toBe(true);
  expect(violations).toEqual([]);
}, 120_000);
