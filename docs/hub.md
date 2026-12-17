# Hub contact lookup and follow-ups

Hub can look up contact names for one signed-in person at a time. CRM
checks that person's current access on every call. Each result contains
only a name and a contact ID. Opening the link requires normal CRM access.
The connection is optional and off by default.

[Switching between Hub and CRM](app-switching.md) uses the same origins with its own session-only approval.

## Set up the connection

1. Set `APP_URL=https://crm.example.org` and `HUB_ORIGIN=https://hub.example.org`
   in CRM. Replace the examples with the two exact HTTPS origins. Omit
   trailing slashes, paths and query strings. With Docker Compose, save the
   values in `.env` and run `docker compose up -d`. In Coolify, set the
   resource variables and redeploy. Otherwise restart CRM.
2. In Hub, set `CRM_ORIGIN` to the CRM staff origin and `APP_URL` to the Hub
   origin. Enable connected accounts and contact lookup under **Administration
   → CRM contacts**. Keep AI access off unless the organization allows it.
3. Start the connection in Hub under **My settings → Connected accounts**.
   Sign in to CRM and check the account and both addresses before choosing
   **Allow contact lookup**. Decline any unexpected request. Confirm the
   account in Hub. AI apps each need separate approval in Hub.

To end access immediately, open **Account settings → Security → Hub
connections** in CRM and choose **Revoke access**. Deactivating a person ends
all their grants, including outstanding codes. Signing out leaves grants
intact. Clearing `HUB_ORIGIN` disables the integration after a restart.
An unrevoked grant can work again if the same origins are restored before
it expires.

Keep authorization headers, bodies, query strings and redirect destinations
out of reverse proxy logs. Never share client credentials, authorization
codes or search results in logs or support requests.

## Authorization code flow

CRM registers one public OAuth client, `meldgrove-hub`, with the exact callback
`https://hub.example.org/api/v1/connections/crm/callback`. Request `contacts:lookup` for names only.
For **Connect with follow-ups**, request `contacts:lookup follow-ups:manage`
and check that the token response has exactly those scopes, including after refresh. Use a fresh random verifier and state for every
attempt. Generate each from 32 random bytes encoded as unpadded base64url.
Bind them to the initiating Hub session, connection and CRM origin.

1. Navigate to `GET /oauth/hub/authorize` on CRM with the following
   URL-encoded query parameters. The challenge is the unpadded base64url
   SHA-256 digest of the ASCII verifier.

   ```text
   client_id=meldgrove-hub
   redirect_uri=https://hub.example.org/api/v1/connections/crm/callback
   response_type=code
   scope=contacts:lookup
   state=<state>
   code_challenge_method=S256
   code_challenge=<challenge>
   ```

2. CRM allows ten minutes for sign-in and approval. The callback receives
   `code` and `state`, or `error=access_denied` and `state`. Verify and consume
   state once in either case. Stop on errors, mismatches or duplicate fields.
3. Exchange the code within 60 seconds. Send `POST /oauth/hub/token` from the
   Hub server with `Content-Type: application/x-www-form-urlencoded`. Send
   each of these fields once, with the original callback and verifier.

   ```text
   grant_type=authorization_code
   client_id=meldgrove-hub
   redirect_uri=https://hub.example.org/api/v1/connections/crm/callback
   code=<code>
   code_verifier=<verifier>
   ```

   An example response follows. Use the account only to confirm and display
   the connection. Keep both opaque tokens encrypted on the Hub server.

   ```json
   {
     "token_type": "Bearer",
     "access_token": "<access token>",
     "expires_in": 300,
     "refresh_token": "<refresh token>",
     "scope": "contacts:lookup",
     "account": { "id": "ef706fb9-eeec-45ca-8091-5d1a283725e1", "name": "Alex" }
   }
   ```

4. Refresh with the same POST and only `client_id`, `grant_type=refresh_token`
   and `refresh_token`. Serialize refreshes per connection. Replace both
   tokens together. Reusing an exchanged code or any spent refresh token
   revokes that approval. A grant lasts up to 30 days from the first exchange.
5. On disconnect, send a form POST to `/oauth/hub/revoke` with `client_id`
   and `token` set to the refresh token. A valid request returns 200 even
   when the token is unknown. Remove local credentials.

Token and revocation requests accept no cookies, authorization headers or
query strings. Malformed requests return 400 with `error=invalid_request`.
Invalid, expired and revoked grants return 400 with `error=invalid_grant`
on exchange. Start a new approval after a failed exchange. While IAM gives no
answer about the person, an exchange returns 503: the approval and its tokens
stay valid, so try again later with the same token. CRM accepts 120
OAuth requests per minute per client IP.

## REST API v1

The [OpenAPI document](api.md) describes the permitted operations.
Send only the CRM access token in the authorization header. Never forward a
Hub session, API key or AI client token. Omit cookies and query strings.

```http
POST /api/v1/hub/contacts/search HTTP/1.1
Host: crm.example.org
Authorization: Bearer <access token>
Content-Type: application/json

{"query":"Brook"}
```

```json
{
  "contacts": [{ "id": "bacdd51a-e8be-4c05-b238-01dc97237d67", "name": "Robin Brook" }]
}
```

The query must contain 1–100 characters after trimming. The first eight
words must each occur in the first or last name, ignoring case and accents.
CRM skips deleted contacts, names containing `@` and surname-only entries
matching the username of the primary email address. Intake can use that
username as a placeholder when no name is available.

Expect up to ten matches ordered by last name, first name and ID. Build
links from the configured CRM origin and `/contacts/<id>`. No matches
returns `{"contacts":[]}`. The same header on `GET /api/v1/hub/contacts/access`
returns 204 when lookup is allowed, without fetching contacts.

All delegated operations share 60 requests per minute per CRM user and 600 per
client IP. The API returns 401 for a missing, invalid or expired token, 403
for revoked or blocked access, 422 for invalid input and 429 with
`Retry-After` in seconds when limited. Never fall back to another identity.

## Follow-ups in Hub

Choose **Connect with follow-ups** in Hub's connected accounts. In CRM,
review the permissions and choose **Allow lookup and follow-ups**. Confirm
the account in Hub. Existing contact-only approvals stay limited to lookup.
Replacing a connection resets Hub's separate AI approvals. CRM follow-ups
stay out of Hub's AI tools and morning brief.

With the additional permission, `GET /api/v1/hub/follow-ups` returns the
person's open actions with record names, types, IDs, revisions and dates.
Hub shows due and overdue items on Overview and all open items in My tasks.
To reschedule, POST the displayed `entityType`, `entityId`, `revision` and a
new `dueDate` (YYYY-MM-DD) to the same path. Send null for the date to
complete. Changes require write access and current ownership, including for
administrators. A stale revision returns 409. Creation, action text and
reminder settings stay in CRM.

## Verify with test data

Run `npm run test:integration --workspace @crm/server -- modules/hub/routes.int.test.ts`
against a disposable [test database](../CONTRIBUTING.md). The suite resets
that database. For the name Brook, Alex sees André, Robin and Team. Kim, a
viewer, sees Kim and Robin. Removing Robin's share leaves Kim with only Kim.
Removing Alex from the team leaves Alex with André and Robin. An email-only
match, an intake placeholder and a deal with that surname stay out.
