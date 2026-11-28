import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

import ts from "typescript";

export type DependencyKind = "runtime" | "type";

export type ModuleReference = Readonly<{
  specifier: string;
  kind: DependencyKind;
  form:
    | "dynamic_import"
    | "import"
    | "import_equals"
    | "import_type"
    | "require"
    | "require_resolve"
    | "re_export";
}>;

export type SourceDependency = ModuleReference &
  Readonly<{
    source: string;
    target: string;
    resolution: "module" | "symbol_origin";
  }>;

export type ArchitectureBoundarySnapshot = Readonly<{
  directDomainEdges: readonly string[];
  directGlobalSchemaConsumers: readonly string[];
  classifiedNonCodeDependencies: readonly string[];
  domainTableEdges: readonly string[];
  schemaTypeAliasEdges: readonly string[];
  schemaModulePairs: readonly string[];
  runtimeBidirectionalDomainPairs: readonly string[];
  combinedBidirectionalDomainPairs: readonly string[];
  runtimeDomainComponents: readonly string[];
  combinedDomainComponents: readonly string[];
  runtimeFileComponents: readonly string[];
  combinedFileComponents: readonly string[];
}>;

export type ArchitectureBoundaryAnalysis = Readonly<{
  dependencies: readonly SourceDependency[];
  snapshot: ArchitectureBoundarySnapshot;
  violations: readonly string[];
}>;

type ProgramContext = Readonly<{
  checker: ts.TypeChecker;
  compilerOptions: ts.CompilerOptions;
  program: ts.Program;
  repoRoot: string;
  sourceRoot: string;
}>;

function posixPath(path: string) {
  return path.split(sep).join("/");
}

function relativePath(repoRoot: string, path: string) {
  return posixPath(relative(repoRoot, path));
}

function isInside(parent: string, child: string) {
  const childRelative = relative(parent, child);
  return (
    childRelative === "" ||
    (!childRelative.startsWith(`..${sep}`) &&
      childRelative !== ".." &&
      !isAbsolute(childRelative))
  );
}

function uniqueSorted(values: Iterable<string>) {
  return [...new Set(values)].sort();
}

function dependencyKey(dependency: SourceDependency) {
  return [
    dependency.source,
    dependency.target,
    dependency.kind,
    dependency.form,
    dependency.specifier,
    dependency.resolution,
  ].join("|");
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  if (
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isParenthesizedExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    return unwrapExpression(expression.expression);
  }
  return expression;
}

