# HTTP Request node

Use **HTTP Request** in a saved manual workflow to call a public HTTP or HTTPS endpoint with GET or POST and pass the response to the next node. A [Condition](BRANCHING_GRAPH_PLANNER.md) can select an HTTP Request step or route based on its response. Webhook workflows exclude HTTP Request nodes.

Saved graphs accept `httpRequest` nodes through the existing graph validator. The application enables execution through the backend environment setting `ENABLE_HTTP_REQUEST`. It defaults to enabled in development and disabled when `NODE_ENV=production`. Set `ENABLE_HTTP_REQUEST=true` in the production server environment after verifying outbound network policies. Standalone engine calls still require the trusted `enableHttpRequest: true` engine option. The Run Workflow request body accepts only `input`.

## Configuration

| Field | Accepted values |
| --- | --- |
| `method` | Required. `GET` or `POST`. |
| `url` | Required. Absolute `http://` or `https://` URL, up to 2,048 characters. Uses the scheme's default port (80 or 443). URL credentials, query strings, and fragments are rejected. |
| `headers` | Optional. `Accept`, `Accept-Language`, and `Content-Language`. Names are case-insensitive, with one value per name. Each value must be 1–256 printable ASCII characters. |
| `requestBody` | Optional for `POST`. A JSON value up to 16 KiB when serialized to UTF-8. Omit the field for an empty request, or set it to `null` to send JSON null. The executor supplies `Content-Type: application/json` and `Content-Length` when a body is present. |
| `timeoutMs` | Optional. Whole number from 1 to 5,000 milliseconds. Defaults to 3,000 milliseconds. |

Configuration fields are literal. Only use public endpoints that accept unauthenticated requests. The schema rejects unrecognized fields, authentication headers, common credential-named JSON fields, and recognizable token or private-key formats. Free-form text and URL path segments can still contain secrets that automated checks cannot recognize. Keep secrets out of all request fields. Runtime interpolation and credential management are outside this phase.

## Workflow data

The executor copies fields from an incoming JSON object and writes the latest response to the reserved `http` field. Any prior `http` value remains available in that node's input report. Arrays, scalars, and `null` are preserved under `input`. The executor leaves the original input unchanged.

For example, an input of `{"text":"hello","ticketId":42}` and a successful JSON response produce the following output.

```json
{
  "text": "hello",
  "ticketId": 42,
  "http": {
    "status": 200,
    "ok": true,
    "headers": { "content-type": "application/json" },
    "body": { "id": 1, "title": "Example" }
  }
}
```

A downstream executor reads the previous node's output directly, for example `input.http.body.title` after checking the value's shape. Transform continues reading `input.text`. The response body is parsed JSON for `application/json` and `application/*+json`, a UTF-8 string for `text/*` or absent content type, or `null` for an empty body. JSON must be no more than 24 levels deep and may not contain prototype-related keys or non-finite numbers. Only `Content-Type` and `Content-Language` can appear in `http.headers`, using lowercase names.

## Failures and timeouts

- HTTP `2xx` responses produce `http.ok: true`. An HTTP `4xx` or `5xx` response that passes the body limits and format checks produces `http.ok: false` and the original status. The engine records a completed node in either case.
- `3xx` responses are rejected. Blocked destinations, DNS or network failures, incomplete streams, unsupported or invalid bodies, and size violations fail the node and stop downstream execution. The engine uses `NODE_EXECUTION_FAILED` with a fixed message. Raw DNS and transport details are kept out of errors.
- The request timeout covers DNS, connecting, TLS, and reading the response. It fails the node if it expires first. The engine's overall deadline and caller cancellation cancel DNS or close the request and report `TIMEOUT` or `ABORTED`. A standalone run can use the same five-second deadline as the existing Run Workflow API.

## Destination and transport security

