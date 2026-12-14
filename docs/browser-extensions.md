# Browser extensions

Run migration 0078 and install the shared frontend 0.12.14 or later. With the UI and staff API enabled, clients discover the consent page at `GET /support/api/v1/meta`. The configured web and API prefixes apply.

Use session authentication for agent routes. Keep Shield's CSRF protection enabled on the consent forms and enable the XSRF cookie. Send the cookie value as X-XSRF-TOKEN. Without Shield, the package uses a session-bound token. Configure host login middleware to return the agent to the full local request path and query. If the middleware responds with 401, the page redirects to `/login?return_to=...`. Validate return paths locally.

Check the displayed extension ID before approving. Each approval issues a 60-second code. Exchange it once at `POST /support/api/v1/auth/exchange` with the original callback and S256 verifier. A replay revokes the issued token. The exchange accepts ten requests per IP per minute per process. Use a shared upstream limit across replicas. These bearer API endpoints are independent of the UI session.

Agents can disconnect at `/support/agent/browser-extensions`. Clients can delete their current token using `POST /support/api/v1/auth/revoke`.
