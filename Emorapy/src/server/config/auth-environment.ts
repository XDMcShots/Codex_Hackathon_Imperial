import { z } from "zod";

import { EnvironmentConfigurationError } from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const authProviderSchema = z.enum(["demo", "clerk", "disabled"]);
const clerkUserIdSchema = z.string().regex(/^user_[A-Za-z0-9]+$/);

export type AuthEnvironment =
  | Readonly<{ provider: "disabled" }>
  | Readonly<{ provider: "demo" }>
  | Readonly<{
      provider: "clerk";
      publishableKey: string;
      secretKey: string;
      principalMode?: "production";
      mayaUserId: string | null;
      danielUserId: string | null;
    }>;

export function parseAuthEnvironment(
  source: EnvironmentSource,
): AuthEnvironment {
  // Keep the hold as the default; public access requires an explicit live adapter.
  if (source.APP_ENV === "production") {
    if (
      source.AUTH_PROVIDER === undefined ||
      source.AUTH_PROVIDER === "disabled"
    ) {
      return Object.freeze({ provider: "disabled" as const });
    }
    if (source.AUTH_PROVIDER !== "clerk") {
      throw new EnvironmentConfigurationError(["AUTH_PROVIDER"]);
    }
    const production = z
      .object({
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z
          .string()
          .regex(/^pk_live_[A-Za-z0-9]+$/),
        CLERK_SECRET_KEY: z.string().regex(/^sk_live_[A-Za-z0-9]+$/),
        CLERK_JUDGE_MAYA_USER_ID: z.undefined().optional(),
        CLERK_JUDGE_DANIEL_USER_ID: z.undefined().optional(),
      })
      .safeParse(source);
    if (!production.success) {
      throw new EnvironmentConfigurationError(
        [
          ...new Set(
            production.error.issues.map((issue) => String(issue.path[0])),
          ),
        ].sort(),
      );
    }
    return Object.freeze({
      provider: "clerk" as const,
      principalMode: "production" as const,
      publishableKey: production.data.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
      secretKey: production.data.CLERK_SECRET_KEY,
      mayaUserId: null,
      danielUserId: null,
    });
  }
  const providerResult = authProviderSchema.safeParse(
    source.AUTH_PROVIDER ?? "demo",
  );

  if (!providerResult.success) {
    throw new EnvironmentConfigurationError(["AUTH_PROVIDER"]);
  }

  if (providerResult.data === "disabled") {
    return Object.freeze({ provider: "disabled" as const });
  }

  if (providerResult.data === "demo") {
    return Object.freeze({ provider: "demo" as const });
  }

  const result = z
    .object({
      publishableKey: z.string().min(1),
      secretKey: z.string().min(1),
      mayaUserId: clerkUserIdSchema,
      danielUserId: clerkUserIdSchema,
    })
    .refine((value) => value.mayaUserId !== value.danielUserId, {
      path: ["danielUserId"],
    })
    .safeParse({
      publishableKey: source.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
      secretKey: source.CLERK_SECRET_KEY,
      mayaUserId: source.CLERK_JUDGE_MAYA_USER_ID,
      danielUserId: source.CLERK_JUDGE_DANIEL_USER_ID,
    });

  if (!result.success) {
    const variableByField = {
      publishableKey: "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
      secretKey: "CLERK_SECRET_KEY",
      mayaUserId: "CLERK_JUDGE_MAYA_USER_ID",
      danielUserId: "CLERK_JUDGE_DANIEL_USER_ID",
    } as const;
    const invalidVariables = [
      ...new Set(
        result.error.issues.map(
          (issue) =>
            variableByField[
              String(issue.path[0]) as keyof typeof variableByField
            ] ?? "AUTH_PROVIDER",
        ),
      ),
    ].sort();

    throw new EnvironmentConfigurationError(invalidVariables);
  }

  return Object.freeze({ provider: "clerk" as const, ...result.data });
}

let authEnvironment: AuthEnvironment | undefined;

export function getAuthEnvironment(): AuthEnvironment {
  authEnvironment ??= parseAuthEnvironment(process.env);
  return authEnvironment;
}
