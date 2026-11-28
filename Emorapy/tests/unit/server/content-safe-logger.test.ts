import { describe, expect, it } from "vitest";

import { createContentSafeLogger } from "@/server/observability/content-safe-logger";

describe("createContentSafeLogger", () => {
  it("serializes only allowlisted content-free metadata", () => {
    const records: string[] = [];
    const logger = createContentSafeLogger({
      sink: (record) => records.push(record),
      now: () => new Date("2026-07-19T12:00:00.000Z"),
    });

    logger.info("health_check_succeeded", {
      requestId: "req_123",
      operation: "health.check",
      environment: "test",
      durationMs: 12,
    });

    expect(JSON.parse(records[0] ?? "{}")).toEqual({
      timestamp: "2026-07-19T12:00:00.000Z",
      level: "info",
      event: "health_check_succeeded",
      requestId: "req_123",
      operation: "health.check",
      environment: "test",
      durationMs: 12,
    });
  });

  it("rejects fields outside the safe logging contract", () => {
    const logger = createContentSafeLogger({ sink: () => undefined });

    expect(() =>
      logger.info("health_check_failed", {
        requestId: "req_123",
        rawMessage: "private relationship content",
      } as never),
    ).toThrow();
  });

  it("serializes a content-free model-budget denial signal", () => {
    const records: string[] = [];
    const logger = createContentSafeLogger({
      sink: (record) => records.push(record),
      now: () => new Date("2026-07-27T12:00:00.000Z"),
    });

    logger.warn("model_budget_denied", {
      operation: "model.invoke",
      status: "rejected",
      errorCode: "model_budget_exhausted",
    });

    expect(JSON.parse(records[0] ?? "{}")).toEqual({
      timestamp: "2026-07-27T12:00:00.000Z",
      level: "warn",
      event: "model_budget_denied",
      operation: "model.invoke",
      status: "rejected",
      errorCode: "model_budget_exhausted",
    });
  });

  it("rejects free-form event names and content-shaped identifiers", () => {
    const logger = createContentSafeLogger({ sink: () => undefined });

    expect(() =>
      logger.info("private relationship content" as never),
    ).toThrow();
    expect(() =>
      logger.info("health_check_failed", {
        requestId: "contains private words",
      } as never),
    ).toThrow();
  });
});
