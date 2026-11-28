import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  analyzeArchitecture,
  extractModuleReferences,
  readArchitectureBoundarySnapshot,
  snapshotDifferences,
  stronglyConnectedComponents,
} from "./support/architecture-boundary-analysis";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const sourceRoot = fileURLToPath(new URL("../../../src", import.meta.url));
const architectureBaselinePath = fileURLToPath(
  new URL(
    "../../fixtures/architecture-boundary-baseline.json",
    import.meta.url,
  ),
);
const httpMethods = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);
const admittedHelpers = new Map([
  [
    "@/server/http/authenticated-route",
    new Set(["authenticatedRoutePrincipal", "authenticatedRouteSession"]),
  ],
  ["@/server/http/relationship-route", new Set(["relationshipRoutePrincipal"])],
]);

type RouteHandler = Readonly<{
  method: string;
  implementation: ts.FunctionLikeDeclaration;
}>;

type RouteAdmissionViolation = Readonly<{
  method: string;
  reason: "missing_admission" | "unsupported_export";
}>;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = `${directory}/${entry}`;
    return statSync(path).isDirectory()
      ? sourceFiles(path)
      : /\.(?:ts|tsx)$/.test(path)
        ? [path]
        : [];
  });
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind) {
  return ts.canHaveModifiers(node)
    ? (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ??
        false)
    : false;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
  );
}

function acceptedImportBindings(sourceFile: ts.SourceFile) {
  const bindings = new Map<string, string>();

  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.importClause?.isTypeOnly ||
      !statement.importClause?.namedBindings ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    ) {
      continue;
    }

    const acceptedNames = admittedHelpers.get(statement.moduleSpecifier.text);
    if (!acceptedNames) continue;

    for (const element of statement.importClause.namedBindings.elements) {
      const importedName = element.propertyName?.text ?? element.name.text;
      if (!element.isTypeOnly && acceptedNames.has(importedName)) {
        bindings.set(element.name.text, importedName);
      }
    }
  }

  return bindings;
}

function exportedRouteHandlers(sourceFile: ts.SourceFile) {
  const handlers: RouteHandler[] = [];
  const unsupported = new Set<string>();

  for (const statement of sourceFile.statements) {
    if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier &&
      (!statement.exportClause ||
        (ts.isNamedExports(statement.exportClause) &&
          statement.exportClause.elements.some((element) =>
            httpMethods.has(element.name.text),
          )))
    ) {
      unsupported.add("re_export");
      continue;
    }

    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;

    if (
      ts.isFunctionDeclaration(statement) &&
      statement.name &&
      httpMethods.has(statement.name.text)
    ) {
      if (statement.body) {
        handlers.push({
          method: statement.name.text,
          implementation: statement,
        });
      } else {
        unsupported.add(statement.name.text);
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      const isConst = Boolean(
        statement.declarationList.flags & ts.NodeFlags.Const,
      );
      for (const declaration of statement.declarationList.declarations) {
        if (
          !ts.isIdentifier(declaration.name) ||
          !httpMethods.has(declaration.name.text)
        ) {
          continue;
        }

        if (
          isConst &&
          declaration.initializer &&
          (ts.isArrowFunction(declaration.initializer) ||
            ts.isFunctionExpression(declaration.initializer))
        ) {
          handlers.push({
            method: declaration.name.text,
            implementation: declaration.initializer,
          });
        } else {
          unsupported.add(declaration.name.text);
        }
      }
    }
  }

  return { handlers, unsupported: [...unsupported] };
}

