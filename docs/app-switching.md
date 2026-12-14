# Switch between Meldgrove apps

Set `HUB_ORIGIN` to the exact HTTPS origin of Hub, for example
`https://hub.example.invalid`. In Hub set `CRM_ORIGIN` to the
HTTPS origin of CRM. Use different origins without paths or trailing
slashes. Restart both apps. Keep request and response bodies out of
logs. Both servers must reach `POST /api/v1/hooks/switcher` on the other.

The same account must be an explicitly assigned superadmin in both apps.
Both clients must receive the same OpenID Connect issuer and subject.
In **Administration → Settings**, find **App switcher**, verify the Hub address
and choose **Create connection code**. Within ten minutes, enter the
code in **Hub → Administration → App switcher** for this installation.

The sidebar shows the short app name even in administration. Open the
name to switch apps. The checked app goes home in the
current tab. Another app opens in a new tab. Older frames have a
separate switcher button. On a phone, open the sidebar first.

The menu includes only apps that confirm current access for that person.
The servers share the issuer and subject for this check. Each destination
still checks sign-in and access. An unavailable app stays hidden.
Switching grants no access to records or AI clients. Personal session
links are no longer used.

Signing out leaves the connection in place. If a previously verified
external `groups` claim expires, a Hub using the same Keycloak directory
can check access for the shortcut. CRM requires an active account with
a reviewed mapping. It sends Hub keyed hashes of the full group paths
in the role rules for this identity. Hub checks for an enabled account
and an exact direct membership. A revoked mapping or a failed check
hides the shortcut. This never renews CRM sign-in, roles or grants.

A superadmin can disconnect from either app. If a server is offline,
disconnect its remaining entry before reconnecting. For more detail see
[Hub's setup guide](https://github.com/meldgrove/hub/blob/main/docs/app-switching.md).
