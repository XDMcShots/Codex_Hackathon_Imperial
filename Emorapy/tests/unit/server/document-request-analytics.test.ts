import { describe, expect, it, vi } from "vitest";

import {
  classifyDocumentAnalyticsRequest,
  publicRequestAnalyticsPreference,
} from "@/server/analytics/document-request-analytics";

const documentHeaders = {
  accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
  "sec-fetch-dest": "document",
};

function request(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return {
    method: options.method ?? "GET",
    url,
    headers: new Headers({
      ...documentHeaders,
      ...options.headers,
    }),
  };
}

describe("bounded document-request analytics classification", () => {
  it.each([
    ["/", "public_visitor", "brand_home"],
    ["/start", "public_visitor", "product_entry"],
    ["/about", "public_visitor", "about"],
    ["/stories/the-bridge", "public_visitor", "bridge_story"],
    ["/home", "account_activity", "home"],
    ["/chats", "account_activity", "conversation_index"],
  ] as const)("classifies exact path %s", (path, lane, pageCategory) => {
    expect(
      classifyDocumentAnalyticsRequest(
        request(new URL(path, "https://emorapy.com").toString()),
      ),
    ).toEqual({ lane, pageCategory });
  });

  it("ignores the query and never returns request URL data", () => {
    const result = classifyDocumentAnalyticsRequest(
      request("https://emorapy.com/start?utm_source=PRIVATE_QUERY_CANARY"),
    );

    expect(result).toEqual({
      lane: "public_visitor",
      pageCategory: "product_entry",
    });
    expect(JSON.stringify(result)).not.toContain("PRIVATE_QUERY_CANARY");
  });

  it("counts ordinary full-document reloads as independent requests", () => {
    const reload = request("https://emorapy.com/about");

    expect(classifyDocumentAnalyticsRequest(reload)).toEqual({
      lane: "public_visitor",
      pageCategory: "about",
    });
    expect(classifyDocumentAnalyticsRequest(reload)).toEqual({
      lane: "public_visitor",
      pageCategory: "about",
    });
  });

  it.each(["POST", "HEAD", "get", "Get"])(
    "rejects non-GET method %s",
    (method) => {
      expect(
        classifyDocumentAnalyticsRequest(
          request("https://emorapy.com/start", { method }),
        ),
      ).toBeNull();
    },
  );

  it.each([
    "https://emorapy.com/start/",
    "https://emorapy.com/start/child",
    "https://emorapy.com/chats/",
    "https://emorapy.com/_next/static/app.js",
    "https://emorapy.com/api/health",
    "https://emorapy.com/unknown",
    "/start",
  ])("rejects non-allowlisted path or invalid URL %s", (url) => {
    expect(classifyDocumentAnalyticsRequest(request(url))).toBeNull();
  });

  it.each([
    ["missing destination", { "sec-fetch-dest": "" }],
    ["empty destination", { "sec-fetch-dest": "empty" }],
    ["subframe destination", { "sec-fetch-dest": "iframe" }],
    ["script destination", { "sec-fetch-dest": "script" }],
    ["missing HTML accept", { accept: "application/json" }],
    ["malformed HTML type", { accept: "application/x-text/html" }],
    ["HTML excluded by quality", { accept: "text/html;q=0,application/json" }],
  ])(
    "rejects request without top-level HTML evidence: %s",
    (_label, headers) => {
      expect(
        classifyDocumentAnalyticsRequest(
          request("https://emorapy.com/start", { headers }),
        ),
      ).toBeNull();
    },
  );

  it("still accepts a full document when Next Flight headers are absent", () => {
    expect(
      classifyDocumentAnalyticsRequest(request("https://emorapy.com/start")),
    ).toEqual({ lane: "public_visitor", pageCategory: "product_entry" });
  });

  it.each([
    ["Purpose prefetch", "purpose", "prefetch"],
    ["Purpose prerender", "purpose", "prerender"],
    ["Sec-Purpose prefetch", "sec-purpose", "prefetch"],
    ["Sec-Purpose prerender", "sec-purpose", "prerender"],
    ["Mozilla prefetch", "x-moz", "prefetch"],
    ["Next router prefetch", "next-router-prefetch", "1"],
    ["Next segment prefetch", "next-router-segment-prefetch", "/start"],
    ["Next middleware prefetch", "x-middleware-prefetch", "1"],
    ["Next RSC request", "rsc", "1"],
    ["Next router state", "next-router-state-tree", "fixture"],
    ["Next URL navigation", "next-url", "/start"],
    ["Next data request", "x-nextjs-data", "1"],
  ])("rejects known speculative or RSC marker: %s", (_label, header, value) => {
    expect(
      classifyDocumentAnalyticsRequest(
        request("https://emorapy.com/start", {
          headers: { [header]: value },
        }),
      ),
    ).toBeNull();
  });

  it.each([
    "Googlebot/2.1 (+http://www.google.com/bot.html)",
    "bingbot/2.0",
    "Mozilla/5.0 (compatible; Twitterbot/1.0)",
    "facebookexternalhit/1.1",
    "Example Crawler/1.0",
    "Example Spider/1.0",
  ])("rejects a recognized bot user agent: %s", (userAgent) => {
    expect(
      classifyDocumentAnalyticsRequest(
        request("https://emorapy.com/start", {
          headers: { "user-agent": userAgent },
        }),
      ),
    ).toBeNull();
  });

  it("does not reject an ordinary browser or an incidental bot-like substring", () => {
    expect(
      classifyDocumentAnalyticsRequest(
        request("https://emorapy.com/start", {
          headers: {
            "user-agent":
              "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Robotics/1.0",
          },
        }),
      ),
    ).toEqual({ lane: "public_visitor", pageCategory: "product_entry" });
  });

  it("does not inspect cookies, referrers, client IP, or request IDs", () => {
    const get = vi.fn((name: string) => {
      const values: Record<string, string> = {
        accept: "text/html",
        "sec-fetch-dest": "document",
      };
      return values[name.toLowerCase()] ?? null;
    });

    expect(
      classifyDocumentAnalyticsRequest({
        method: "GET",
        url: "https://emorapy.com/start",
        headers: { get },
      }),
    ).toEqual({ lane: "public_visitor", pageCategory: "product_entry" });
    for (const header of [
      "cookie",
      "referer",
      "x-forwarded-for",
      "x-real-ip",
      "x-railway-request-id",
    ]) {
      expect(get).not.toHaveBeenCalledWith(header);
    }
  });
});