function localBindingsFor(handler: ts.FunctionLikeDeclaration) {
  const bindings = new Set(
    handler.parameters.flatMap((parameter) => bindingNames(parameter.name)),
  );

  function visit(node: ts.Node, root = false) {
    if (!root && ts.isFunctionLike(node)) {
      if ("name" in node && node.name && ts.isIdentifier(node.name)) {
        bindings.add(node.name.text);
      }
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      bindingNames(node.name).forEach((name) => bindings.add(name));
    } else if (
      (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node)) &&
      node.name
    ) {
      bindings.add(node.name.text);
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      bindingNames(node.variableDeclaration.name).forEach((name) =>
        bindings.add(name),
      );
    }
    ts.forEachChild(node, (child) => visit(child));
  }

  if (handler.body) visit(handler.body, true);
  return bindings;
}

function directlyInvokesAcceptedHelper(
  handler: ts.FunctionLikeDeclaration,
  acceptedBindings: ReadonlyMap<string, string>,
) {
  const shadowedBindings = localBindingsFor(handler);
  let admitted = false;

  function visit(node: ts.Node, root = false) {
    if (admitted) return;
    if (!root && ts.isFunctionLike(node)) return;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      acceptedBindings.has(node.expression.text) &&
      !shadowedBindings.has(node.expression.text)
    ) {
      admitted = true;
      return;
    }
    ts.forEachChild(node, (child) => visit(child));
  }

  if (handler.body) visit(handler.body, true);
  return admitted;
}

function routeAdmissionViolations(source: string, path = "route.ts") {
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const acceptedBindings = acceptedImportBindings(sourceFile);
  const { handlers, unsupported } = exportedRouteHandlers(sourceFile);
  const violations: RouteAdmissionViolation[] = unsupported.map((method) => ({
    method,
    reason: "unsupported_export",
  }));

  for (const handler of handlers) {
    if (
      !directlyInvokesAcceptedHelper(handler.implementation, acceptedBindings)
    ) {
      violations.push({ method: handler.method, reason: "missing_admission" });
    }
  }

  if (handlers.length === 0 && unsupported.length === 0) {
    violations.push({ method: "none", reason: "unsupported_export" });
  }

  return violations;
}

