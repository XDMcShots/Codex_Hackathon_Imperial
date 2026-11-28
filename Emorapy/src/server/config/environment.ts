import { z } from "zod";

const appEnvironments = [
  "local",
  "test",
  "preview",
  "hosted_demo",
  "production",
] as const;
const logLevels = ["debug", "info", "warn", "error"] as const;

const coreEnvironmentSchema = z
  .object({
    APP_ENV: z.enum(appEnvironments),
    APP_BASE_URL: z.url().refine((value) => {
      const protocol = new URL(value).protocol;
      return protocol === "http:" || protocol === "https:";
    }, "APP_BASE_URL must use http or https"),
    LOG_LEVEL: z.enum(logLevels),
  })
  .refine(
    (value) =>
      value.APP_ENV !== "production" ||
      new URL(value.APP_BASE_URL).protocol === "https:",
    {
      path: ["APP_BASE_URL"],
      message: "Production requires HTTPS",
    },
  )
  .readonly();

export type CoreEnvironment = z.infer<typeof coreEnvironmentSchema>;

export class EnvironmentConfigurationError extends Error {
  readonly invalidVariables: readonly string[];

  constructor(invalidVariables: readonly string[]) {
    super(`Invalid server configuration: ${invalidVariables.join(", ")}`);
    this.name = "EnvironmentConfigurationError";
    this.invalidVariables = invalidVariables;
  }
}

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

function ownedCoreValues(source: EnvironmentSource) {
  return {
    APP_ENV: source.APP_ENV,
    APP_BASE_URL: source.APP_BASE_URL,
    LOG_LEVEL: source.LOG_LEVEL,
  };
}

export function parseCoreEnvironment(
  source: EnvironmentSource,
): CoreEnvironment {
  const result = coreEnvironmentSchema.safeParse(ownedCoreValues(source));

  if (!result.success) {
    const invalidVariables = [
      ...new Set(
        result.error.issues.map((issue) =>
          String(issue.path[0] ?? "environment"),
        ),
      ),
    ].sort();

    throw new EnvironmentConfigurationError(invalidVariables);
  }

  return result.data;
}

let coreEnvironment: CoreEnvironment | undefined;

export function getCoreEnvironment(): CoreEnvironment {
  coreEnvironment ??= parseCoreEnvironment(process.env);
  return coreEnvironment;
}
