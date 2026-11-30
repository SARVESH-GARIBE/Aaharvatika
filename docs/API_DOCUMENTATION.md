# API Documentation

This document describes the backend REST API: base URL, authentication, error format,
and each endpoint's request, response and required permissions.

_Status: in progress. Endpoints are added as modules are implemented._

---

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/api/v1` |
| Format | JSON (`Content-Type: application/json`); request bodies limited to 100 kB |
| Request ID | Every response has an `X-Request-Id` header. Clients may send their own (`[A-Za-z0-9._-]`, max 64 chars); otherwise the server generates a UUID |
| Authentication | Not implemented yet (Phase 2) |

### Error response

Every error uses this shape:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "requestId": "8f0ad543-da10-4797-9731-5758e112cb33",
    "details": [{ "path": "email", "message": "Invalid email address" }]
  }
}
```

`details` is present only when useful. Codes in use:

| HTTP | `code` | When |
|---|---|---|
| 400 | `INVALID_JSON` | Body is not valid JSON |
| 400 | `VALIDATION_ERROR` | Input failed validation (`details` lists the fields) |
| 400 | `BAD_REQUEST` | Other malformed request |
| 404 | `NOT_FOUND` | Unknown route or resource |
| 413 | `PAYLOAD_TOO_LARGE` | Body over the size limit |
| 500 | `INTERNAL_ERROR` | Unexpected server error (no details exposed; quote the `requestId` when reporting) |

---

## Health

No authentication. Responses are never cached (`Cache-Control: no-store`) and reveal only
`up`/`down`, never error details.

### `GET /api/v1/health/live`

Is the process running? Checks no dependencies.

`200` → `{ "status": "ok" }`

### `GET /api/v1/health/ready`

Can the service handle traffic? Runs `SELECT 1` against PostgreSQL (2 s timeout). The result
is shared by concurrent requests and reused for up to 1 s.

| Status | Body |
|---|---|
| `200` | `{ "status": "ok", "checks": { "database": "up" } }` |
| `503` | `{ "status": "unavailable", "checks": { "database": "down" } }` |
