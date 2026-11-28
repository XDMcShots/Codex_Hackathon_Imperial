import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { NextRequest } from "next/server";

import { createClerkAnalyticsWebhook } from "@/server/analytics/clerk-analytics-webhook";
import {
  isAccountAnalyticsConfigured,
  scheduleClerkAccountCreated,
} from "@/server/analytics/analytics-runtime";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const handle = createClerkAnalyticsWebhook({
  enabled: isAccountAnalyticsConfigured,
  signingSecret: () => process.env.ANALYTICS_CLERK_WEBHOOK_SIGNING_SECRET,
  verify: (request, signingSecret) =>
    verifyWebhook(new NextRequest(request), { signingSecret }),
  onUserCreated: scheduleClerkAccountCreated,
});

export async function POST(request: NextRequest) {
  return handle(request);
}
