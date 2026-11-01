# 0003: Webhooks are queued in the business transaction (outbox)

Status: Accepted

## Context

Customers want alerts, completed work and low stock pushed to chat, paging and ticketing tools. Sending HTTP from inside a request risks two failures. The change can roll back after the event was sent, so the event is a phantom. Or the change can commit and the send can fail, so the event is lost. Outbound requests from a server inside a plant network are also a classic server-side request forgery vector.

## Decision

- An audit listener queues a delivery row for each subscribed webhook inside the same transaction as the change (the transactional outbox pattern). A rolled-back change queues nothing.
- An in-process dispatcher claims due rows with a lease, sends them, and records the outcome only if the row is still pending. It retries with backoff (1 min to 6 h, six attempts) and disables a webhook after five consecutive failed deliveries. Batches take at most two deliveries per webhook, so one bad receiver cannot starve the rest.
- Each request is signed with HMAC-SHA256 over `timestamp.body` using a per-webhook secret, and carries a delivery ID so receivers can deduplicate. Delivery is at least once.
- The transport only reaches public HTTPS addresses. Every resolved address is checked at each attempt, the connection is pinned to the vetted address, redirects are not followed, and one 10-second deadline covers DNS, connect and the response.

## Consequences

- Events match committed state exactly and survive restarts.
- Receivers must deduplicate on the delivery ID and verify signatures.
- Delivery runs in the web process, so a deployment needs one instance per database (see ADR 0001). A separate worker would be the next step if delivery volume grows.
- Signing secrets are stored in the database because the server has to sign with them. The database and its backups must be protected accordingly.

## Rejected alternatives

- Sending synchronously in the request: it ties request latency to third-party endpoints and loses or invents events on failure.
- An external queue (Redis, a cloud queue): more moving parts than the guarantees require at this scale.
