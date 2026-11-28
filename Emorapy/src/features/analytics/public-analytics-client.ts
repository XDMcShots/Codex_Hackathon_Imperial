export const PUBLIC_ANALYTICS_PREFERENCE_STORAGE_KEY =
  "emorapy.public-analytics-choice.v1";

export type PublicAnalyticsChoice = "allowed" | "declined";
export type PublicAccountEntryAction = "sign_up" | "sign_in";
export type PublicAccountEntryPlacement = "navigation" | "hero" | "footer";

export type PublicAnalyticsDecision = Readonly<{
  allowed: boolean;
  status:
    | "allowed"
    | "declined"
    | "consent_required"
    | "stale_grant"
    | "invalid_choice"
    | "storage_unavailable"
    | "disabled"
    | "unqualified";
}>;

export type PublicAnalyticsResult =
  | Readonly<{ status: "sent" }>
  | Readonly<{ status: "suppressed"; reason: string }>
  | Readonly<{ status: "duplicate" }>
  | Readonly<{ status: "failed" }>;

export type PublicAnalyticsStorage = Readonly<{
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}>;

export type PublicAnalyticsDependencies = Readonly<{
  fetch: typeof fetch;
  storage: PublicAnalyticsStorage;
  randomBytes(): Uint8Array;
  now(): Date;
  uuid(): string;
  timeoutSignal?(timeoutMs: number): AbortSignal;
}>;

export type PublicAnalyticsClient = ReturnType<
  typeof createPublicAnalyticsClient
>;

export type PublicPage = Readonly<{
  pageCategory: "brand_home" | "product_entry" | "about" | "bridge_story";
  canonicalUrl: string;
}>;

type LegacyPublicAnalyticsDescriptor = Readonly<{
  enabled: boolean;
  policyProfile: "unqualified" | "consent-required" | "qualified-no-consent";
  policyVersion: string | null;
  provider: "posthog" | null;
  host: "https://eu.i.posthog.com" | null;
  projectToken: string | null;
}>;

const publicPages: Readonly<Record<string, PublicPage>> = {
  "/": {
    pageCategory: "brand_home",
    canonicalUrl: "https://emorapy.com/",
  },
  "/start": {
    pageCategory: "product_entry",
    canonicalUrl: "https://emorapy.com/start",
  },
  "/about": {
    pageCategory: "about",
    canonicalUrl: "https://emorapy.com/about",
  },
  "/stories/the-bridge": {
    pageCategory: "bridge_story",
    canonicalUrl: "https://emorapy.com/stories/the-bridge",
  },
};

export function resolvePublicPage(pathname: string) {
  if (typeof pathname !== "string" || !Object.hasOwn(publicPages, pathname)) {
    return null;
  }
  return publicPages[pathname] ?? null;
}

export function isPublicAnalyticsConfigured(
  descriptor: LegacyPublicAnalyticsDescriptor,
): boolean {
  void descriptor;
  return false;
}

export function createPublicAnalyticsClient(
  descriptor: LegacyPublicAnalyticsDescriptor,
  dependencies: PublicAnalyticsDependencies,
) {
  void descriptor;
  void dependencies;
  const suppressed = (): PublicAnalyticsResult => ({
    status: "suppressed",
    reason: "retired",
  });

  return {
    readDecision(): PublicAnalyticsDecision {
      return { allowed: false, status: "disabled" };
    },
    choose(choice: PublicAnalyticsChoice): boolean {
      void choice;
      return false;
    },
    nextObservationId(): string {
      return "";
    },
    async capturePageView(
      pathname: string,
      observationId?: string,
    ): Promise<PublicAnalyticsResult> {
      void pathname;
      void observationId;
      return suppressed();
    },
    async captureAccountEntry(
      input: Readonly<{
        action: PublicAccountEntryAction;
        placement: PublicAccountEntryPlacement;
        pageCategory?: PublicPage["pageCategory"];
      }>,
      observationId?: string,
    ): Promise<PublicAnalyticsResult> {
      void input;
      void observationId;
      return suppressed();
    },
  };
}
