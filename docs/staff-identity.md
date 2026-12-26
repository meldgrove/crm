# Staff sign-in and migration

Each installation uses one OpenID Connect (OIDC) provider. Choose Meldgrove IAM
passkeys or an external provider. Upgrades preserve the current provider.
For shared sign-in with IAM and Hub, see [bundled ZITADEL](#bundled-zitadel).
Staff sign-in stays closed until the operator maps an administrator.
Public pages, public forms and integration keys do not use staff sign-in.

Opening a protected page without a local session checks the shared
login once. With an active login and access to CRM, the requested
page opens directly. Otherwise sign in or check the error shown.
The app switcher, bookmarks and direct links work the same way.

For Keycloak or another external provider, register `<APP_URL>/` as
the exact post-logout redirect URI, including the final slash. **Sign
out** ends the app session and sends this browser to the provider's
end-session endpoint on the issuer origin. If the app cannot start
shared sign-out, including for sessions created before the upgrade,
sign out at the provider too. Other apps can keep their own sessions
until notified or until those sessions expire. **Sign out everywhere**
ends all CRM sessions and the shared login in the current browser.
Other devices can still have their own provider logins.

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

Follow the [IAM installer and release requirements](https://github.com/meldgrove/iam/blob/main/docs/bundled.md).
IAM registers the CRM client. Use the private `state/clients/crm.env` file
from that installation for all CRM processes. Keep independent database,
encryption and session secrets. Keep the IAM token separate from the OIDC
client secret. The generated settings look like this.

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
The staff policy pins the three origins and the client. A mismatch blocks
access and ordinary policy changes. Use a fresh database or [transfer an
external CRM on a copy](#transfer-an-external-crm). Never change the issuer
on a running CRM. The isolated localhost pilot stays separate.

CRM asks IAM at `/api/v1/bundled/status` to verify the current browser's
passkey session and supply the groups, access revision and recovery status.
The same 12-hour limit and 60–600 second check interval apply. Signed
back-channel logout requires the browser session ID. Personal Hub grants
survive browser logout. A changed access revision blocks those grants,
including token renewal, and requires a new sign-in.

While IAM gives no answer, nobody gets access on an old check, but background
work that can wait does so: scheduled mailings and HubSpot imports try again
for up to 24 hours, and a Hub connection stays (token renewal returns 503).
The same 24 hours apply to mailings and imports of a person who has to sign in
again. When IAM refuses the person, the work fails and the connection ends at
once.

#### First bundled superadmin

For guided setup on an empty CRM, use
`sudo ./meldgrove install crm --bundled /private/crm.env` with the
private file generated by IAM. Set up HTTPS, approve CRM in IAM for the
first administrator and run `sudo ./meldgrove first-admin crm`. Verify
the issuer, CRM address and numeric subject before confirming. Sign in
and check the role. The following manual commands make the same assignment.

On an empty, migrated CRM, verify the person's numeric subject in IAM,
approve CRM access and check protected recovery. Keep the name, email and
subject in a private `first.json` file. Email is only for the CRM profile.

```json
{ "name": "First administrator", "email": "admin@example.org", "subject": "4982" }
```

Use `docker compose run --rm -T migrate cli` for `cli` below. Check the
subject, login, IAM and CRM addresses, client and group rules in the
first command's output. Supply its `review` hash to the second command.

```sh
cli staff bundle-first < first.json
cli staff bundle-first --review HASH < first.json
```

Sign in and verify the superadmin role. For ordinary staff, approve CRM in
IAM with `crm-viewers`, `crm-staff` or `crm-managers` for viewer, member
or manager access. Use [reviewed mappings](#review-and-apply) to change
the policy or assign more administrators. The CLI adds `bundled` from the
environment, so omit that property from mapping input.

#### Transfer an external CRM

This one-way transfer supports an external OIDC policy in `local` or
`groups` mode. Rehearse on an isolated copy. The CRM operator command
needs HTTPS access to the target IAM. Keep other integrations and jobs off.

1. Independently verify account owners and current access at the old
   provider. In groups mode CRM uses the last signed-in role and team
   memberships for review. These can be stale. Have staff sign in again
   before the final backup if a record is missing or out of date. Resolve
   differences first. At least one active superadmin must transfer.
2. Pause updates and all traffic, stop writers and preserve the original
   settings, keys, files and database together. Restore to a separate
   database. Keep `ENCRYPTION_KEY`, replace `AUTH_SECRET` and use the new
   CRM client file on the copy. Migrate its schema and keep web and worker
   stopped. Close other database clients. Keep the working files private.
3. Run `cli staff bundle-inventory > review.json`. Verify the source
   revision and policy, target settings, and each ID, old subject, role and
   team. Check each owner independently in IAM. Never link by email.
   For each person to transfer, set `to` to the new numeric subject as a
   string. Approve CRM in IAM with exactly the listed `groups`, even if
   empty. The generated team group names include the CRM team ID and role.
   IAM accepts up to 50 groups per person for CRM.
   Administrator privileges stay explicit in CRM.
4. Leave `to` as `null` for every unassigned person. Disabled accounts,
   missing links and group accounts without a verified role and memberships
   must stay unassigned. Set `reviewed` to `true` on every row. Change
   nothing else. The CLI accepts up to 512 KiB on stdin.
5. Check the counts and unassigned IDs from `cli staff bundle < review.json`.
   Apply with `cli staff bundle --review HASH < review.json`. Both commands
   check IAM approval and protected administrator recovery. Changes to
   the mapping, target, recorded permissions or approvals require a new
   review. A quiet database alone cannot prove it is a copy.
6. Verify fresh sign-ins, team and record access, superadmin permissions,
   denial of old sessions and withdrawal before admitting traffic. CRM
   retains account IDs, ownership and history. It ends sessions and personal
   Hub grants, clears outstanding invitations and verifications and removes
   app switcher pairings. [Reconnect Hub](app-switching.md) and renew
   consent. Review independent API keys separately.

For rollback, isolate the copy and restore the frozen installation with
its original settings. Reconcile any changes and access withdrawals before
reopening traffic. `cli staff rollback` cannot reverse a transfer.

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

After the first administrator signs in, an administrator can link a new
colleague when [inviting them](users-and-access.md#inviting-people). This
adds one link to the current external policy. The CRM checks its revision
and rejects subjects already assigned under that issuer, including earlier
revisions. Changes to existing links still require the operator.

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

Sign in again after applying the policy. Open **Administration** from the
user menu and check that **Audit log** appears in the sidebar. Only
superadmins see this link.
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

Before replacing a policy, check `cli staff status` for current subjects,
including links added through invitations. Store this output privately.
Include everyone who should retain access in the new mapping. Verify
subjects again if the provider or client changes.

Every `cli staff apply` replaces the full policy, ends CRM sessions, revokes personal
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
