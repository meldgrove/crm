# Staff sign-in and migration

New installations require OpenID Connect (OIDC). Staff sign-in stays closed
until the operator maps an administrator. Public pages, public forms and
integration keys do not use staff sign-in.

## Provider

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

## First administrator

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
  admin. Only explicitly mapped teams count. For example, after creating
  a team, add `{"group":"crm-leads","role":"lead","teamId":"<team UUID>"}`
  to `teams`. A lead also has member access. Archived teams grant nothing.
- If the provider cannot supply usable groups, change `mode` to `local` and
  remove `claim`, `roles` and `teams`. OIDC is still required. Use only the
  roles and team memberships explicitly assigned in CRM. Review those
  assignments before switching modes. Never switch modes to bypass an outage.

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

Sign in again when the ID token expires or `maxAgeSeconds` (60–3600)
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
