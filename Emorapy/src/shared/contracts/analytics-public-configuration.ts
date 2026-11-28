import { z } from "zod";

const publicVisitorDescriptorSchema = z
  .object({
    enabled: z.literal(false),
    policyProfile: z.literal("unqualified"),
    policyVersion: z.null(),
    provider: z.null(),
    host: z.null(),
    projectToken: z.null(),
  })
  .strict();

export type PublicAnalyticsDescriptor = z.infer<
  typeof publicVisitorDescriptorSchema
>;

/** Privacy-page metadata only; it never grants user or event authority. */
export const analyticsPublicConfigurationSchema = z
  .object({
    publicVisitor: publicVisitorDescriptorSchema,
    publicRequestsEnabled: z.boolean().default(false),
    countryGeoipEnabled: z.boolean().optional(),
    accountActivityEnabled: z.boolean(),
    accountControlsAvailable: z.boolean(),
  })
  .strict()
  .superRefine((configuration, context) => {
    if (
      configuration.accountActivityEnabled &&
      !configuration.accountControlsAvailable
    ) {
      context.addIssue({
        code: "custom",
        path: ["accountActivityEnabled"],
        message: "Account activity requires available account controls.",
      });
    }
  });

export type AnalyticsPublicConfiguration = z.infer<
  typeof analyticsPublicConfigurationSchema
>;

export const disabledAnalyticsPublicConfiguration = Object.freeze({
  publicVisitor: Object.freeze({
    enabled: false,
    policyProfile: "unqualified",
    policyVersion: null,
    provider: null,
    host: null,
    projectToken: null,
  }),
  publicRequestsEnabled: false,
  accountActivityEnabled: false,
  accountControlsAvailable: false,
} satisfies AnalyticsPublicConfiguration);
