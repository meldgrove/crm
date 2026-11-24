# Coolify

This guide is for the person who runs the CRM on
[Coolify](https://coolify.io) instead of on a Linux server of its own.
Coolify uses `compose.coolify.yaml`: the services of `compose.yaml`, without
a host port, pulling the images at every deploy, and with an `updater` that
calls Coolify's deploy link. Requirements, the reverse proxy's duties,
processes and scaling, health checks, single sign-on, backups and logs are
the same as on a server: see [Deployment](deployment.md). Every environment
variable is described in [Configuration](configuration.md).

## Setup

1. **Database:** create a PostgreSQL resource (16 or later) and copy its
   internal URL.
2. **Application:** create a Docker Compose resource from the repository
   `https://github.com/meldgrove/crm`, branch `stable`, Docker Compose
   location `/compose.coolify.yaml`. While the repository is private,
   Coolify needs a deploy key for it, and the server needs
   `docker login ghcr.io` for the image (see
   [What runs](deployment.md#what-runs)). Under Advanced, set Auto deploy to
   "Manual deployments only", so that only releases deploy, and turn on
   "Connect To Predefined Network", so that the app reaches the database.
3. **Domain:** assign the domain, such as `https://crm.example.org`, to
   `app`, port 3000, and a second one if you use a
   [separate address for public pages](deployment.md#a-separate-address-for-public-pages).
   Coolify's proxy must do what
   [Reverse proxy and HTTPS](deployment.md#reverse-proxy-and-https) lists.
4. **Environment variables** of the resource: `CRM_VERSION` (a series such
   as `0.1`, or `preview`; see [Automatic updates](#automatic-updates)),
   `APP_URL` (the domain), `DATABASE_URL` (the database's internal URL),
   `AUTH_SECRET` and `ENCRYPTION_KEY`, and `DEFAULT_TIME_ZONE`. Generate `AUTH_SECRET` and `ENCRYPTION_KEY` as
   described in
   [Configuration](configuration.md#generating-auth_secret-and-encryption_key)
   and keep a copy of both in a safe place: you need them to restore a
   backup. Also recommended: `UPDATER_TOKEN`, from `openssl rand -hex 32`
   ([Protect the update service](#protect-the-update-service)).
5. **Deploy**, then **create the first administrator right away.** Open
   `APP_URL`: the CRM shows **Set up your CRM** until the first account
   exists. Enter the organization name, your name, email address and a
   password. Until this is done, anyone who reaches the address can create
   the administrator account. Set `SETUP_TOKEN` in the environment variables
   to make the setup ask for that value, or do it before you announce the
   address.
6. **Set up email** under **Administration → Email accounts**, or
   [in a terminal](#settings-in-a-terminal), so that people can be invited.
   Then continue with the [Administration guide](admin-guide.md): people,
   pipelines and settings.
7. **Automatic updates:** set them up as [below](#automatic-updates).

## Settings in a terminal

The [operator command](deployment.md#settings-from-the-command-line) sets the
settings pages without a browser. Open a terminal of the container `app` in
Coolify:

```sh
cli settings list
cli settings apply system-email
```

`apply` asks for the JSON body: paste it (it is not shown), then press
Ctrl-D. Don't type a secret into the command line, where the shell keeps it
in its history.

Variables of earlier versions (`SMTP_URL`, `MAIL_FROM`) are copied into the
database at the first start; delete them from the environment variables
afterwards
([Configuration](configuration.md#smtp_url-and-mail_from-of-earlier-versions)).

## Upgrades

1. Read the release notes of every
   [release](https://github.com/meldgrove/crm/releases) since yours for steps
   that need your attention.
2. Make a backup ([Backups and restore](deployment.md#backups-and-restore)).
3. Take the steps, then change `CRM_VERSION` in the resource's environment
   variables and redeploy. Coolify reads `compose.coolify.yaml` from
   `stable`, which is at the newest release.

## Backups

For [Meldgrove Backups](deployment.md#backups-and-restore), set `BACKUP_URL` and
`BACKUP_TOKEN` (from the app's source in Backups) in the resource's
environment variables and redeploy. Each deploy pulls the backup agent's
image.

## Automatic updates

Coolify pulls the images whenever it deploys. The tag in `CRM_VERSION`
decides what installs, so the channel setting in the CRM is locked:

- a series such as `0.2` (from 1.0.0 the major version, such as `1`):
  every release of that series. A release with upgrade steps starts the next
  series; moving to it is an [upgrade](#upgrades) by hand;
- `latest`: every release. A release with upgrade steps then installs
  before anyone has taken them; watch the releases on GitHub (Watch →
  Custom → Releases) and take the steps right away;
- `preview`: the Preview channel.

Schedule backups first: migrations run without anyone watching. While the
image is private, also set `UPDATE_REGISTRY_USERNAME` and
`UPDATE_REGISTRY_PASSWORD` (a GitHub user and a token with
`read:packages`), so that the updater can read the image tags.

1. Under Settings > Advanced, turn on API Access if it is off.
2. Under Keys & Tokens > API Tokens, create a token with only the `deploy`
   permission; clear `read`. Coolify shows it only once.
3. In the CRM resource, select Webhooks and copy Deploy Webhook.
4. In the resource's environment variables, set `UPDATE_DEPLOY_HOOK_URL` to
   the webhook and `UPDATE_DEPLOY_HOOK_TOKEN` to the token, then redeploy.

The `updater` log then names the tag it watches. `UPDATE_COOLDOWN` and
`UPDATE_WINDOW` work as on a server
([Automatic updates](deployment.md#automatic-updates)).

### Protect the update service

Recommended, not required: without it, everything works as before. With
`UPDATER_TOKEN` set, the updater takes only requests that carry this token,
and the CRM sends it. Without it, the updater takes requests from anything on
the CRM's Docker network. **Administration → Settings → Updates** warns
while the token is missing (updater 0.2.4 and later).

1. Make sure that `CRM_VERSION` gives the release that brings
   `UPDATER_TOKEN` or a newer one: a series or `latest` that contains it, or
   `preview`. Coolify reads `compose.coolify.yaml` from `stable`, so the
   updater asks for the token at once, and an older CRM sends none: its
   update button would stop working. If `CRM_VERSION` names an older series
   or version, [upgrade](#upgrades) first.
2. In the resource's environment variables, set `UPDATER_TOKEN` to the
   output of `openssl rand -hex 32`, then redeploy. Each deploy pulls the
   CRM and the newest updater 0.2.

The warning in the settings then goes away.
