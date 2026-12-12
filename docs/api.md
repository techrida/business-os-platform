# Business OS public API

The public API is for other systems a company connects to Business OS, for example its website. A person never
uses it: people use the Workspace and the portal.

## Getting access

A Founder creates an API client in Settings > Integrations > API clients and ticks what it may do. Business OS
shows the client id and its secret once. The other system exchanges them for an access token (OAuth client
credentials) and sends the token as `Authorization: Bearer <token>`. Revoking the client stops it on its next
request.

## The description

`GET /v1/openapi.json` returns the OpenAPI 3.1 document of every route an API client may call. It needs no token.
The same document is in this repository as `docs/openapi.json`; CI fails when it differs from the code.

## Webhooks

Business OS also sends events to the webhook addresses an administrator subscribes. Each request carries
`X-BOS-Delivery`, a unique id for that delivery.

- Delivery is at-least-once: a retry can send the same event again. Deduplicate on `X-BOS-Delivery` and ignore an
  id you have already handled.
- Events are turned into deliveries only within a seven-day window (168 hours). An event older than that is not
  delivered at all, so a receiver that was down longer than seven days misses it.

## Versions

- Every route starts with `/v1`.
- Adding a route, an optional field, or a new answer field keeps `/v1` and raises the minor number of the
  document version (`info.version`, for example 1.0.0 to 1.1.0).
- A change that can break an existing client (removing or renaming a route or field, making a field required,
  changing a field's type or meaning) gets a new prefix (`/v2`). The `/v1` route keeps working beside it until
  its deprecation period ends.

## Deprecation

- A route that will be removed is marked `deprecated: true` in the document, with the date it was deprecated
  and the earliest date it may be removed.
- A deprecated route keeps working at least 180 days after its deprecation date.

## Rules for every request

- Writes need an `Idempotency-Key` header: 1 to 200 printable characters, unique per request. Sending the same
  key and body again returns the first answer and does nothing twice. The same key with another body is refused
  with 422.
- Each API client has a per-minute and a per-day request limit. Over it the answer is 429 with a `Retry-After`
  header: the number of seconds to wait.
- A request body that is not valid is refused with 400 and a message naming the field.
- Every change an API client makes is recorded in the audit trail with the client as the actor.
- Every error answer has the same shape: `{ "error": { "code", "message", "correlationId" } }`. Quote the
  `correlationId` when you report a problem.
