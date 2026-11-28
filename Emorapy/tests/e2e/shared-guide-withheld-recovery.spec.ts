import { expect, test, type BrowserContext } from "@playwright/test";
import { and, eq } from "drizzle-orm";

import { attestTestDatabaseTarget } from "../../scripts/database/postgresql-major-attestation";
import { parseTestDatabaseEnvironment } from "../../src/server/config/database-environment";
import { parseDemoSessionEnvironment } from "../../src/server/config/demo-session-environment";
import { createDatabaseConnection } from "../../src/server/data/database";
import { aiInterventions } from "../../src/server/data/schema";
import type { RoomReadModel } from "../../src/shared/contracts/room";

import { signOut } from "./support/account-menu";
import {
  createActiveRoom,
  enableMention,
  startSession,
} from "./support/active-room";

async function createGuideRoom(
  maya: BrowserContext,
  daniel: BrowserContext,
  identity: string,
) {
  const { caseId } = await createActiveRoom(maya, daniel, identity);
  const roomId = await enableMention(maya, daniel, caseId, identity);
  const currentResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(currentResponse.status()).toBe(200);
  const current = (await currentResponse.json()).data as RoomReadModel;
  const frame = await maya.request.post(`/api/cases/${caseId}/frames/runs`, {
    headers: { "Idempotency-Key": `${identity}_frame` },
    data: {
      expectedRoomVersion: current.roomVersion,
      expectedCharterVersion: current.charter.version,
    },
  });
  expect(frame.status()).toBe(200);
  const framedResponse = await maya.request.get(`/api/rooms/${roomId}`);
  expect(framedResponse.status()).toBe(200);
  const framed = (await framedResponse.json()).data as RoomReadModel;
  const proposedResponse = await maya.request.post(
    `/api/rooms/${roomId}/charters`,
    {
      headers: { "Idempotency-Key": `${identity}_guide` },
      data: {
        mode: "guide",
        triggerIds: ["clarify_fact_perspective_boundary"],
        expectedRoomVersion: framed.roomVersion,
        expectedEffectiveCharterVersion: framed.charter.version,
        expectedPendingCharterVersion: null,
      },
    },
  );
  expect(proposedResponse.status()).toBe(200);
  const proposed = (await proposedResponse.json()).data as RoomReadModel;
  if (!proposed.pendingCharter) throw new Error("Expected a Guide proposal.");
  const approvedResponse = await daniel.request.post(
    `/api/rooms/${roomId}/charters/${proposed.pendingCharter.version}/decisions`,
    {
      headers: { "Idempotency-Key": `${identity}_guide_approve` },
      data: {
        decision: "approve",
        expectedRoomVersion: proposed.roomVersion,
        expectedEffectiveCharterVersion: proposed.charter.version,
        expectedPendingCharterVersion: proposed.pendingCharter.version,
      },
    },
  );
  expect(approvedResponse.status()).toBe(200);
  return {
    caseId,
    roomId,
    approved: (await approvedResponse.json()).data as RoomReadModel,
  };
}

