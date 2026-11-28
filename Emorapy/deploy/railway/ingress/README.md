# EMORAPY Railway Ingress Gateway

This directory retains the original NGINX configuration and Dockerfile for local verification. The original Railway service configuration has been removed.

## Runtime contract

- Railway Edge is the only public upstream. The gateway uses Railway's injected `X-Real-IP` as the operational client key and maps a missing value or one containing characters outside an IP literal to one fail-closed shared key.
- `/api/health` and `/api/ready` share a one-request-per-second limiter with an immediate capacity of 20 requests per client. Rejections are content-free `429 rate_limited` envelopes.
- The gateway enforces a 64 KiB request-body ceiling as defense in depth. The application remains the authoritative parser and enforces the same ceiling independently.
- Room event routes disable proxy buffering and explicitly re-emit `X-Accel-Buffering: no` to Railway Edge so server-sent events reach clients as emitted. NGINX consumes and hides an upstream application's `X-Accel-*` headers by default, so the gateway cannot rely on the application header crossing this proxy boundary.
- General request logs are disabled. Operational logs contain only timestamp, Railway request ID, fixed route class, status, rate-limit state, and duration; they exclude client IP, query strings, body content, and application identifiers.
- The limiter is shared across NGINX workers inside one replica, not across replicas. The gateway must remain at exactly one replica until a distributed edge limiter replaces this contract.

## Local verification

Run from the repository root, using this directory as the build context so the
Dockerfile validates the rendered NGINX configuration:

```bash
docker build --tag emorapy-ingress-gateway:local deploy/railway/ingress
```

Runtime verification must additionally prove gateway liveness, upstream forwarding, the exact 20-request immediate operational capacity, content-free `429` behavior, request-size rejection, immediate event-stream delivery, and the downstream `X-Accel-Buffering: no` contract. Hosted closure still requires exact-source Railway readback and does not follow from the local image alone.
