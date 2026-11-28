export const homepageMiaSessionPath = "/dev/homepage-mia/session";

export function homepageMiaOrigin() {
  const origin = process.env.APP_BASE_URL;
  if (
    process.env.NODE_ENV === "development" &&
    process.env.APP_ENV === "local" &&
    process.env.HOMEPAGE_MIA_DEMO === "1" &&
    origin &&
    /^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin)
  ) {
    return origin;
  }
  return null;
}

export function canUseHomepageMia(headers: Headers) {
  const origin = homepageMiaOrigin();
  const host = headers.get("host");
  const forwardedHost = headers.get("x-forwarded-host");
  const forwardedFor = headers.get("x-forwarded-for");
  const forwardedProto = headers.get("x-forwarded-proto");
  return (
    origin !== null &&
    origin === `http://${host}` &&
    (forwardedHost === null || forwardedHost === host) &&
    (forwardedProto === null || forwardedProto === "http") &&
    (forwardedFor === null || forwardedFor === "127.0.0.1")
  );
}
