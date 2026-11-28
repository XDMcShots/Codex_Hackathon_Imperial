import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it, vi } from "vitest";
import ts from "typescript";

import { modelTaskIds } from "@/server/ai/contracts/task-registry";
import { createFakeModelAdapter } from "@/server/ai/fake/fake-model-adapter";
import { executeModelTask } from "@/server/ai/pipeline/execute-model-task";
import { createModelInputVNextExecutionAdmission } from "@/server/ai/pipeline/model-input-vnext-execution-admission";
import {
  modelTaskRequestFixture,
  privateConversationCurrentSourceFixture,
  privateConversationRequestFixture,
} from "../../fixtures/model-task-request";

describe("Model Input vNext execution admission", () => {
  it.each(modelTaskIds)(
    "rejects unsupported enforced mode for %s before execution work",
    async (taskId) => {
      const readCurrentAuthority = vi.fn(() => ({
        authorityVersion: 1,
        contextStatus: "active" as const,
      }));
      const invoke = vi.fn();
      const createAdapter = vi.fn(() => ({ invoke }));

      const result = await executeModelTask({
        admission: createModelInputVNextExecutionAdmission("enforced"),
        createAdapter,
        request: modelTaskRequestFixture(taskId),
        forbiddenOutputCanaries: [],
        readCurrentAuthority,
      });

      expect(result).toEqual({
        status: "withheld",
        failureKind: "model_input_vnext_enforced_unsupported",
        applicationErrorCode: "model_unavailable",
        retryable: false,
      });
      expect(readCurrentAuthority).not.toHaveBeenCalled();
      expect(createAdapter).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it.each(["disabled", "shadow"] as const)(
    "preserves the legacy execution path in %s mode for every task",
    async (mode) => {
      for (const taskId of modelTaskIds) {
        const readCurrentAuthority = vi.fn(() => ({
          authorityVersion: 1,
          contextStatus: "active" as const,
        }));
        const adapter = createFakeModelAdapter({ fixture: "success" });
        const invoke = vi.spyOn(adapter, "invoke");
        const createAdapter = vi.fn(() => adapter);

        const result = await executeModelTask({
          admission: createModelInputVNextExecutionAdmission(mode),
          createAdapter,
          request:
            taskId === "AI-PRI-CONVERSE-001"
              ? privateConversationRequestFixture()
              : modelTaskRequestFixture(taskId),
          ...(taskId === "AI-PRI-CONVERSE-001"
            ? {
                privateConversationCurrentSource:
                  privateConversationCurrentSourceFixture,
              }
            : {}),
          forbiddenOutputCanaries: [],
          readCurrentAuthority,
        });

        expect(result.status).toBe("validated");
        expect(readCurrentAuthority).toHaveBeenCalledTimes(2);
        expect(createAdapter).toHaveBeenCalledOnce();
        expect(invoke).toHaveBeenCalledOnce();
      }
    },
  );

  it("keeps every executable source call behind admission and a lazy adapter", () => {
    const files = globSync([
      "src/server/domain/**/*.ts",
      "scripts/openai/*.ts",
    ]).filter((path) =>
      readFileSync(resolve(process.cwd(), path), "utf8").includes(
        "executeModelTask(",
      ),
    );
    const callSites: string[] = [];

    for (const path of files) {
      const sourceText = readFileSync(resolve(process.cwd(), path), "utf8");
      const sourceFile = ts.createSourceFile(
        path,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
      );

      function visit(node: ts.Node) {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "executeModelTask"
        ) {
          const [argument] = node.arguments;
          expect(
            argument && ts.isObjectLiteralExpression(argument),
            `${path} must call executeModelTask with an object literal`,
          ).toBe(true);
          if (!argument || !ts.isObjectLiteralExpression(argument)) return;

          const propertyNames = argument.properties.flatMap((property) => {
            if (ts.isShorthandPropertyAssignment(property)) {
              return [property.name.text];
            }
            if (
              ts.isPropertyAssignment(property) &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteral(property.name))
            ) {
              return [property.name.text];
            }
            return [];
          });
          callSites.push(
            `${path}:${sourceFile.getLineAndCharacterOfPosition(node.pos).line + 1}`,
          );
          expect(propertyNames, `${path} must pass admission`).toContain(
            "admission",
          );
          expect(propertyNames, `${path} must pass a lazy adapter`).toContain(
            "createAdapter",
          );
          expect(
            propertyNames,
            `${path} must not construct an eager adapter`,
          ).not.toContain("adapter");
        }
        ts.forEachChild(node, visit);
      }

      visit(sourceFile);
    }

    expect(callSites).toHaveLength(14);
  });
});
