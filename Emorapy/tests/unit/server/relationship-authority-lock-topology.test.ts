import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

function source(relativePath: string) {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

const directlyFencedFiles = [
  "src/server/domain/case/private-case-service.ts",
  "src/server/domain/case/case-readiness-service.ts",
  "src/server/domain/case/structured-reflection-service.ts",
  "src/server/domain/closure/closure-service.ts",
  "src/server/domain/invitation/invitation-service.ts",
  "src/server/domain/room/agreement-draft-service.ts",
  "src/server/domain/room/room-service.ts",
  "src/server/domain/room/shared-frame-service.ts",
  "src/server/domain/room/shared-guide-intervention-service.ts",
  "src/server/domain/room/shared-intervention-service.ts",
  "src/server/domain/room/shared-source-service.ts",
] as const;

const centrallyFencedFiles = [
  "src/server/domain/memory/shared-memory-service.ts",
  "src/server/domain/outcomes/outcome-service.ts",
  "src/server/domain/room/activity-service.ts",
  "src/server/domain/room/agreement-service.ts",
  "src/server/domain/safety/safety-service.ts",
] as const;

function transactionWindows(fileSource: string) {
  const parsed = ts.createSourceFile(
    "service.ts",
    fileSource,
    ts.ScriptTarget.Latest,
    true,
  );
  const transactions: {
    window: string;
    readOnly: boolean;
    repeatableRead: boolean;
  }[] = [];

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "transaction"
    ) {
      const [callback, options] = node.arguments;
      let window = callback?.getText(parsed).slice(0, 1_600) ?? "";
      if (callback && ts.isIdentifier(callback)) {
        // Inspect the named callback's definition for the first lock.
        const definition = fileSource.indexOf(`const ${callback.text} = async`);
        expect(definition, callback.text).toBeGreaterThanOrEqual(0);
        window = fileSource.slice(definition, definition + 1_600);
      }
      const properties =
        options && ts.isObjectLiteralExpression(options)
          ? options.properties
          : [];
      const hasOption = (name: string, value: string) =>
        properties.some(
          (property) =>
            ts.isPropertyAssignment(property) &&
            property.name.getText(parsed) === name &&
            ts.isStringLiteral(property.initializer) &&
            property.initializer.text === value,
        );
      transactions.push({
        window,
        readOnly: hasOption("accessMode", "read only"),
        repeatableRead: hasOption("isolationLevel", "repeatable read"),
      });
    }
    ts.forEachChild(node, visit);
  }

  visit(parsed);
  return transactions;
}

function writeTransactionWindows(fileSource: string) {
  return transactionWindows(fileSource)
    .filter(({ readOnly }) => !readOnly)
    .map(({ window }) => window);
}

describe("relationship authority lock topology", () => {
  it("keeps the shared relationship row as the first explicit aggregate fence", () => {
    const helper = source(
      "src/server/domain/relationship/relationship-authority-lock.ts",
    );
    expect(helper).toMatch(
      /from relationships[\s\S]*fixture_namespace[\s\S]*for update/,
    );

    for (const relativePath of directlyFencedFiles) {
      const windows = writeTransactionWindows(source(relativePath));
      expect(windows.length, relativePath).toBeGreaterThan(0);
      for (const window of windows) {
        expect(window, relativePath).toMatch(
          /lock(?:LinkedRelationshipForCaseCreation|RelationshipAuthorityForCase|RelationshipAuthorityForInvitation)Using/,
        );
      }
    }

    for (const relativePath of [
      "src/server/domain/room/room-service.ts",
      "src/server/domain/room/shared-source-service.ts",
      "src/server/domain/memory/shared-memory-service.ts",
    ]) {
      const reads = transactionWindows(source(relativePath)).filter(
        ({ readOnly }) => readOnly,
      );
      expect(reads.length, relativePath).toBeGreaterThan(0);
      for (const { window, repeatableRead } of reads) {
        expect(repeatableRead, relativePath).toBe(true);
        expect(window, relativePath).not.toMatch(
          /for update|lockRelationshipAuthority/,
        );
      }
    }

    const lifecycleSource = source(
      "src/server/domain/relationship/relationship-lifecycle-service.ts",
    );
    expect(lifecycleSource).toMatch(
      /async function lockRelationshipUsing[\s\S]*lockRelationshipAuthorityUsing/,
    );
    for (const { window } of transactionWindows(lifecycleSource)) {
      expect(window).toMatch(/lockRelationshipUsing\(/);
    }
  });

  it("keeps central case locks relationship-first across protocol families", () => {
    for (const relativePath of centrallyFencedFiles) {
      const fileSource = source(relativePath);
      expect(fileSource, relativePath).toMatch(
        /async function lockCase[\s\S]*lockRelationshipAuthorityForCaseUsing[\s\S]*for update/,
      );
      for (const window of writeTransactionWindows(fileSource)) {
        expect(window, relativePath).toMatch(/await lockCase\(/);
      }
    }

    const perspectiveContracts = source(
      "src/server/domain/room/perspective-exchange-service-contracts.ts",
    );
    expect(perspectiveContracts).toMatch(
      /lockPerspectiveExchangeCaseUsing[\s\S]*lockRelationshipAuthorityForCaseUsing[\s\S]*for update/,
    );
    for (const relativePath of [
      "src/server/domain/room/perspective-exchange-action-service.ts",
      "src/server/domain/room/perspective-exchange-consent-service.ts",
    ]) {
      for (const { window } of transactionWindows(source(relativePath))) {
        expect(window, relativePath).toMatch(
          /await lockPerspectiveExchangeCaseUsing\(/,
        );
      }
    }
  });

  it("keeps capsule transactions fenced before private or shared source locks", () => {
    const capsuleSource = source(
      "src/server/domain/consent/context-capsule-service.ts",
    );
    for (const { window } of transactionWindows(capsuleSource)) {
      expect(window).toMatch(
        /lockRelationshipAuthorityForCaseUsing|lockCaseAndSources/,
      );
    }
    expect(capsuleSource).toMatch(
      /async function lockCaseAndSources[\s\S]*lockRelationshipAuthorityForCaseUsing[\s\S]*case_private_preparations/,
    );
  });
});
