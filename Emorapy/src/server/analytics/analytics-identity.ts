import { createHmac } from "node:crypto";

import {
  productAnalyticsEventNameSchema,
  type ProductAnalyticsAccountId,
  type ProductAnalyticsDedupeToken,
  type ProductAnalyticsVisitorId,
} from "@/shared/contracts/product-analytics";

export type AnalyticsIdentityInput = Readonly<{
  secret: string;
  namespace: string;
  canonicalIdentity: string;
}>;

export type AnalyticsDedupeInput = AnalyticsIdentityInput &
  Readonly<{
    eventName: string;
    sourceKey: string;
  }>;

const namespacePattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const maxIdentityBytes = 512;
const minimumSecretBytes = 32;

function assertPrivateValue(value: string, maxBytes: number) {
  const byteLength = Buffer.byteLength(value, "utf8");
  if (
    byteLength < 1 ||
    byteLength > maxBytes ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new TypeError("Invalid analytics identity input.");
  }
}

function digest(
  input: AnalyticsIdentityInput,
  domain: string,
  privateParts: readonly string[],
) {
  if (Buffer.byteLength(input.secret, "utf8") < minimumSecretBytes) {
    throw new TypeError("Analytics identity secret is too short.");
  }
  if (!namespacePattern.test(input.namespace)) {
    throw new TypeError("Invalid analytics identity namespace.");
  }
  assertPrivateValue(input.canonicalIdentity, maxIdentityBytes);
  for (const part of privateParts) assertPrivateValue(part, maxIdentityBytes);

  const hmac = createHmac("sha256", Buffer.from(input.secret, "utf8"));
  hmac.update("emorapy.product-analytics.v1\0");
  hmac.update(domain);
  hmac.update("\0");
  hmac.update(input.namespace);
  hmac.update("\0");
  hmac.update(input.canonicalIdentity);
  for (const part of privateParts) {
    hmac.update("\0");
    hmac.update(part);
  }
  return hmac.digest("base64url");
}

export function deriveAccountAnalyticsId(
  input: AnalyticsIdentityInput,
): ProductAnalyticsAccountId {
  return `pa_account_v1_${digest(input, "account", [])}` as ProductAnalyticsAccountId;
}

export function deriveVisitorAnalyticsId(
  input: AnalyticsIdentityInput,
): ProductAnalyticsVisitorId {
  return `pa_visitor_v1_${digest(input, "visitor", [])}` as ProductAnalyticsVisitorId;
}

export function deriveAnalyticsDedupeToken(
  input: AnalyticsDedupeInput,
): ProductAnalyticsDedupeToken {
  const parsedEventName = productAnalyticsEventNameSchema.safeParse(
    input.eventName,
  );
  if (!parsedEventName.success) {
    throw new TypeError("Invalid analytics event name.");
  }
  return `pa_event_v1_${digest(input, "event-dedupe", [
    parsedEventName.data,
    input.sourceKey,
  ])}` as ProductAnalyticsDedupeToken;
}
