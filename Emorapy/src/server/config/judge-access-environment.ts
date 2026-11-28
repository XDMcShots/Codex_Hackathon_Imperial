import { z } from "zod";

import {
  EnvironmentConfigurationError,
  parseCoreEnvironment,
} from "@/server/config/environment";

type EnvironmentSource = Readonly<Record<string, string | undefined>>;

const hostedJudgeAccessSchema = z
  .object({
    JUDGE_ACCESS_USERNAME: z
      .string()
      .min(3)
      .max(64)
      .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/),
    JUDGE_ACCESS_PASSWORD: z.string().min(24).max(256),
  })
  .readonly();

export type JudgeAccessEnvironment =
  | Readonly<{ enabled: false }>
  | Readonly<{
      enabled: true;
      username: string;
      password: string;
    }>;

export function parseJudgeAccessEnvironment(
  source: EnvironmentSource,
): JudgeAccessEnvironment {
  const core = parseCoreEnvironment(source);

  if (core.APP_ENV !== "hosted_demo") {
    return Object.freeze({ enabled: false });
  }

  const result = hostedJudgeAccessSchema.safeParse({
    JUDGE_ACCESS_USERNAME: source.JUDGE_ACCESS_USERNAME,
    JUDGE_ACCESS_PASSWORD: source.JUDGE_ACCESS_PASSWORD,
  });

  if (!result.success) {
    throw new EnvironmentConfigurationError(
      [
        ...new Set(result.error.issues.map((issue) => String(issue.path[0]))),
      ].sort(),
    );
  }

  return Object.freeze({
    enabled: true,
    username: result.data.JUDGE_ACCESS_USERNAME,
    password: result.data.JUDGE_ACCESS_PASSWORD,
  });
}
