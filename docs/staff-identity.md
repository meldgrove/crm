# Staff sign-in and migration

Each installation uses one OpenID Connect (OIDC) provider. Choose Meldgrove IAM
passkeys or an external provider. Existing installations keep their current
provider. Staff sign-in stays closed
until the operator maps an administrator. Public pages, public forms and
integration keys do not use staff sign-in.

## Meldgrove IAM passkeys

Use this option on a fresh CRM database. An IAM superadmin registers CRM as
a confidential Meldgrove client. Enable the authorization code flow with S256
PKCE, `client_secret_post`, RS256 and the scopes `openid profile email groups`.
Approve the groups CRM needs. Register these exact addresses.

- Callback — `<APP_URL>/api/auth/callback/oidc`
- Back-channel logout — `<APP_URL>/api/auth/backchannel-logout`
- After logout — `<APP_URL>/login`

Use the stable **login** origin as issuer, with no trailing slash or path.
Set the following in the web, worker and operator environments. HTTPS is
required in production. Keep the secret in the private environment file.

```sh
IAM_NATIVE=1
OIDC_ISSUER=https://login.example.org
OIDC_CLIENT_ID=crm
OIDC_CLIENT_SECRET=<from IAM>
OIDC_PROVIDER_NAME="Meldgrove IAM"
```

