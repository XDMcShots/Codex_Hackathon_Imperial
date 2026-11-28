import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { requestHasBody } from "@/features/avatar-playback/anam-session-token";
import { productName } from "@/features/mental-support/brand";
import {
  canUseHomepageMia,
  homepageMiaOrigin,
} from "@/features/mental-support/homepage-mia-access";

const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  if (
    !canUseHomepageMia(request.headers) ||
    request.headers.get("origin") !== homepageMiaOrigin() ||
    request.headers.get("sec-fetch-site") !== "same-origin"
  ) {
    return new Response(null, { status: 404, headers });
  }
  // This endpoint takes no input from the browser.
  if (await requestHasBody(request)) {
    return new Response(null, { status: 400, headers });
  }

  try {
    const apiKey = process.env.ANAM_AVATAR_PLAYBACK_DEV_API_KEY?.trim();
    if (!apiKey) return new Response(null, { status: 503, headers });

    const brief = await readFile(
      resolve("src/features/mental-support/homepage-avatar-product-brief.md"),
      "utf8",
    );
    const factsHeading = "## Product facts for the avatar";
    const presenterHeading = "## Presenter behavior";
    const maintenanceHeading = "## Maintenance";
    const start = brief.indexOf(`\n${factsHeading}\n`) + 1;
    const presenter = brief.indexOf(`\n${presenterHeading}\n`);
    const end = brief.indexOf(`\n${maintenanceHeading}\n`);
    if (
      start <= 0 ||
      presenter <= start ||
      end <= presenter ||
      end - start > 8_000
    ) {
      return new Response(null, { status: 503, headers });
    }
    const approvedContent = brief.slice(start, end).trim();
    const greeting = approvedContent.match(
      /^Suggested greeting: “([^”]+)”$/mu,
    )?.[1];
    if (!greeting) return new Response(null, { status: 503, headers });

    const response = await fetch("https://api.anam.ai/v1/auth/session-token", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        clientLabel: `${productName} homepage Mia ${randomUUID()}`,
        maxSessions: 1,
        expiresInSeconds: 120,
        personaConfig: {
          name: "Mia",
          avatarId: "edf6fdcb-acab-44b8-b974-ded72665ee26",
          voiceId: "c9d5f42b-14c4-4476-b152-b0eb5c69b495",
          llmId: "65421f1c-c7de-4bc4-ac27-d171c16ef41f",
          maxSessionLengthSeconds: 120,
          initialMessage: greeting,
          systemPrompt: approvedContent,
        },
        sessionOptions: {
          dataRetention: { recording: false, transcripts: false },
        },
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]),
    });
    if (response.ok) {
      const { sessionToken } = await response.json();
      if (typeof sessionToken === "string" && sessionToken.length > 0) {
        return Response.json({ sessionToken }, { headers });
      }
    }
  } catch {
    // Keep provider payloads, tokens and transport errors out of logs.
  }
  return new Response(null, { status: 502, headers });
}
