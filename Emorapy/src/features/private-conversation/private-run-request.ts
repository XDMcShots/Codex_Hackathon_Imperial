export async function requestPrivateCommand(
  url: string,
  options: RequestInit,
  actorUserId: string,
  request: (url: string, options: RequestInit) => Promise<Response> = fetch,
) {
  if (!actorUserId) throw new Error("A mounted principal is required.");
  const headers = new Headers(options.headers);
  headers.set("X-Emorapy-Expected-Principal", actorUserId);
  return request(url, { ...options, headers });
}