test("[EMO-ACTIVE-067] a withheld Guide clarification is not offered for Resume", async ({
  baseURL,
  browser,
}) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("Playwright base URL is required.");
  const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
  await attestTestDatabaseTarget(databaseEnvironment.DATABASE_URL);
  const environment = parseDemoSessionEnvironment(process.env);
  const connection = createDatabaseConnection(environment);
  const identity = `guide_withheld_${Date.now()}`;
  const maya = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  const daniel = await browser.newContext({ baseURL });
  const mayaPage = await maya.newPage();
  const danielPage = await daniel.newPage();
  try {
    await Promise.all([
      startSession(mayaPage, "Maya"),
      startSession(danielPage, "Daniel"),
    ]);
    const { caseId, roomId, approved } = await createGuideRoom(
      maya,
      daniel,
      identity,
    );
    const me = await maya.request.get("/api/me");
    expect(me.status()).toBe(200);
    const principalId = (await me.json()).data.id as string;
    const selectedId = crypto.randomUUID();
    const source = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_source`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "I felt uncertain when the fictional plan changed.",
        clientMessageId: selectedId,
        expectedRoomVersion: approved.roomVersion,
        facilitatorRequested: false,
      },
    });
    expect(source.status()).toBe(200);
    const sourceRoom = (await source.json()).data as RoomReadModel;
    const mentionId = crypto.randomUUID();
    const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
      headers: {
        "Idempotency-Key": `${identity}_request`,
        "X-Emorapy-Expected-Principal": principalId,
      },
      data: {
        text: "@Emorapy, help us clarify this selected message.",
        clientMessageId: mentionId,
        expectedRoomVersion: sourceRoom.roomVersion,
        facilitatorRequested: true,
        requestKind: "selected_message_clarification",
        replyTo: { messageId: selectedId, messageVersion: 1 },
      },
    });
    expect(mention.status()).toBe(200);

    for (const page of [mayaPage, danielPage]) {
      await page.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await page.goto(`/rooms/${roomId}`);
    }
    let guidePosts = 0;
    await mayaPage.route(
      `**/api/cases/${caseId}/interventions/guide`,
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        guidePosts += 1;
        return route.continue({
          headers: {
            ...route.request().headers(),
            "X-Emorapy-Fake-Outcome": "invalid_schema",
          },
        });
      },
    );
    const resume = mayaPage.getByRole("button", { name: "Resume AI response" });
    await expect(resume).toBeVisible();
    const draft = "Fictional draft after a withheld Guide response.";
    await mayaPage.getByLabel("Message the room").fill(draft);
    const response = mayaPage.waitForResponse((result) => {
      return (
        result.request().method() === "POST" &&
        new URL(result.url()).pathname ===
          `/api/cases/${caseId}/interventions/guide`
      );
    });
    await resume.click();
    expect((await response).status()).toBe(204);
    await expect
      .poll(async () => {
        const [run] = await connection.database
          .select({
            status: aiInterventions.status,
            failure: aiInterventions.failureKind,
          })
          .from(aiInterventions)
          .where(
            and(
              eq(
                aiInterventions.fixtureNamespace,
                environment.DEMO_FIXTURE_NAMESPACE,
              ),
              eq(aiInterventions.caseId, caseId),
              eq(aiInterventions.directMentionMessageId, mentionId),
              eq(aiInterventions.taskId, "AI-SHR-INTERVENE-001"),
            ),
          );
        return run ?? null;
      })
      .toMatchObject({ status: "withheld", failure: "invalid_output_schema" });
    expect(guidePosts).toBe(1);
    await expect(resume).toHaveCount(0);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(draft);
    const guideStatus = mayaPage
      .locator(`article[data-message-id="${mentionId}"]`)
      .getByLabel("AI response status");
    await expect(guideStatus).toHaveAttribute(
      "data-ai-request-status",
      "unconfirmed",
    );
    const check = mayaPage.getByRole("button", { name: "Check AI response" });
    await expect(check).toBeVisible();
    const checked = mayaPage.waitForResponse((result) => {
      const url = new URL(result.url());
      return (
        result.request().method() === "GET" &&
        url.pathname === `/api/rooms/${roomId}` &&
        !url.searchParams.has("cursor")
      );
    });
    await check.click();
    expect((await checked).status()).toBe(200);
    await expect(guideStatus).toHaveAttribute(
      "data-ai-request-status",
      "withheld",
    );
    await expect(check).toHaveCount(0);
    await expect(resume).toHaveCount(0);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(draft);
    expect(guidePosts).toBe(1);
    await expect(
      danielPage.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);

    await mayaPage.reload();
    await danielPage.reload();
    await expect(
      mayaPage.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(
      danielPage.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(mayaPage.getByLabel("Message the room")).toHaveValue(draft);
    await expect(danielPage.getByLabel("Message the room")).toBeEnabled();
    await signOut(mayaPage);
    await expect(mayaPage).toHaveURL(/\/$/);
    await startSession(mayaPage, "Maya");
    await mayaPage.goto(`/rooms/${roomId}`);
    await expect(
      mayaPage.getByRole("button", { name: "Resume AI response" }),
    ).toHaveCount(0);
    await expect(mayaPage.getByLabel("Message the room")).toBeEnabled();
    expect(guidePosts).toBe(1);
  } finally {
    await Promise.all([maya.close(), daniel.close()]);
    await connection.close();
  }
});

for (const responseStatus of [204, 503] as const) {
  test(`[EMO-ACTIVE-067] an inconclusive Guide ${responseStatus} does not offer same-view Resume`, async ({
    baseURL,
    browser,
  }) => {
    test.setTimeout(90_000);
    if (!baseURL) throw new Error("Playwright base URL is required.");
    const databaseEnvironment = parseTestDatabaseEnvironment(process.env);
    await attestTestDatabaseTarget(databaseEnvironment.DATABASE_URL);
    const environment = parseDemoSessionEnvironment(process.env);
    const connection = createDatabaseConnection(environment);
    const identity = `guide_inconclusive_${Date.now()}`;
    const maya = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
    });
    const daniel = await browser.newContext({ baseURL });
    const mayaPage = await maya.newPage();
    const danielPage = await daniel.newPage();
    try {
      await Promise.all([
        startSession(mayaPage, "Maya"),
        startSession(danielPage, "Daniel"),
      ]);
      const { caseId, roomId, approved } = await createGuideRoom(
        maya,
        daniel,
        identity,
      );
      const me = await maya.request.get("/api/me");
      expect(me.status()).toBe(200);
      const principalId = (await me.json()).data.id as string;
      const selectedId = crypto.randomUUID();
      const source = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_source`,
          "X-Emorapy-Expected-Principal": principalId,
        },
        data: {
          text: "A fictional message to clarify without a confirmed result.",
          clientMessageId: selectedId,
          expectedRoomVersion: approved.roomVersion,
          facilitatorRequested: false,
        },
      });
      expect(source.status()).toBe(200);
      const sourceRoom = (await source.json()).data as RoomReadModel;
      const mentionId = crypto.randomUUID();
      const mention = await maya.request.post(`/api/rooms/${roomId}/messages`, {
        headers: {
          "Idempotency-Key": `${identity}_request`,
          "X-Emorapy-Expected-Principal": principalId,
        },
        data: {
          text: "@Emorapy, help us clarify this selected message.",
          clientMessageId: mentionId,
          expectedRoomVersion: sourceRoom.roomVersion,
          facilitatorRequested: true,
          requestKind: "selected_message_clarification",
          replyTo: { messageId: selectedId, messageVersion: 1 },
        },
      });
      expect(mention.status()).toBe(200);
      await mayaPage.addInitScript(() => {
        class HeldEventSource extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          onopen: ((event: Event) => void) | null = null;
          onerror = null;
          constructor() {
            super();
            queueMicrotask(() => {
              if (this.readyState === 2) return;
              this.readyState = 1;
              this.onopen?.(new Event("open"));
            });
          }
          close() {
            this.readyState = 2;
          }
        }
        Object.defineProperty(window, "EventSource", {
          value: HeldEventSource,
        });
      });
      await mayaPage.goto(`/rooms/${roomId}`);
      const resume = mayaPage.getByRole("button", {
        name: "Resume AI response",
      });
      await expect(resume).toBeVisible();
      const draft = "Fictional human continuation after an inconclusive Guide.";
      await mayaPage.getByLabel("Message the room").fill(draft);
      let guidePosts = 0;
      await mayaPage.route(
        `**/api/cases/${caseId}/interventions/guide`,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          guidePosts += 1;
          return route.fulfill(
            responseStatus === 204
              ? { status: 204 }
              : { status: 503, json: { error: { code: "internal_failure" } } },
          );
        },
      );
      const response = mayaPage.waitForResponse((result) => {
        return (
          result.request().method() === "POST" &&
          new URL(result.url()).pathname ===
            `/api/cases/${caseId}/interventions/guide`
        );
      });
      await resume.click();
      expect((await response).status()).toBe(responseStatus);
      const [run] = await connection.database
        .select({
          status: aiInterventions.status,
          failure: aiInterventions.failureKind,
        })
        .from(aiInterventions)
        .where(
          and(
            eq(
              aiInterventions.fixtureNamespace,
              environment.DEMO_FIXTURE_NAMESPACE,
            ),
            eq(aiInterventions.caseId, caseId),
            eq(aiInterventions.directMentionMessageId, mentionId),
            eq(aiInterventions.taskId, "AI-SHR-INTERVENE-001"),
          ),
        );
      expect(run).toMatchObject({ status: "pending", failure: null });
      expect(guidePosts).toBe(1);
      await expect(resume).toHaveCount(0);
      await expect(mayaPage.getByLabel("Message the room")).toHaveValue(draft);
      const guideStatus = mayaPage
        .locator(`article[data-message-id="${mentionId}"]`)
        .getByLabel("AI response status");
      await expect(guideStatus).toHaveAttribute(
        "data-ai-request-status",
        "unconfirmed",
      );
      const check = mayaPage.getByRole("button", { name: "Check AI response" });
      await expect(check).toBeVisible();
      const checked = mayaPage.waitForResponse((result) => {
        const url = new URL(result.url());
        return (
          result.request().method() === "GET" &&
          url.pathname === `/api/rooms/${roomId}` &&
          !url.searchParams.has("cursor")
        );
      });
      await check.click();
      expect((await checked).status()).toBe(200);
      await expect(guideStatus).toHaveAttribute(
        "data-ai-request-status",
        "unconfirmed",
      );
      await expect(check).toBeVisible();
      await expect(resume).toHaveCount(0);
      await expect(mayaPage.getByLabel("Message the room")).toHaveValue(draft);
      expect(guidePosts).toBe(1);
      const humanResponse = mayaPage.waitForResponse((result) => {
        return (
          result.request().method() === "POST" &&
          new URL(result.url()).pathname === `/api/rooms/${roomId}/messages`
        );
      });
      await mayaPage.getByRole("button", { name: "Send message" }).click();
      expect((await humanResponse).status()).toBe(200);
      await expect(
        mayaPage.getByLabel("Room messages").getByText(draft, { exact: true }),
      ).toBeVisible();
      await expect(resume).toHaveCount(0);
      await expect(guideStatus).toHaveAttribute(
        "data-ai-request-status",
        "unconfirmed",
      );
      expect(guidePosts).toBe(1);
    } finally {
      await Promise.all([maya.close(), daniel.close()]);
      await connection.close();
    }
  });
}
