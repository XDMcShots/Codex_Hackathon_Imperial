// Core 3 uses options, not the older appearance.layout property.
// The native signup checkbox still requires Clerk's express-consent setting.
export const clerkAppearance = {
  options: {
    termsPageUrl: "/terms",
    privacyPageUrl: "/privacy",
  },
} as const;
