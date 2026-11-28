import { z } from "zod";

export function parseSharedScopedRolloutEnvironment(
  source: Readonly<Record<string, string | undefined>>,
) {
  const mode = z
    .enum(["disabled", "scoped", "public"])
    .safeParse(source.CTX_SHARED_AI_ROLLOUT_MODE ?? "disabled");
  // An invalid Shared-only rollout flag must deny dispatch without disabling Private.
  if (!mode.success) return { mode: "disabled" } as const;
  if (mode.data === "public") {
    const binding = z
      .object({
        profileDigest: z.string().regex(/^[a-f0-9]{64}$/),
        qualificationDigest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .safeParse({
        profileDigest: source.CTX_SHARED_AI_PUBLIC_PROFILE_DIGEST,
        qualificationDigest: source.CTX_SHARED_AI_PUBLIC_QUALIFICATION_DIGEST,
      });
    return binding.success
      ? ({ mode: "public", ...binding.data } as const)
      : ({ mode: "disabled" } as const);
  }
  return { mode: mode.data } as const;
}