export function extractModuleReferences(source: string, path = "source.ts") {
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const references: ModuleReference[] = [];
  const violations: string[] = [];

  function add(
    specifier: string,
    kind: DependencyKind,
    form: ModuleReference["form"],
  ) {
    references.push({ specifier, kind, form });
  }

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node)) {
      if (!ts.isStringLiteralLike(node.moduleSpecifier)) {
        violations.push(`non_literal_static_import:${path}:${node.pos}`);
        return;
      }
      const specifier = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (!clause) {
        add(specifier, "runtime", "import");
      } else if (clause.isTypeOnly) {
        add(specifier, "type", "import");
      } else {
        if (clause.name || !clause.namedBindings) {
          add(specifier, "runtime", "import");
        }
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            add(specifier, "runtime", "import");
          } else {
            for (const element of clause.namedBindings.elements) {
              add(specifier, element.isTypeOnly ? "type" : "runtime", "import");
            }
          }
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression
    ) {
      if (ts.isStringLiteralLike(node.moduleReference.expression)) {
        add(
          node.moduleReference.expression.text,
          node.isTypeOnly ? "type" : "runtime",
          "import_equals",
        );
      } else {
        violations.push(`non_literal_import_equals:${path}:${node.pos}`);
      }
    } else if (ts.isImportTypeNode(node)) {
      if (
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      ) {
        add(node.argument.literal.text, "type", "import_type");
      } else {
        violations.push(`non_literal_import_type:${path}:${node.pos}`);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      if (node.isTypeOnly) {
        add(specifier, "type", "re_export");
      } else if (
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0
      ) {
        for (const element of node.exportClause.elements) {
          add(specifier, element.isTypeOnly ? "type" : "runtime", "re_export");
        }
      } else {
        add(specifier, "runtime", "re_export");
      }
    } else if (ts.isCallExpression(node)) {
      const argument = node.arguments[0];
      const literal = argument && ts.isStringLiteralLike(argument);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (literal) {
          add(argument.text, "runtime", "dynamic_import");
        } else {
          violations.push(`non_literal_dynamic_import:${path}:${node.pos}`);
        }
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require"
      ) {
        if (literal) {
          add(argument.text, "runtime", "require");
        } else {
          violations.push(`non_literal_require:${path}:${node.pos}`);
        }
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "require" &&
        node.expression.name.text === "resolve"
      ) {
        if (literal) {
          add(argument.text, "runtime", "require_resolve");
        } else {
          violations.push(`non_literal_require_resolve:${path}:${node.pos}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  const distinctReferences = new Map(
    references.map((reference) => [
      [reference.specifier, reference.kind, reference.form].join("|"),
      reference,
    ]),
  );
  return {
    references: [...distinctReferences.values()].sort((left, right) =>
      [left.specifier, left.kind, left.form]
        .join("|")
        .localeCompare([right.specifier, right.kind, right.form].join("|")),
    ),
    violations: uniqueSorted(violations),
  };
}

function loadProgram(repoRoot: string): ProgramContext {
  const configPath = resolve(repoRoot, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) {
    throw new Error(
      ts.flattenDiagnosticMessageText(config.error.messageText, "\n"),
    );
  }
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    repoRoot,
    undefined,
    configPath,
  );
  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((error) =>
          ts.flattenDiagnosticMessageText(error.messageText, "\n"),
        )
        .join("\n"),
    );
  }

  const sourceRoot = resolve(repoRoot, "src");
  const rootNames = parsed.fileNames.filter(
    (path) => isInside(sourceRoot, path) && /\.(?:ts|tsx)$/.test(path),
  );
  const program = ts.createProgram({
    rootNames,
    options: parsed.options,
  });
  return {
    checker: program.getTypeChecker(),
    compilerOptions: parsed.options,
    program,
    repoRoot,
    sourceRoot,
  };
}

function resolveInternalModule(
  context: ProgramContext,
  sourceFile: ts.SourceFile,
  specifier: string,
) {
  if (/\.(?:css|scss|sass|less)$/.test(specifier)) return null;
  const resolvedModule = ts.resolveModuleName(
    specifier,
    sourceFile.fileName,
    context.compilerOptions,
    ts.sys,
  ).resolvedModule;
  if (!resolvedModule) return undefined;
  const resolvedPath = resolve(resolvedModule.resolvedFileName);
  return isInside(context.sourceRoot, resolvedPath) ? resolvedPath : null;
}

function isClassifiedNonCodeSpecifier(specifier: string) {
  return /\.(?:css|scss|sass|less)$/.test(specifier);
}

function matchesConfiguredAlias(
  specifier: string,
  paths: ts.MapLike<readonly string[]> | undefined,
) {
  return Object.keys(paths ?? {}).some((pattern) => {
    const wildcard = pattern.indexOf("*");
    return wildcard === -1
      ? specifier === pattern
      : specifier.startsWith(pattern.slice(0, wildcard)) &&
          specifier.endsWith(pattern.slice(wildcard + 1));
  });
}

function ultimateSymbol(checker: ts.TypeChecker, symbol: ts.Symbol) {
  const seen = new Set<ts.Symbol>();
  let current = symbol;
  while (current.flags & ts.SymbolFlags.Alias && !seen.has(current)) {
    seen.add(current);
    current = checker.getAliasedSymbol(current);
  }
  return current;
}

function declarationSourceFiles(symbol: ts.Symbol) {
  return uniqueSorted(
    (symbol.getDeclarations() ?? []).map((declaration) =>
      resolve(declaration.getSourceFile().fileName),
    ),
  );
}

function namedSymbolOrigins(
  context: ProgramContext,
  sourceFile: ts.SourceFile,
) {
  const origins: Array<
    Readonly<{
      target: string;
      kind: DependencyKind;
      form: "import" | "re_export";
      specifier: string;
    }>
  > = [];

  function addSymbol(
    node: ts.Node,
    kind: DependencyKind,
    form: "import" | "re_export",
    specifier: string,
  ) {
    const symbol = context.checker.getSymbolAtLocation(node);
    if (!symbol) return;
    for (const target of declarationSourceFiles(
      ultimateSymbol(context.checker, symbol),
    )) {
      if (isInside(context.sourceRoot, target)) {
        origins.push({ target, kind, form, specifier });
      }
    }
  }

  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.importClause
    ) {
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause.name) {
        addSymbol(
          clause.name,
          clause.isTypeOnly ? "type" : "runtime",
          "import",
          specifier,
        );
      }
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          addSymbol(
            element.name,
            clause.isTypeOnly || element.isTypeOnly ? "type" : "runtime",
            "import",
            specifier,
          );
        }
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      const specifier = statement.moduleSpecifier.text;
      for (const element of statement.exportClause.elements) {
        addSymbol(
          element.name,
          statement.isTypeOnly || element.isTypeOnly ? "type" : "runtime",
          "re_export",
          specifier,
        );
      }
    }
  }
  return origins;
}

function domainFor(path: string) {
  return /^src\/server\/domain\/([^/]+)\//.exec(path)?.[1] ?? null;
}

function componentStrings(
  nodes: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>,
) {
  const adjacency = new Map(nodes.map((node) => [node, new Set<string>()]));
  for (const [source, target] of edges) {
    adjacency.get(source)?.add(target);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];

  function connect(node: string) {
    indices.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const target of adjacency.get(node) ?? []) {
      if (!indices.has(target)) {
        connect(target);
        lowLinks.set(
          node,
          Math.min(lowLinks.get(node)!, lowLinks.get(target)!),
        );
      } else if (onStack.has(target)) {
        lowLinks.set(node, Math.min(lowLinks.get(node)!, indices.get(target)!));
      }
    }

    if (lowLinks.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      const hasSelfEdge = adjacency.get(node)?.has(node) ?? false;
      if (component.length > 1 || hasSelfEdge) {
        components.push(component.sort());
      }
    }
  }

  for (const node of [...nodes].sort()) {
    if (!indices.has(node)) connect(node);
  }
  return components.map((component) => component.join(" <-> ")).sort();
}

export function stronglyConnectedComponents(
  edges: ReadonlyArray<readonly [string, string]>,
) {
  return componentStrings(
    uniqueSorted(edges.flatMap(([source, target]) => [source, target])),
    edges,
  );
}

function bidirectionalPairs(edges: ReadonlyArray<readonly [string, string]>) {
  const keys = new Set(edges.map(([source, target]) => `${source}->${target}`));
  return uniqueSorted(
    edges.flatMap(([source, target]) =>
      source < target && keys.has(`${target}->${source}`)
        ? [`${source} <-> ${target}`]
        : [],
    ),
  );
}

function pgTableDeclaration(symbol: ts.Symbol) {
  for (const declaration of symbol.getDeclarations() ?? []) {
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isIdentifier(declaration.name) &&
      declaration.initializer
    ) {
      const initializer = unwrapExpression(declaration.initializer);
      if (
        ts.isCallExpression(initializer) &&
        ts.isIdentifier(initializer.expression) &&
        initializer.expression.text === "pgTable"
      ) {
        return declaration;
      }
    }
  }
  return null;
}

function schemaSymbolEdges(context: ProgramContext, sourceFile: ts.SourceFile) {
  const source = relativePath(context.repoRoot, sourceFile.fileName);
  const domain = domainFor(source);
  if (!domain) {
    return {
      tables: [] as string[],
      typeAliases: [] as string[],
      unknown: [] as string[],
    };
  }
  const tables: string[] = [];
  const typeAliases: string[] = [];
  const unknown: string[] = [];
  const schemaRoot = resolve(context.sourceRoot, "server/data/schema");

  function classifySymbol(node: ts.Node, label: string) {
    const localSymbol = context.checker.getSymbolAtLocation(node);
    if (!localSymbol) return;
    const symbol = ultimateSymbol(context.checker, localSymbol);
    const declarations = symbol.getDeclarations() ?? [];
    const schemaDeclarations = declarations.filter((declaration) =>
      isInside(schemaRoot, resolve(declaration.getSourceFile().fileName)),
    );
    if (schemaDeclarations.length === 0) return;

    const tableDeclaration = pgTableDeclaration(symbol);
    if (tableDeclaration) {
      tables.push(
        `${domain}|${relativePath(
          schemaRoot,
          tableDeclaration.getSourceFile().fileName,
        )}|${(tableDeclaration.name as ts.Identifier).text}`,
      );
      return;
    }

    const typeAlias = schemaDeclarations.find(ts.isTypeAliasDeclaration);
    if (typeAlias) {
      typeAliases.push(
        `${domain}|${relativePath(
          schemaRoot,
          typeAlias.getSourceFile().fileName,
        )}|${typeAlias.name.text}`,
      );
    } else {
      unknown.push(`${source}|${label}`);
    }
  }

  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteralLike(statement.moduleSpecifier) &&
      statement.importClause
    ) {
      const bindings = statement.importClause.namedBindings;
      const target = resolveInternalModule(
        context,
        sourceFile,
        statement.moduleSpecifier.text,
      );
      if (bindings && ts.isNamespaceImport(bindings)) {
        if (target) {
          unknown.push(
            `${source}|namespace_internal_import:${statement.moduleSpecifier.text}`,
          );
        }
        continue;
      }

      const identifiers = [
        ...(statement.importClause.name ? [statement.importClause.name] : []),
        ...(bindings && ts.isNamedImports(bindings)
          ? bindings.elements.map((element) => element.name)
          : []),
      ];
      for (const identifier of identifiers) {
        classifySymbol(identifier, identifier.text);
      }
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      const target = resolveInternalModule(
        context,
        sourceFile,
        statement.moduleSpecifier.text,
      );
      if (
        !statement.exportClause ||
        ts.isNamespaceExport(statement.exportClause)
      ) {
        if (target) {
          unknown.push(
            `${source}|star_or_namespace_internal_reexport:${statement.moduleSpecifier.text}`,
          );
        }
      } else {
        for (const element of statement.exportClause.elements) {
          classifySymbol(element.name, element.name.text);
        }
      }
    }
  }
  return { tables, typeAliases, unknown };
}

export function analyzeArchitecture(
  repoRoot: string,
): ArchitectureBoundaryAnalysis {
  const context = loadProgram(resolve(repoRoot));
  const sourceFiles = context.program
    .getSourceFiles()
    .filter(
      (sourceFile) =>
        !sourceFile.isDeclarationFile &&
        isInside(context.sourceRoot, resolve(sourceFile.fileName)),
    );
  const dependencyMap = new Map<string, SourceDependency>();
  const violations: string[] = [];
  const globalSchemaConsumers: string[] = [];
  const nonCodeDependencies: string[] = [];
  const tableEdges: string[] = [];
  const typeAliasEdges: string[] = [];

  for (const sourceFile of sourceFiles) {
    const source = relativePath(context.repoRoot, sourceFile.fileName);
    const extracted = extractModuleReferences(sourceFile.text, source);
    violations.push(...extracted.violations);

    for (const reference of extracted.references) {
      if (reference.specifier === "@/server/data/schema") {
        globalSchemaConsumers.push(source);
      }
      if (isClassifiedNonCodeSpecifier(reference.specifier)) {
        nonCodeDependencies.push(
          `${source}|${reference.specifier}|${reference.kind}|${reference.form}`,
        );
        continue;
      }
      const target = resolveInternalModule(
        context,
        sourceFile,
        reference.specifier,
      );
      const expectsInternal =
        reference.specifier.startsWith("@/") ||
        reference.specifier.startsWith("./") ||
        reference.specifier.startsWith("../") ||
        matchesConfiguredAlias(
          reference.specifier,
          context.compilerOptions.paths,
        );
      if (target === undefined && expectsInternal) {
        violations.push(
          `unresolved_internal:${source}:${reference.specifier}:${reference.form}`,
        );
      }
      if (!target) continue;
      const dependency: SourceDependency = {
        source,
        target: relativePath(context.repoRoot, target),
        resolution: "module",
        ...reference,
      };
      dependencyMap.set(dependencyKey(dependency), dependency);
    }

    for (const origin of namedSymbolOrigins(context, sourceFile)) {
      const dependency: SourceDependency = {
        source,
        ...origin,
        target: relativePath(context.repoRoot, origin.target),
        resolution: "symbol_origin",
      };
      dependencyMap.set(dependencyKey(dependency), dependency);
    }

    const schemaEdges = schemaSymbolEdges(context, sourceFile);
    tableEdges.push(...schemaEdges.tables);
    typeAliasEdges.push(...schemaEdges.typeAliases);
    violations.push(
      ...schemaEdges.unknown.map(
        (entry) => `unclassified_schema_symbol:${entry}`,
      ),
    );
  }

  const dependencies = [...dependencyMap.values()].sort((left, right) =>
    dependencyKey(left).localeCompare(dependencyKey(right)),
  );
  const domainEdges = dependencies.flatMap((dependency) => {
    const sourceDomain = domainFor(dependency.source);
    const targetDomain = domainFor(dependency.target);
    return sourceDomain && targetDomain && sourceDomain !== targetDomain
      ? [
          {
            source: sourceDomain,
            target: targetDomain,
            kind: dependency.kind,
          },
        ]
      : [];
  });
  const directDomainEdges = uniqueSorted(
    domainEdges.map(
      ({ source, target, kind }) => `${source}->${target}|${kind}`,
    ),
  );
  const runtimeDomainGraph = uniqueSorted(
    domainEdges.flatMap(({ source, target, kind }) =>
      kind === "runtime" ? [`${source}->${target}`] : [],
    ),
  ).map((edge) => edge.split("->") as [string, string]);
  const combinedDomainGraph = uniqueSorted(
    domainEdges.map(({ source, target }) => `${source}->${target}`),
  ).map((edge) => edge.split("->") as [string, string]);
  const runtimeFileGraph = uniqueSorted(
    dependencies.flatMap((dependency) =>
      dependency.resolution === "module" && dependency.kind === "runtime"
        ? [`${dependency.source}->${dependency.target}`]
        : [],
    ),
  ).map((edge) => edge.split("->") as [string, string]);
  const combinedFileGraph = uniqueSorted(
    dependencies.flatMap((dependency) =>
      dependency.resolution === "module"
        ? [`${dependency.source}->${dependency.target}`]
        : [],
    ),
  ).map((edge) => edge.split("->") as [string, string]);
  const domainTableEdges = uniqueSorted(tableEdges);

  return {
    dependencies,
    violations: uniqueSorted(violations),
    snapshot: {
      directDomainEdges,
      directGlobalSchemaConsumers: uniqueSorted(globalSchemaConsumers),
      classifiedNonCodeDependencies: uniqueSorted(nonCodeDependencies),
      domainTableEdges,
      schemaTypeAliasEdges: uniqueSorted(typeAliasEdges),
      schemaModulePairs: uniqueSorted(
        domainTableEdges.map((edge) => edge.split("|").slice(0, 2).join("|")),
      ),
      runtimeBidirectionalDomainPairs: bidirectionalPairs(runtimeDomainGraph),
      combinedBidirectionalDomainPairs: bidirectionalPairs(combinedDomainGraph),
      runtimeDomainComponents: stronglyConnectedComponents(runtimeDomainGraph),
      combinedDomainComponents:
        stronglyConnectedComponents(combinedDomainGraph),
      runtimeFileComponents: stronglyConnectedComponents(runtimeFileGraph),
      combinedFileComponents: stronglyConnectedComponents(combinedFileGraph),
    },
  };
}

export function readArchitectureBoundarySnapshot(path: string) {
  return JSON.parse(readFileSync(path, "utf8")) as Readonly<{
    version: 1;
    review: Readonly<{
      owner: string;
      reviewTrigger: string;
      domainEdgeClasses: Readonly<Record<string, string>>;
      snapshotFieldClasses: Readonly<Record<string, string>>;
      classes: Readonly<Record<string, string>>;
    }>;
    snapshot: ArchitectureBoundarySnapshot;
  }>;
}

export function snapshotDifferences(
  expected: ArchitectureBoundarySnapshot,
  actual: ArchitectureBoundarySnapshot,
) {
  const fields = Object.keys(expected) as Array<
    keyof ArchitectureBoundarySnapshot
  >;
  return fields.flatMap((field) => {
    const expectedValues = new Set(expected[field]);
    const actualValues = new Set(actual[field]);
    return [
      ...[...actualValues]
        .filter((value) => !expectedValues.has(value))
        .map((value) => `added:${field}:${value}`),
      ...[...expectedValues]
        .filter((value) => !actualValues.has(value))
        .map((value) => `removed:${field}:${value}`),
    ];
  });
}
