# Switch between Hub and CRM

When an arrow appears beside the app name in the sidebar, select the
icon or name to see available apps. The checked app goes home in the
current tab. Another app opens in a new tab. Older versions have a
separate switcher button beside the home link.

Each direction has its own approval. Switching works with contact
lookup and AI access turned off.

## Set up the pair

Set the two exact HTTPS origins on the servers. For example, use the
following values, without paths, trailing slashes or credentials.

| App | `APP_URL`                 | Other installation                   |
| --- | ------------------------- | ------------------------------------ |
| Hub | `https://hub.example.org` | `CRM_ORIGIN=https://crm.example.org` |
| CRM | `https://crm.example.org` | `HUB_ORIGIN=https://hub.example.org` |

Both servers need to reach each other's `POST /api/v1/hooks/switcher`.
Allow the `X-Meldgrove-Origin` and `X-Meldgrove-Destination` headers.
Keep request and response bodies, redirect URLs and query parameters out
of proxy logs. Restart each app after changing its environment. With no
peer configured the sidebar keeps its usual home link.

## Link the two open sessions

1. In Hub, open **My settings → Switch apps**. Choose **Link CRM**.
2. Sign in to CRM if needed. Check the displayed account and Hub address.
   Choose **Allow access check** only for a request just started in Hub.
   The browser returns to Hub. CRM now appears in the app switcher.
3. For the other direction, start in CRM under **Account settings →
   Security → Switch apps**. Choose **Link Hub** and review the request
   in Hub.

On a phone, open the sidebar first. With a keyboard, press Enter to open
the menu and Escape to return focus to its button.

**Remove app links** in either app stops the checks for that session in
both directions. If the other server is offline, the local app still
forgets its credential and refuses further checks. Remove any remaining
link from the other app's settings when it is back. This does not change
data permissions, connected accounts or AI approvals.

## What the check means

Each approval lasts at most eight hours. Both sign-ins must remain valid.
The destination rechecks its own rules, including local deactivation and
the freshness of directory access. The menu refreshes when the page
regains focus and every 30 seconds while connected. Unavailable or denied
destinations disappear. The shortcut itself contains only the approved
origin. Opening it still requires access to the destination.

The linking request expires after ten minutes. A one-time code in the
return fragment is bound to the initiating session by a random state and
an S256 verifier. The servers exchange that code within 90 seconds.
The caller encrypts its credential and the issuer stores only a digest.
A check returns yes or no, without names, email, roles, groups or records.
Signing out removes that session's grants. Start again in settings after
a timeout, a changed account or a sign-out.
