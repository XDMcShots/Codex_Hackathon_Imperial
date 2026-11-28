import type { AccountAnalyticsObservation } from "@/server/analytics/account-analytics-recorder";
import { readCountryGeoipIp } from "@/server/analytics/country-geoip";
import { createAccountAnalyticsRecorder } from "@/server/analytics/account-analytics-recorder";
import { createAnalyticsPreferenceService } from "@/server/analytics/analytics-preference-service";
import { createPostHogCaptureTransport } from "@/server/analytics/posthog-transport";
import { parseAnalyticsEnvironment } from "@/server/config/analytics-environment";
import { getDatabaseEnvironment } from "@/server/config/database-environment";
import { getDatabaseConnection } from "@/server/data/database";
import {
  ApplicationError,
  type ApplicationErrorCode,
} from "@/shared/contracts/application-error";
import type { ProductAnalyticsEvent } from "@/shared/contracts/product-analytics";
import { after } from "next/server";
import { classifyDocumentAnalyticsRequest } from "@/server/analytics/document-request-analytics";
import {
  isPublicRequestAnalyticsConfigured,
  recordAuthorizedDocumentRequest,
} from "@/server/analytics/server-request-analytics";
import { publicRequestAnalyticsPreference } from "@/server/analytics/document-request-analytics";

export function scheduleServerProductPageAnalytics(
  input: Readonly<{
    pageCategory: "home" | "conversation_index";
    headers: Pick<Headers, "get">;
  }>,
) {
  try {
    if (!isPublicRequestAnalyticsConfigured()) return;
    const pathname = input.pageCategory === "home" ? "/home" : "/chats";
    const observation = classifyDocumentAnalyticsRequest({
      method: "GET",
      url: `https://emorapy.com${pathname}`,
      headers: input.headers,
    });
    if (
      !observation ||
      observation.lane !== "account_activity" ||
      observation.pageCategory !== input.pageCategory
    )
      return;
    const choice = publicRequestAnalyticsPreference(input.headers);
    if (choice !== "unset" && choice !== "allowed") return;
    // Retain only document/choice evidence and the separately enabled,
    // validated GeoIP input; never the original headers or auth cookies.
    const snapshot = new Headers({
      "sec-fetch-dest": "document",
      accept: "text/html",
    });
    if (choice === "allowed")
      snapshot.set("cookie", "emorapy.public-request-analytics.v1=allowed");
    const countryGeoipIp = readCountryGeoipIp(input.headers);
    if (countryGeoipIp) snapshot.set("x-real-ip", countryGeoipIp);
    const pageCategory = input.pageCategory;
    const observedAt = new Date();
    after(async () => {
      await recordAuthorizedDocumentRequest(
        { pageCategory, headers: snapshot },
        { now: () => observedAt },
      );
    });
  } catch {
    /* Optional observation cannot change page rendering. */
  }
}

export function isAccountAnalyticsConfigured() {
  // Compatibility hooks remain mounted, but phase one never admits account work.
  return false;
}

export function getAnalyticsPreferenceRuntime() {
  const environment = getDatabaseEnvironment();
  return createAnalyticsPreferenceService({
    database: getDatabaseConnection().database,
    fixtureNamespace: environment.DEMO_FIXTURE_NAMESPACE,
  });
}

let cached:
  | { key: string; recorder: ReturnType<typeof createAccountAnalyticsRecorder> }
  | undefined;
function recorder() {
  const environment = parseAnalyticsEnvironment(process.env);
  const key = JSON.stringify(environment);
  if (cached?.key === key) return cached.recorder;
  const provider = environment.provider;
  const transport = createPostHogCaptureTransport(
    provider.status === "configured"
      ? {
          enabled: true,
          host: provider.host,
          projectToken: provider.projectToken,
        }
      : null,
  );
  const result = createAccountAnalyticsRecorder({
    environment,
    readActor: (id) => getAnalyticsPreferenceRuntime().readForPrincipal(id),
    readClerkActor: (subject) =>
      getAnalyticsPreferenceRuntime().readForClerkSubject(subject),
    sink: (event) => {
      // Nested after is supported by Next; the bounded transport is awaited
      // after the response without putting provider latency on a product write.
      after(async () => {
        await transport.send(event);
      });
    },
  });
  cached = { key, recorder: result };
  return result;
}

export function scheduleAccountAnalytics(input: AccountAnalyticsObservation) {
  try {
    if (!isAccountAnalyticsConfigured()) return;
    after(async () => {
      try {
        await recorder().record(input);
      } catch {
        /* Optional observation is isolated. */
      }
    });
  } catch {
    /* A scheduling failure cannot change the product response. */
  }
}
export function scheduleClerkAccountCreated(
  subject: string,
  occurredAt: string,
) {
  try {
    if (!isAccountAnalyticsConfigured()) return;
    after(async () => {
      try {
        await recorder().recordClerkCreated({ subject, occurredAt });
      } catch {
        /* Best effort only. */
      }
    });
  } catch {
    /* Signup is independent of analytics. */
  }
}
export function scheduleProductAnalyticsFailure(
  input: Readonly<{
    principalId: string;
    operation:
      | "private_message_save"
      | "private_ai_run"
      | "shared_message_save"
      | "shared_ai_run"
      | "relationship_link"
      | "room_invitation_send"
      | "room_invitation_accept";
    surface: "private" | "shared";
    sourceKey: string;
    error: unknown;
    capabilityState: "available" | "unavailable";
  }>,
) {
  try {
    if (
      input.capabilityState !== "available" ||
      !(input.error instanceof ApplicationError)
    )
      return;
    const categories: Partial<
      Record<
        ApplicationErrorCode,
        Extract<
          ProductAnalyticsEvent,
          { event: "product_operation_failed" }
        >["properties"]["errorCategory"]
      >
    > = {
      invalid_request: "invalid_input",
      conflict: "stale_or_conflict",
      stale_version: "stale_or_conflict",
      retryable_failure: "temporarily_unavailable",
      model_output_limit: "temporarily_unavailable",
      invalid_model_output: "temporarily_unavailable",
      delivery_unknown: "temporarily_unavailable",
      internal_failure: "internal_failure",
    };
    const errorCategory = categories[input.error.code];
    if (!errorCategory) return;
    scheduleAccountAnalytics({
      principalId: input.principalId,
      event: "product_operation_failed",
      sourceKey: input.sourceKey,
      sourceOutcome: "confirmed_failure",
      occurredAt: new Date().toISOString(),
      properties: {
        operation: input.operation,
        surface: input.surface,
        errorCategory,
        capabilityState: input.capabilityState,
      },
    });
  } catch {
    /* Do not emit exception text or break the original error response. */
  }
}
