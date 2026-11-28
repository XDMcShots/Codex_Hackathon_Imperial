import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ApplicationError } from "@/shared/contracts/application-error";
import type { RegistryCollection } from "@/shared/contracts/context-registry";

const schema = z
  .object({
    kind: z.literal("context_registry.v1"),
    through: z.string().datetime(),
    after: z
      .object({ createdAt: z.string().min(10).max(64), id: z.uuid() })
      .strict(),
    witness: z.string().regex(/^[a-f0-9]{64}$/),
    authority: z.string().regex(/^[a-f0-9]{64}$/),
    expiresAt: z.number().int().positive(),
  })
  .strict();

export type RegistryCursor = z.infer<typeof schema>;
export type RegistryCursorScope = Readonly<{
  secret: string;
  fixtureNamespace: string;
  actorUserId: string;
  collection: RegistryCollection;
}>;

function signature(scope: RegistryCursorScope, body: string) {
  return createHmac("sha256", scope.secret)
    .update(
      JSON.stringify([
        "context_registry.v1",
        scope.fixtureNamespace,
        scope.actorUserId,
        scope.collection,
        body,
      ]),
    )
    .digest("base64url");
}

export function registryWitness(scope: RegistryCursorScope, value: unknown) {
  return createHmac("sha256", scope.secret)
    .update(
      JSON.stringify([
        scope.fixtureNamespace,
        scope.actorUserId,
        scope.collection,
        value,
      ]),
    )
    .digest("hex");
}

export function encodeRegistryCursor(
  scope: RegistryCursorScope,
  value: RegistryCursor,
) {
  const body = Buffer.from(JSON.stringify(schema.parse(value))).toString(
    "base64url",
  );
  return `${body}.${signature(scope, body)}`;
}

export function decodeRegistryCursor(
  scope: RegistryCursorScope,
  cursor: string,
  now: Date,
): RegistryCursor {
  if (cursor.length > 2048) throw new ApplicationError("invalid_request");
  const [body, provided, extra] = cursor.split(".");
  if (!body || !provided || extra)
    throw new ApplicationError("invalid_request");
  const expected = Buffer.from(signature(scope, body));
  const actual = Buffer.from(provided);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
    throw new ApplicationError("forbidden");
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new ApplicationError("invalid_request");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApplicationError("invalid_request");
  if (parsed.data.expiresAt <= now.getTime())
    throw new ApplicationError("stale_version");
  return parsed.data;
}
