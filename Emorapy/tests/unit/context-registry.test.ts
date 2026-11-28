import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decodeRegistryCursor,
  encodeRegistryCursor,
  registryWitness,
} from "@/server/domain/context-registry/registry-cursor";
import { ApplicationError } from "@/shared/contracts/application-error";
const principalId = randomUUID();
const now = new Date("2026-10-01T12:00:00Z");
const scope = {
  secret: "fictional-cursor-secret-with-sufficient-entropy",
  fixtureNamespace: "registry-test",
  actorUserId: principalId,
  collection: "private_memories" as const,
};
const position = {
  kind: "context_registry.v1" as const,
  through: now.toISOString(),
  after: { id: randomUUID(), createdAt: "2026-10-01 11:59:00.123456+00" },
  witness: registryWitness(scope, "fictional-boundary"),
  authority: registryWitness(scope, "owner-private"),
  expiresAt: now.getTime() + 60_000,
};

describe("Context registry identity and content boundary", () => {
  it("binds a cursor to its exact actor, namespace and collection without visible identity/lifecycle payload", () => {
    const cursor = encodeRegistryCursor(scope, position);
    expect(decodeRegistryCursor(scope, cursor, now)).toEqual(position);
    for (const other of [
      { actorUserId: randomUUID() },
      { fixtureNamespace: "other-test" },
      { collection: "private_proposals" as const },
      { secret: "another-secret" },
    ])
      expect(() =>
        decodeRegistryCursor({ ...scope, ...other }, cursor, now),
      ).toThrowError(ApplicationError);
    const payload = Buffer.from(cursor.split(".")[0]!, "base64url").toString();
    expect(payload).not.toContain(principalId);
    expect(payload).not.toMatch(
      /private_memories|private_proposals|active|partner|exactText|owner-private/,
    );
  });
  it("rejects tampering, oversized and expired traversal tokens", () => {
    const cursor = encodeRegistryCursor(scope, position);
    for (const value of [
      `x${cursor}`,
      `${cursor}.extra`,
      "x".repeat(2049),
      "malformed",
    ])
      expect(() => decodeRegistryCursor(scope, value, now)).toThrowError(
        ApplicationError,
      );
    expect(() =>
      decodeRegistryCursor(scope, cursor, new Date(position.expiresAt)),
    ).toThrowError(expect.objectContaining({ code: "stale_version" }));
  });
});