An IAM superadmin enables protected recovery before CRM grants admin or
superadmin rights. CRM checks that protection at sign-in and renewal.
Verify the first administrator's exact subject for the CRM client in IAM.
Save a private `mapping.json` with that subject and the approved group names.
Use [Review and apply](#review-and-apply) below.

```json
{
  "policy": {
    "issuer": "https://login.example.org",
    "clientId": "crm",
    "mode": "groups",
    "native": true,
    "claim": "groups",
    "roles": [{ "group": "crm-staff", "role": "member" }],
    "teams": [],
    "maxAgeSeconds": 600
  },
  "bootstrap": {
    "name": "First administrator",
    "email": "admin@example.org",
    "subject": "4982",
    "superadmin": true
  },
  "links": []
}
```

An active person with an approved group gets a CRM account on first sign-in.
The highest matching ordinary role wins, from viewer to member to manager.
Use the team rules below to map groups to existing CRM team IDs. A matching
email or an existing subject assignment blocks automatic creation. Match
existing invitations explicitly during a reviewed mapping. A disabled CRM
account stays disabled.

An administrator role is an explicit CRM assignment. The operator can add
`"superadmin": true` only to the bootstrap account or an existing local
administrator's entry in `links`. Neither role can come from an IAM group.
Both require an active IAM account with access to this client. For a mapping
change, use `cli staff status` to review IDs and subjects, replace
`bootstrap` with entries in `links`, and list any excluded IDs in
`unassigned`. Keep the native flag on the policy and in the environment.
A mismatch closes sign-in. CRM credentials provide no fallback.

CRM checks the signed subject, groups, session ID and access revision with
IAM at login. It checks again on use after `maxAgeSeconds` (60–600 seconds),
including for Hub grants, renewals and the app switcher. A failed check
cannot extend access. Changed groups or revision require a new sign-in.
The absolute browser limit is 12 hours from the passkey verification.
Changes to access, integrations and security settings, full exports and
sensitive privacy actions require verification within five minutes.
Choose **Verify identity**, complete the passkey prompt in the new tab,
then return and retry the action.

**Sign out** ends CRM and asks IAM to sign out the connected apps in this
browser. Other devices keep their sessions. A signed notification for a
person without a browser session ID revokes all that person's CRM sessions
and Hub grants. Independent API and MCP integration keys stay separate.
If IAM is unavailable, CRM can still sign out locally. Shared logout requires
the browser to reach IAM.

### Bundled ZITADEL

On a fresh installation, ZITADEL can handle passkey sign-in while IAM
controls CRM access. Register CRM as a confidential web client in ZITADEL
with the same three addresses above, authorization code flow, S256 PKCE,
`client_secret_post`, RS256 and user information in the ID token. CRM requests
`openid profile email`. Register this client in IAM with its own random
32-byte token (`openssl rand -hex 32`). Keep it separate from the OIDC secret.
Set these values on all CRM processes before applying the first mapping.

```sh
APP_URL=https://crm.example.org
IAM_NATIVE=1
IAM_BUNDLED=1
IAM_ORIGIN=https://iam.example.org
IAM_ZITADEL_TOKEN=<64 lowercase hex characters>
OIDC_ISSUER=https://login.example.org
OIDC_CLIENT_ID=<from ZITADEL>
OIDC_CLIENT_SECRET=<from ZITADEL>
```

Use three distinct HTTPS DNS names without a port, path or trailing slash.
The isolated localhost pilot stays separate. Use the native mapping above
with the ZITADEL issuer, client ID and numeric subject. The staff command
pins the three origins and the client. A mismatch blocks access and policy
changes. Existing installations must keep their original sign-in method.

CRM asks IAM at `/api/v1/bundled/status` to verify the current browser's
passkey session and supply the groups, access revision and recovery status.
The same 12-hour limit and 60–600 second check interval apply. Signed
back-channel logout requires the browser session ID. Personal Hub grants
survive browser logout. A changed access revision blocks those grants,
including token renewal, and requires a new sign-in.

## External provider

Leave `IAM_NATIVE` unset or set it to `0`. The external provider, group
roles, migration and token expiry rules below apply in this mode.

Register a confidential web client with authorization code flow, PKCE
(S256), an HTTPS issuer, signed ID tokens and the redirect URI
`<APP_URL>/api/auth/callback/oidc`. Enable discovery and publish signing
keys. For local development only, loopback HTTP also works. Set the
[provider variables](configuration.md#single-sign-on) in the app, worker
and operator environment and restart them together.

```sh
OIDC_ISSUER=https://id.example.org
OIDC_CLIENT_ID=crm
OIDC_CLIENT_SECRET=<from the provider>
OIDC_PROVIDER_NAME="Example ID"
```

The issuer must match discovery and the token exactly. The client must be
an audience of the token. Account links use the provider's subject (`sub`)
for this client. Email addresses are only a review aid. A matching email,
a valid invitation or an administrator group alone never creates access.

## First administrator with an external provider

Verify the administrator's subject at the provider. Store this mapping
privately as `mapping.json`. Keep the client secret out of it.

```json
{
  "policy": {
    "issuer": "https://id.example.org",
    "clientId": "crm",
    "mode": "groups",
    "claim": "groups",
    "roles": [
      { "group": "crm-admins", "role": "admin" },
      { "group": "crm-staff", "role": "member" }
    ],
    "teams": [],
    "maxAgeSeconds": 600
  },
  "bootstrap": {
    "name": "First administrator",
    "email": "admin@example.org",
    "subject": "4982"
  },
  "links": []
}
```

Check that the provider includes the administrator group in this person's
signed ID token. The operator command cannot check group membership
offline. Bootstrap works only on an empty installation.

- In `groups` mode the configured claim must be an array of strings.
  The highest matching role wins, from viewer through member and manager to
  admin and superadmin. Only explicitly mapped teams count. For example, after creating
  a team, add `{"group":"crm-leads","role":"lead","teamId":"<team UUID>"}`
  to `teams`. A lead also has member access. Archived teams grant nothing.
- If the provider cannot supply usable groups, change `mode` to `local` and
  remove `claim`, `roles` and `teams`. OIDC is still required. Use only the
  roles and team memberships explicitly assigned in CRM. Review those
  assignments before switching modes. Never switch modes to bypass an outage.

## Designate superadmins

An upgrade keeps existing administrators at the same role. Superadmins
can do everything an administrator can. Only superadmins can manage Hub
switching, software updates, email integrations, API keys, webhooks,
HubSpot imports and attendance sources, or read the audit log and record
history. Normal administrators can still manage records, users, teams,
organisation settings, suppressions and attendance reviews.

The server operator designates superadmins in the reviewed mapping.
An invitation or the user editor cannot grant or remove this role.
Ordinary administrators cannot edit superadmin accounts. An expired or
revoked group assignment grants no access. The last verified superadmin
role still protects the account from ordinary administrators until a
successful sign-in establishes a different role or the mapping is replaced.

- In `groups` mode, add a dedicated mapping such as
  `{"group":"crm-superadmins","role":"superadmin"}` to `policy.roles`.
  Verify the signed group claim. An existing admin group alone grants
  admin access.
- In `local` mode, set `"superadmin": true` on `bootstrap` for the first
  account or on an existing admin's entry in `links`. Keep that designation
  in each subsequent mapping that should grant access. Omitting it on the
  next apply removes it. A rollback restores the previous mapping.
  Check `localSuperadmin` in `cli staff status` for current assignments and
  `localSuperadmins` in the plan for the new count. Group assignments depend
  on verified sign-ins and are separate from these local assignments.

Sign in again after applying the policy. Verify the role in the user menu.
To recover access if no superadmin remains, review and apply a corrected
mapping on the server.

## Review and apply

Run the following on the server. With Docker Compose, replace `cli` by
`docker compose run --rm -T migrate cli`. In a development checkout use
`npm run cli --` instead.

```sh
cli staff status
cli staff plan < mapping.json
cli staff apply --review HASH < mapping.json
```

The dry run checks the entire mapping without changing accounts. Review
the user IDs, subjects, group rules, unassigned IDs and inventory counts.
Use the returned review hash in place of `HASH`. A stale review, unknown
user, duplicate assignment or conflicting subject stops the change. Keep
the mapping file with restricted permissions for the next update.

Every apply replaces the full policy, ends CRM sessions, revokes personal
Hub grants and closes outstanding invitations and verification requests.
Record the returned revision. Sign in again, reconnect Hub and check the
expected role, teams and record access. Changes and rollbacks appear in the
security audit log.

## Upgrade, add people or replace the provider

1. Back up the database, files, keys and provider configuration. Rehearse on
   an isolated copy. Schedule a sign-in interruption and stop older CRM
   processes before cutover.
2. Upgrading a populated database preserves the old local password and
   passkey path during migration. Existing sessions and grants stay usable
   until cutover, subject to normal checks. Old OIDC records lack a trusted
   issuer. Plan their reviewed mapping before upgrading, especially for
   installations with passwords disabled. Email linking and
   `OIDC_AUTO_CREATE_USERS` no longer work.
3. For each existing or invited person, verify the CRM ID against the
   provider's subject for this client. Compare `cli staff status` with the
   CRM account IDs in **Administration → Users** and review the inventory counts. Review record ownership, team leads, shares,
   outstanding invitations, personal grants and integration keys. The
   operator can stage a new issuer and client in the CLI environment before
   replacing them in the running deployment.
4. Keep the policy section, remove `bootstrap`, and list every active
   account in `links` or `unassigned`. Keep at least one active
   administrator mapped. An unassigned account cannot sign in. Mapping a
   disabled account leaves it disabled.

   ```json
   {
     "policy": {
       "issuer": "https://id.example.org",
       "clientId": "crm",
       "mode": "local",
       "maxAgeSeconds": 600
     },
     "links": [{ "userId": "262a3841-9ab9-461d-a7a2-d3e1a5847bf4", "subject": "4982" }],
     "unassigned": ["39673ba2-1286-47a5-b79b-dc20a227431a"]
   }
   ```

5. Review and apply. Match the environment to the active policy for every
   process. Verify the same CRM IDs, ownership, local assignments, shares
   and integration keys remain. Verify disabled and unassigned people have
   no access. The old password and passkey records stay for rollback, but
   can no longer be used to sign in.

## Expiry and recovery

With an external provider, sign in again when the ID token expires or `maxAgeSeconds` (60–3600)
elapses since token issuance, whichever happens first. An outage prevents
new sign-ins. Sessions and personal Hub grants cannot use expired directory
data, including during token refresh. A fresh token with a missing group
claim or no matching role immediately ends that person's sessions and
revokes their grants. CRM never substitutes local assignments for a failed
directory check.

If locked out, use the operator command on the server to correct and review
the mapping. To restore the preceding policy, first restore its provider
configuration on all processes. Run `cli staff status`, then
`cli staff rollback --revision UUID` with the **current** revision.
Rollback ends sessions and grants again. It never restores revoked
credentials or reactivates disabled users. Only a migration from a populated
installation can return to the old credential path. A fresh bootstrap has
no preceding policy. Correct its mapping through another reviewed apply.