describe("public request analytics preference cookie", () => {
  function preference(cookie: string | null) {
    return publicRequestAnalyticsPreference({
      get: (name) => (name.toLowerCase() === "cookie" ? cookie : null),
    });
  }

  it("returns unset when no choice cookie is present", () => {
    expect(preference(null)).toBe("unset");
    expect(preference("")).toBe("unset");
  });

  it.each([
    ["emorapy.public-request-analytics.v1=allowed", "allowed"],
    ["other=value; emorapy.public-request-analytics.v1=denied", "denied"],
  ] as const)("reads only an explicit %s choice", (cookie, expected) => {
    expect(preference(cookie)).toBe(expected);
  });

  it.each([
    "other=value",
    "emorapy.public-request-analytics.v10=denied",
    "xemorapy.public-request-analytics.v1=denied",
  ])("ignores unrelated cookies and similar names: %s", (cookie) => {
    expect(preference(cookie)).toBe("unset");
  });

  it.each([
    "emorapy.public-request-analytics.v1",
    "emorapy.public-request-analytics.v1=",
    "emorapy.public-request-analytics.v1=unknown",
    "emorapy.public-request-analytics.v1=Allowed",
    'emorapy.public-request-analytics.v1="allowed"',
    "emorapy.public-request-analytics.v1=allowed=extra",
  ])("fails closed on a malformed matching cookie: %s", (cookie) => {
    expect(preference(cookie)).toBe("unknown");
  });

  it.each([
    "emorapy.public-request-analytics.v1=allowed; emorapy.public-request-analytics.v1=allowed",
    "emorapy.public-request-analytics.v1=allowed; emorapy.public-request-analytics.v1=denied",
  ])("fails closed on duplicate matching cookies: %s", (cookie) => {
    expect(preference(cookie)).toBe("unknown");
  });
});
