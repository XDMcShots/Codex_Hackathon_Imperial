import { describe, expect, it } from "vitest";

import {
  changePersonalContextItemRequestSchema,
  createPersonalContextItemRequestSchema,
} from "@/server/domain/personal-context/personal-context-request-schemas";

describe("Personal Context C1 request schemas", () => {
  it("accepts only an exact kind and its normalized value on create", () => {
    expect(
      createPersonalContextItemRequestSchema.parse({
        kind: "response_length",
        value: "concise",
      }),
    ).toEqual({ kind: "response_length", value: "concise" });

    expect(
      createPersonalContextItemRequestSchema.safeParse({
        kind: "response_length",
        value: "direct",
      }).success,
    ).toBe(false);
  });

  it("rejects caller authority, free text, and expiry fields", () => {
    for (const extra of [
      { ownerUserId: "00000000-0000-4000-8000-000000000001" },
      { purpose: "shared_guidance" },
      { reason: "Because of my partner" },
      { expiresAt: "2026-10-24T00:00:00.000Z" },
    ]) {
      expect(
        createPersonalContextItemRequestSchema.safeParse({
          kind: "support_mode",
          value: "listen_first",
          ...extra,
        }).success,
      ).toBe(false);
    }
  });

  it("requires an exact lifecycle action and version", () => {
    expect(
      changePersonalContextItemRequestSchema.parse({
        action: "withdraw",
        expectedVersion: 2,
      }),
    ).toEqual({ action: "withdraw", expectedVersion: 2 });
    expect(
      changePersonalContextItemRequestSchema.parse({
        action: "reactivate",
        expectedVersion: 2,
        value: "options_first",
      }),
    ).toEqual({
      action: "reactivate",
      expectedVersion: 2,
      value: "options_first",
    });

    expect(
      changePersonalContextItemRequestSchema.safeParse({
        action: "reconfirm",
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      changePersonalContextItemRequestSchema.safeParse({
        action: "withdraw",
        expectedVersion: 2,
        value: "listen_first",
      }).success,
    ).toBe(false);
  });
});