describe("module boundaries", () => {
  const architecture = analyzeArchitecture(repoRoot);

  it("[EMO-ANA-LAYER-001][NFR-SEC-001] keeps feature presentation independent from server modules", () => {
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        source.startsWith("src/features/") && target.startsWith("src/server/"),
    );

    expect(violations).toEqual([]);
  });

  it("keeps shared contracts independent from app, features, and server", () => {
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        source.startsWith("src/shared/") &&
        ["src/app/", "src/features/", "src/server/"].some((prefix) =>
          target.startsWith(prefix),
        ),
    );

    expect(violations).toEqual([]);
  });

  it("keeps provider-independent AI code away from repositories", () => {
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        source.startsWith("src/server/ai/") &&
        target.startsWith("src/server/data/"),
    );

    expect(violations).toEqual([]);
  });

  it("keeps Living Memory advisor contracts outside runtime and provider modules", () => {
    const advisorPrefix =
      "src/server/domain/living-memory/living-memory-support-envelope-advisor-";
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/data/",
      "src/server/runtime/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        source.startsWith(advisorPrefix) &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps Living Memory envelope preparation outside product and provider runtime", () => {
    const source =
      "src/server/domain/living-memory/living-memory-support-envelope-preparation-service.ts";
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/runtime/",
      "src/server/domain/private/",
      "src/server/domain/room/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source: dependencySource, target }) =>
        dependencySource === source &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps Living Memory envelope publication and invalidation outside product and provider runtime", () => {
    const sources = new Set([
      "src/server/domain/living-memory/living-memory-support-envelope-publication-invalidation.ts",
      "src/server/domain/living-memory/living-memory-support-envelope-publication-service.ts",
    ]);
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/runtime/",
      "src/server/domain/private/",
      "src/server/domain/room/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        sources.has(source) &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps Living Memory envelope orchestration fake-only and outside product/provider runtime", () => {
    const sources = new Set([
      "src/server/domain/living-memory/living-memory-support-envelope-attempt-service.ts",
      "src/server/domain/living-memory/living-memory-support-envelope-generation-command-support.ts",
      "src/server/domain/living-memory/living-memory-support-envelope-orchestration-service.ts",
    ]);
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/runtime/",
      "src/server/domain/private/",
      "src/server/domain/room/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        sources.has(source) &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps the Shared semantic planner domain-local and outside product/provider runtime", () => {
    const sources = new Set([
      "src/server/domain/living-memory/living-memory-shared-semantic-plan-contract.ts",
      "src/server/domain/living-memory/living-memory-shared-semantic-plan-fake.ts",
    ]);
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/data/",
      "src/server/runtime/",
      "src/server/domain/private/",
      "src/server/domain/room/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        sources.has(source) &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps the actor-free public realizer pure and outside persistence/product/provider runtime", () => {
    const sources = new Set([
      "src/server/domain/living-memory/living-memory-public-realizer-contract.ts",
      "src/server/domain/living-memory/living-memory-public-realizer-fake.ts",
      "src/server/domain/living-memory/living-memory-public-realizer-preparation.ts",
      "src/server/domain/living-memory/living-memory-public-response-composer.ts",
    ]);
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/data/",
      "src/server/runtime/",
      "src/server/domain/private/",
      "src/server/domain/room/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        sources.has(source) &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps durable public-response execution outside product, provider, private, and Room runtime", () => {
    const sources = new Set([
      "src/server/domain/living-memory/living-memory-public-response-stage-attempt-lifecycle.ts",
      "src/server/domain/living-memory/living-memory-public-response-semantic-attempt-service.ts",
      "src/server/domain/living-memory/living-memory-public-response-semantic-orchestration-service.ts",
      "src/server/domain/living-memory/living-memory-public-response-realizer-preparation-service.ts",
      "src/server/domain/living-memory/living-memory-public-response-realizer-attempt-service.ts",
      "src/server/domain/living-memory/living-memory-public-response-realizer-orchestration-service.ts",
      "src/server/domain/living-memory/living-memory-public-response-candidate-acceptance.ts",
    ]);
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/runtime/",
      "src/server/domain/private/",
      "src/server/domain/room/",
    ];
    const violations = architecture.dependencies.filter(
      ({ source, target }) =>
        sources.has(source) &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );

    expect(violations).toEqual([]);
  });

  it("keeps owner-private sidecars provider-free, owner-local, and unreachable from product or artifact runtimes", () => {
    const sidecarSources = new Set([
      "src/server/domain/living-memory/living-memory-owner-private-sidecar-contract.ts",
      "src/server/domain/living-memory/living-memory-owner-private-sidecar-fake.ts",
      "src/server/domain/living-memory/living-memory-owner-private-sidecar-source-compiler.ts",
      "src/server/domain/living-memory/living-memory-owner-private-sidecar-service.ts",
      "src/server/domain/living-memory/living-memory-owner-private-sidecar-attempt-service.ts",
      "src/server/domain/living-memory/living-memory-owner-private-sidecar-orchestration-service.ts",
      "src/server/domain/living-memory/living-memory-complete-fake-orchestration-service.ts",
    ]);
    const forbiddenOutgoingPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/runtime/",
      "src/server/domain/agreement/",
      "src/server/domain/closure/",
      "src/server/domain/consent/",
      "src/server/domain/memory/",
      "src/server/domain/outcomes/",
      "src/server/domain/repair-plan/",
      "src/server/domain/safety/",
    ];
    const forbiddenOutgoing = architecture.dependencies.filter(
      ({ source, target }) =>
        sidecarSources.has(source) &&
        forbiddenOutgoingPrefixes.some((prefix) => target.startsWith(prefix)),
    );
    const productConsumers = architecture.dependencies.filter(
      ({ source, target }) =>
        sidecarSources.has(target) &&
        ["src/app/", "src/features/", "src/server/runtime/"].some((prefix) =>
          source.startsWith(prefix),
        ),
    );

    expect(forbiddenOutgoing).toEqual([]);
    expect(productConsumers).toEqual([]);
  });

  it("keeps composed Room publication internal, provider-free, and unreachable from product factories", () => {
    const publicationSource =
      "src/server/domain/living-memory/living-memory-public-response-publication-service.ts";
    const readbackSource =
      "src/server/domain/living-memory/living-memory-public-response-room-read-model.ts";
    const forbiddenPrefixes = [
      "src/app/",
      "src/features/",
      "src/server/ai/",
      "src/server/runtime/",
      "src/server/domain/private/",
    ];
    const canonicalSharedOutputContract =
      "src/server/ai/contracts/output/shared-task-outputs.ts";
    const forbiddenOutgoing = architecture.dependencies.filter(
      ({ source, target }) =>
        (source === publicationSource || source === readbackSource) &&
        target !== canonicalSharedOutputContract &&
        forbiddenPrefixes.some((prefix) => target.startsWith(prefix)),
    );
    const sharedOutputContractConsumers = new Set(
      architecture.dependencies
        .filter(({ source, target }) =>
          Boolean(
            (source === publicationSource || source === readbackSource) &&
            target === canonicalSharedOutputContract,
          ),
        )
        .map(({ source }) => source),
    );
    const productActivators = architecture.dependencies.filter(
      ({ source, target }) =>
        target === publicationSource &&
        ["src/app/", "src/features/", "src/server/runtime/"].some((prefix) =>
          source.startsWith(prefix),
        ),
    );

    expect(forbiddenOutgoing).toEqual([]);
    expect(sharedOutputContractConsumers).toEqual(
      new Set([publicationSource, readbackSource]),
    );
    expect(productActivators).toEqual([]);
  });

  it("[EMO-ANA-LAYER-002][NFR-SEC-001] rejects unreviewed source-topology and data-topology drift", () => {
    const baseline = readArchitectureBoundarySnapshot(architectureBaselinePath);

    expect(architecture.violations).toEqual([]);
    expect(
      snapshotDifferences(baseline.snapshot, architecture.snapshot),
    ).toEqual([]);
    expect(Object.keys(baseline.review.domainEdgeClasses).sort()).toEqual(
      [...architecture.snapshot.directDomainEdges].sort(),
    );
    expect(Object.keys(baseline.review.snapshotFieldClasses).sort()).toEqual(
      Object.keys(architecture.snapshot)
        .filter((field) => field !== "directDomainEdges")
        .sort(),
    );
    expect(
      Object.values(baseline.review.domainEdgeClasses).filter(
        (classId) => !baseline.review.classes[classId],
      ),
    ).toEqual([]);
    expect(
      Object.values(baseline.review.snapshotFieldClasses).filter(
        (classId) => !baseline.review.classes[classId],
      ),
    ).toEqual([]);
  });

  it("proves supported dependency syntax and fail-closed dynamic sources", () => {
    const parsed = extractModuleReferences(`
      import value from "@/value";
      import type { TypeOnly } from "@/types";
      import { type MixedType, runtimeValue } from "../mixed";
      import legacy = require("./legacy");
      export { runtimeValue as exported } from "./exported";
      export type { ExportedType } from "./exported-types";
      type ImportedType = import("./imported-type").Value;
      void import("./dynamic");
      require("./required");
      require.resolve("./resolved");
    `);

    expect(parsed.violations).toEqual([]);
    expect(parsed.references).toEqual(
      expect.arrayContaining([
        { specifier: "@/value", kind: "runtime", form: "import" },
        { specifier: "@/types", kind: "type", form: "import" },
        { specifier: "../mixed", kind: "runtime", form: "import" },
        { specifier: "../mixed", kind: "type", form: "import" },
        { specifier: "./legacy", kind: "runtime", form: "import_equals" },
        { specifier: "./exported", kind: "runtime", form: "re_export" },
        {
          specifier: "./exported-types",
          kind: "type",
          form: "re_export",
        },
        { specifier: "./imported-type", kind: "type", form: "import_type" },
        { specifier: "./dynamic", kind: "runtime", form: "dynamic_import" },
        { specifier: "./required", kind: "runtime", form: "require" },
        { specifier: "./resolved", kind: "runtime", form: "require_resolve" },
      ]),
    );

    expect(
      extractModuleReferences(`
        import(dynamicPath);
        require(requiredPath);
        require.resolve(resolvedPath);
      `).violations,
    ).toEqual([
      expect.stringContaining("non_literal_dynamic_import"),
      expect.stringContaining("non_literal_require:"),
      expect.stringContaining("non_literal_require_resolve"),
    ]);
  });

  it("separates direct, transitive, runtime, combined-source, and file components", () => {
    expect(
      stronglyConnectedComponents([
        ["a", "b"],
        ["b", "c"],
      ]),
    ).toEqual([]);
    expect(
      stronglyConnectedComponents([
        ["a", "b"],
        ["b", "a"],
      ]),
    ).toEqual(["a <-> b"]);
    expect(
      stronglyConnectedComponents([
        ["a", "b"],
        ["b", "c"],
        ["c", "a"],
      ]),
    ).toEqual(["a <-> b <-> c"]);

    const runtimeEdges: Array<readonly [string, string]> = [["a", "b"]];
    const combinedEdges: Array<readonly [string, string]> = [
      ...runtimeEdges,
      ["b", "a"],
    ];
    expect(stronglyConnectedComponents(runtimeEdges)).toEqual([]);
    expect(stronglyConnectedComponents(combinedEdges)).toEqual(["a <-> b"]);
  });

  it("resolves re-exported table origins and gates table symbols below module pairs", () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), "emorapy-architecture-"));
    const schemaDirectory = join(fixtureRoot, "src/server/data/schema");
    const alphaDirectory = join(fixtureRoot, "src/server/domain/alpha");
    const betaDirectory = join(fixtureRoot, "src/server/domain/beta");
    const gammaDirectory = join(fixtureRoot, "src/server/domain/gamma");

    try {
      for (const directory of [
        schemaDirectory,
        alphaDirectory,
        betaDirectory,
        gammaDirectory,
      ]) {
        mkdirSync(directory, { recursive: true });
      }
      writeFileSync(
        join(fixtureRoot, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            target: "ES2022",
            module: "esnext",
            moduleResolution: "bundler",
            strict: true,
            baseUrl: ".",
            paths: { "@/*": ["./src/*"] },
          },
          include: ["src/**/*.ts"],
        }),
      );
      writeFileSync(
        join(schemaDirectory, "fixture.ts"),
        `
          declare function pgTable(name: string, shape: object): unknown;
          export const firstTable = pgTable("first", {});
          export const secondTable = pgTable("second", {});
          export type ClosureAlias = { id: string };
        `,
      );
      writeFileSync(
        join(schemaDirectory, "index.ts"),
        `export { firstTable, secondTable, type ClosureAlias } from "./fixture";`,
      );
      writeFileSync(
        join(betaDirectory, "barrel.ts"),
        `export { firstTable as exposedTable } from "@/server/data/schema";`,
      );
      writeFileSync(
        join(gammaDirectory, "service.ts"),
        `import { exposedTable } from "@/server/domain/beta/barrel"; void exposedTable;`,
      );
      const alphaPath = join(alphaDirectory, "service.ts");
      writeFileSync(
        alphaPath,
        `import { firstTable, type ClosureAlias } from "@/server/data/schema"; void firstTable; const value: ClosureAlias | null = null; void value;`,
      );

      const before = analyzeArchitecture(fixtureRoot).snapshot;
      expect(before.domainTableEdges).toEqual([
        "alpha|fixture.ts|firstTable",
        "beta|fixture.ts|firstTable",
        "gamma|fixture.ts|firstTable",
      ]);
      expect(before.schemaTypeAliasEdges).toEqual([
        "alpha|fixture.ts|ClosureAlias",
      ]);

      writeFileSync(
        alphaPath,
        `import { firstTable, secondTable, type ClosureAlias } from "@/server/data/schema"; void firstTable; void secondTable; const value: ClosureAlias | null = null; void value;`,
      );
      const after = analyzeArchitecture(fixtureRoot).snapshot;
      expect(after.schemaModulePairs).toEqual(before.schemaModulePairs);
      expect(snapshotDifferences(before, after)).toContain(
        "added:domainTableEdges:alpha|fixture.ts|secondTable",
      );
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it("[EMO-ANA-ADMISSION-001][NFR-SEC-001] routes authenticated API admission through the distributed budget boundary", () => {
    const publicAnalyticsConfigurationRoute = `${sourceRoot}/app/api/analytics/public-config/route.ts`;
    const publicAnalyticsPreferenceRoute = `${sourceRoot}/app/api/analytics/public-request-preferences/route.ts`;
    const retiredAnalyticsEntryRoute = `${sourceRoot}/app/api/analytics/entry/route.ts`;
    const retiredAccountPreferenceRoute = `${sourceRoot}/app/api/analytics/preferences/route.ts`;
    const clerkAnalyticsWebhookRoute = `${sourceRoot}/app/api/webhooks/clerk-analytics/route.ts`;
    const explicitlyUnmeteredRoutes = new Set([
      `${sourceRoot}/app/api/demo/session/route.ts`,
      `${sourceRoot}/app/api/health/route.ts`,
      `${sourceRoot}/app/api/ready/route.ts`,
      `${sourceRoot}/app/api/session/route.ts`,
    ]);
    const exactMethodUnmeteredRoutes = new Map<string, readonly string[]>([
      [publicAnalyticsConfigurationRoute, ["GET"]],
      // Choice-only cookie operations have no principal, database or event work.
      [publicAnalyticsPreferenceRoute, ["GET", "PUT"]],
      // The legacy POST is an inert 204 tombstone; Proxy authentication remains.
      [retiredAnalyticsEntryRoute, ["POST"]],
      // GET/PUT are unavailable404 before actor/store/body work; Proxy auth remains.
      [retiredAccountPreferenceRoute, ["GET", "PUT"]],
      [clerkAnalyticsWebhookRoute, ["POST"]],
    ]);
    const routeFiles = sourceFiles(`${sourceRoot}/app/api`).filter((path) =>
      path.endsWith("/route.ts"),
    );
    const violations = routeFiles.flatMap((path) => {
      if (explicitlyUnmeteredRoutes.has(path)) return [];
      const exactMethodExemptions = exactMethodUnmeteredRoutes.get(path) ?? [];
      return routeAdmissionViolations(readFileSync(path, "utf8"), path)
        .filter(
          (violation) =>
            !(
              violation.reason === "missing_admission" &&
              exactMethodExemptions.includes(violation.method)
            ),
        )
        .map((violation) => ({ path, ...violation }));
    });

    expect(violations).toEqual([]);
    const explicitlyUnmeteredRouteFiles = new Set([
      ...explicitlyUnmeteredRoutes,
      ...exactMethodUnmeteredRoutes.keys(),
    ]);
    expect(
      routeFiles
        .filter((path) => explicitlyUnmeteredRouteFiles.has(path))
        .sort(),
    ).toEqual([...explicitlyUnmeteredRouteFiles].sort());
    expect(
      [...explicitlyUnmeteredRoutes].flatMap((path) => {
        const sourceFile = ts.createSourceFile(
          path,
          readFileSync(path, "utf8"),
          ts.ScriptTarget.Latest,
          true,
          ts.ScriptKind.TS,
        );
        const acceptedBindings = acceptedImportBindings(sourceFile);
        return exportedRouteHandlers(sourceFile).handlers.filter((handler) =>
          directlyInvokesAcceptedHelper(
            handler.implementation,
            acceptedBindings,
          ),
        );
      }),
    ).toEqual([]);

    for (const [path, expectedMethods] of exactMethodUnmeteredRoutes) {
      const sourceFile = ts.createSourceFile(
        path,
        readFileSync(path, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
      );
      const { handlers, unsupported } = exportedRouteHandlers(sourceFile);

      expect(unsupported).toEqual([]);
      expect(handlers.map((handler) => handler.method).sort()).toEqual(
        expectedMethods,
      );
    }
  });

  it("proves handler-level admission parsing against positive and negative fixtures", () => {
    const authenticatedImport =
      'import { authenticatedRoutePrincipal } from "@/server/http/authenticated-route";';

    expect(
      routeAdmissionViolations(`${authenticatedImport}
        export async function GET(request: Request) {
          return authenticatedRoutePrincipal(request);
        }`),
    ).toEqual([]);
    expect(
      routeAdmissionViolations(`
        import { authenticatedRoutePrincipal as admit } from "@/server/http/authenticated-route";
        export const POST = async (request: Request) => admit(request);`),
    ).toEqual([]);
    expect(
      routeAdmissionViolations(`
        import { authenticatedRouteSession } from "@/server/http/authenticated-route";
        export const GET = async function (request: Request) {
          return authenticatedRouteSession(request);
        };`),
    ).toEqual([]);

    const negativeFixtures: ReadonlyArray<readonly [string, string]> = [
      [
        "comment-only marker",
        `// authenticatedRoutePrincipal\nexport async function GET() {}`,
      ],
      [
        "import-only marker",
        `${authenticatedImport}\nexport async function GET() {}`,
      ],
      [
        "unrelated local identifier",
        `const authenticatedRoutePrincipal = () => undefined; export async function GET() { authenticatedRoutePrincipal(); }`,
      ],
      [
        "wrong import module",
        `import { authenticatedRoutePrincipal } from "@/server/http/not-authenticated-route"; export async function GET() { authenticatedRoutePrincipal(); }`,
      ],
      [
        "type-only import",
        `import type { authenticatedRoutePrincipal } from "@/server/http/authenticated-route"; export async function GET() { authenticatedRoutePrincipal(); }`,
      ],
      [
        "admitted sibling handler only",
        `${authenticatedImport}\nexport async function GET(request: Request) { authenticatedRoutePrincipal(request); } export async function POST() {}`,
      ],
      [
        "nested uncalled function",
        `${authenticatedImport}\nexport async function GET(request: Request) { const later = () => authenticatedRoutePrincipal(request); return later; }`,
      ],
      [
        "local binding shadows import",
        `${authenticatedImport}\nexport async function GET(request: Request) { const authenticatedRoutePrincipal = () => request; return authenticatedRoutePrincipal(); }`,
      ],
      [
        "parameter shadows import",
        `${authenticatedImport}\nexport async function GET(authenticatedRoutePrincipal: () => unknown) { return authenticatedRoutePrincipal(); }`,
      ],
      [
        "factory-produced handler",
        `${authenticatedImport}\nexport const GET = makeHandler(authenticatedRoutePrincipal);`,
      ],
      ["direct re-export", `export { GET } from "./handler";`],
      ["aliased re-export", `export { handler as GET } from "./handler";`],
      [
        "mutable let handler",
        `${authenticatedImport}\nexport let GET = async (request: Request) => authenticatedRoutePrincipal(request);`,
      ],
      [
        "mutable var handler",
        `${authenticatedImport}\nexport var GET = async (request: Request) => authenticatedRoutePrincipal(request);`,
      ],
    ];

    for (const [name, fixture] of negativeFixtures) {
      expect(routeAdmissionViolations(fixture), name).not.toEqual([]);
    }
  });
});
