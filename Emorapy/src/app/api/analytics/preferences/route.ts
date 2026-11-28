export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function unavailableResponse(): Response {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "no-store" },
  });
}

export function GET(_request: Request): Response {
  void _request;
  return unavailableResponse();
}

export function PUT(_request: Request): Response {
  void _request;
  return unavailableResponse();
}