- Saving rejects blocked literal addresses and local hostnames without making a network request. The executor repeats those checks, validates every returned A and AAAA address, and fails closed on blocked answers or unexpected DNS failures. The policy excludes loopback, private, link-local, metadata, special-purpose, and IPv6 translation ranges. It uses the [IANA IPv4 registry](https://www.iana.org/assignments/iana-ipv4-special-registry) and [IANA IPv6 registry](https://www.iana.org/assignments/iana-ipv6-special-registry).
- A native Node HTTP or HTTPS agent connects directly to one validated IP literal. The original hostname supplies the HTTP `Host` header, TLS server name, and certificate identity checks. The TLS connection requires certificate validation and TLS 1.2 or later. The executor uses a fresh connection, rejects redirects, and ignores environment proxy settings. [Node.js HTTPS](https://nodejs.org/api/https.html) · [Node.js TLS](https://nodejs.org/api/tls.html)
- Authentication, cookies, forwarding, and connection-control request headers are outside the allowlist. Responses are capped at 8 KiB of headers and 64 KiB of body bytes, enforced as the body streams in. Binary bodies and compressed responses are unsupported. The executor does not log configuration or payloads.

Plain HTTP sends data without encryption. Public IP classification also cannot establish whether a deployment routes a given public prefix to internal infrastructure. Verify the production network path and enforce outbound restrictions at the deployment boundary before enabling execution. The current-run inspector renders remote bodies as text. Execution history stores only redacted input and output markers and safe errors.

## Examples and office testing

The offline demo runs **Manual Trigger → HTTP Request → Transform** against a synthetic JSON response. It prints the fixture output so you can see the response alongside the original fields and transformed `text`.

```powershell
cd backend
npm.cmd run engine:http-demo
npm.cmd test
```

Run these commands from the repository directory containing `backend`. They build the TypeScript backend and require installed npm dependencies. The HTTP tests replace DNS and socket I/O, including at the native HTTP and TLS connection boundary. PostgreSQL, Docker, a separately running backend, and public network access are unnecessary.

The optional `npm.cmd run engine:http-demo:live` runs **Manual Trigger → HTTP Request** against `https://example.com/` and prints the status. It requires outbound DNS and HTTPS.

For a standalone POST example, use a graph with one `manualTrigger` and one `httpRequest` connected by an edge. Configure the request node as below, replacing the illustrative destination with a public test API that accepts writes.

```json
{
  "method": "POST",
  "url": "https://api.example.com/items",
  "headers": { "Accept": "application/json" },
  "requestBody": { "title": "Example" },
  "timeoutMs": 2000
}
```

## Run from the editor or API

1. Connect **Manual Trigger → HTTP Request → Transform**. For the HTTP node, choose **GET** and enter `https://jsonplaceholder.typicode.com/todos/1`. Set Transform to **Uppercase**.
2. Save and reload. Confirm the HTTP settings are retained. Choose **Run Workflow** with `{"text":"hello"}`.
3. In **Execution Results**, expand the HTTP step to see the request method and URL, duration, response status, allowed response headers, and response body. **Copy response JSON** copies the body. A valid upstream error response is marked in the HTTP details while the workflow can continue.
4. Open **Executions** and select the saved run. The HTTP step shows its status, timing, and redaction markers. **Dashboard** includes the completed run in the selected period.
5. For a public POST test, set the URL to `https://postman-echo.com/post` and use a body such as `{"title":"Disposable Nexora test"}`. Public test services can time out or return an error response.

To save via the API, send a Bearer token with `PATCH /api/workflows/:id`. This example uses two nodes.

```json
{
  "nodes": [
    { "id": "start", "type": "manualTrigger", "position": { "x": 0, "y": 0 }, "data": {} },
    { "id": "request", "type": "httpRequest", "position": { "x": 260, "y": 0 },
      "data": { "method": "GET", "url": "https://jsonplaceholder.typicode.com/todos/1", "timeoutMs": 3000 } }
  ],
  "edges": [{ "id": "start-request", "source": "start", "target": "request" }]
}
```

Then send `POST /api/workflows/:id/run` with `{"input":{"text":"hello"}}`. A successful response includes `executionId`, timing, ordered node reports, and the final output in the shape shown above. The HTTP step includes `httpRequest: { method, url }` for the current-run inspector. Later HTTP nodes replace the reserved `http` field.
