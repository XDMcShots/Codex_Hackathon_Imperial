export type DocumentAnalyticsRequestClassification =
  | {
      lane: "public_visitor";
      pageCategory: "brand_home" | "product_entry" | "about" | "bridge_story";
    }
  | {
      lane: "account_activity";
      pageCategory: "home" | "conversation_index";
    };

const requestClassifications: Record<
  string,
  DocumentAnalyticsRequestClassification
> = {
  "/": { lane: "public_visitor", pageCategory: "brand_home" },
  "/start": { lane: "public_visitor", pageCategory: "product_entry" },
  "/about": { lane: "public_visitor", pageCategory: "about" },
  "/stories/the-bridge": {
    lane: "public_visitor",
    pageCategory: "bridge_story",
  },
  "/home": { lane: "account_activity", pageCategory: "home" },
  "/chats": {
    lane: "account_activity",
    pageCategory: "conversation_index",
  },
};

const speculativePurposePattern =
  /(?:^|[\s,;])(?:prefetch|prerender)(?:$|[\s,;])/i;

const nextNonDocumentHeaders = [
  "next-router-prefetch",
  "next-router-segment-prefetch",
  "x-middleware-prefetch",
  "rsc",
  "next-router-state-tree",
  "next-url",
  "x-nextjs-data",
] as const;

const recognizedBotUserAgentPattern =
  /\b(?:googlebot|bingbot|bingpreview|baiduspider|yandexbot|duckduckbot|applebot|facebookexternalhit|facebookcatalog|twitterbot|linkedinbot|discordbot|slackbot|telegrambot|whatsapp|pinterestbot|semrushbot|ahrefsbot|crawler|spider|slurp|fetcher)\b/i;

const publicRequestPreferenceCookie = "emorapy.public-request-analytics.v1";

function acceptsHtml(accept: string | null): boolean {
  if (accept === null) return false;

  return accept.split(",").some((mediaRange) => {
    const [mediaType, ...parameters] = mediaRange.split(";");
    if (mediaType?.trim().toLowerCase() !== "text/html") return false;

    const qualityParameters = parameters.filter((parameter) => {
      const separator = parameter.indexOf("=");
      return (
        separator >= 0 &&
        parameter.slice(0, separator).trim().toLowerCase() === "q"
      );
    });
    if (qualityParameters.length > 1) return false;
    const qualityParameter = qualityParameters[0];
    if (qualityParameter === undefined) return true;

    const qualityValue = qualityParameter
      .slice(qualityParameter.indexOf("=") + 1)
      .trim();
    if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(qualityValue)) {
      return false;
    }
    return Number(qualityValue) > 0;
  });
}

function hasSpeculativePurpose(headers: Pick<Headers, "get">): boolean {
  for (const header of ["purpose", "sec-purpose", "x-moz"] as const) {
    const value = headers.get(header);
    if (value !== null && speculativePurposePattern.test(value)) return true;
  }

  for (const header of nextNonDocumentHeaders) {
    const value = headers.get(header);
    if (value !== null && value.trim() !== "") return true;
  }

  return false;
}

export function classifyDocumentAnalyticsRequest(input: {
  method: string;
  url: string;
  headers: Pick<Headers, "get">;
}): DocumentAnalyticsRequestClassification | null {
  if (input.method !== "GET") return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url);
  } catch {
    return null;
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return null;
  }

  const classification = requestClassifications[parsedUrl.pathname];
  if (classification === undefined) return null;

  if (input.headers.get("sec-fetch-dest") !== "document") return null;
  if (!acceptsHtml(input.headers.get("accept"))) return null;
  if (hasSpeculativePurpose(input.headers)) return null;

  const userAgent = input.headers.get("user-agent");
  if (
    userAgent !== null &&
    recognizedBotUserAgentPattern.test(userAgent.slice(0, 1024))
  ) {
    return null;
  }

  return { ...classification };
}

export function publicRequestAnalyticsPreference(
  headers: Pick<Headers, "get">,
): "unset" | "allowed" | "denied" | "unknown" {
  const cookieHeader = headers.get("cookie");
  if (cookieHeader === null || cookieHeader === "") return "unset";

  let preference: "allowed" | "denied" | null = null;
  for (const rawSegment of cookieHeader.split(";")) {
    const segment = rawSegment.replace(/^[\t ]+/, "");
    if (segment === "") continue;

    const separator = segment.indexOf("=");
    const rawName = separator < 0 ? segment : segment.slice(0, separator);
    if (rawName.trim() !== publicRequestPreferenceCookie) continue;
    if (rawName !== publicRequestPreferenceCookie || separator < 0) {
      return "unknown";
    }
    if (preference !== null) return "unknown";

    const value = segment.slice(separator + 1);
    if (value !== "allowed" && value !== "denied") return "unknown";
    preference = value;
  }

  return preference ?? "unset";
}
