# rauthy

[rauthy](https://github.com/sebadob/rauthy) as a funcd add-on: an OpenID Connect provider, run from the image that
[pyvvo/funcd-rauthy](https://github.com/pyvvo/funcd-rauthy) builds with funcd's look. The add-on adds the kind
`IdentityProvider`: funcd runs one rauthy per object, serves it at the object's host under `/auth/v1` and copies its
data into the namespace's backups. funcd signs an App's users in through it.

With the add-on [registered](#register-the-add-on), these commands declare an identity provider and print its URLs:

```sh
funcdctl rauthy keys --admin-email admin@example.com -n default
funcdctl apply -f examples/identityprovider.yaml
funcdctl rauthy urls login -n default
```

## Register the add-on

The server's `addons.registries` must list `ghcr.io`. An admin applies [`addon.yaml`](app/addon.yaml) from a release:

```sh
curl -fsSL https://github.com/pyvvo/funcd-addons/releases/download/v0.14.0/rauthy.yaml | funcdctl apply -f -
```

The Addon ships one runtime, `rauthy`, whose workload is `Engine`, and sets these rauthy settings:

| Setting | Why |
|---|---|
| `ENABLE_DYN_CLIENT_REG=true`, `DYN_CLIENT_SECRET_AUTO_ROTATE=false` | funcd registers clients (RFC 7591) and keeps their registration token valid across updates |
| `DYN_CLIENT_RATE_LIMIT_REG=1s` | funcd registers every client from one address; only funcd reaches the registration path |
| `DYN_CLIENT_CLEANUP=90d`, `DYN_CLIENT_CLEANUP_INACTIVE_THRESHOLD=90d` | rauthy deletes a client unused for 90 days; funcd registers it again when it is gone |
| `PROXY_MODE`, `TRUSTED_PROXIES` | With `https`, rauthy sits behind funcd's edge, the only caller that reaches its port |
| `HQL_BACKUP_CRON` | A copy every 15 minutes for the backups |

## Declare an identity provider

[`funcdctl rauthy keys`](docs/plugin.md#funcdctl-rauthy-keys) applies the Secret that an IdentityProvider binds:
rauthy's cluster and encryption keys, and a first admin. It prints the admin's password once and stores only its
argon2id hash.

| `spec.config` | What |
|---|---|
| `publicHost` | The host callers reach rauthy at, with its port when it is not the scheme's own |
| `rpId` | The passkey relying party: `publicHost` without its port |
| `https` | `true` when callers reach the edge over https: rauthy then issues https URLs, sets secure cookies, and reads the caller's address from the edge's `X-Forwarded-For` |

The edge serves the object at its `ingress.host`. `deletion: delete` removes its data with it, and the default,
`retain`, keeps the data for a new object of the same name.

## Sign users in

An [`OIDCProvider`](examples/oidcprovider.yaml) with `client.registration` has funcd register the edge's client at
rauthy. Its `addon` names the IdentityProvider, so funcd reaches rauthy at rauthy's own address: the edge never serves
the registration path, `/auth/v1/clients_dyn`. Its `issuer` is rauthy's, with the trailing slash that
`funcdctl rauthy urls` prints, such as `https://login.example.com/auth/v1/`.

A Route, a workload's address or a namespace with `auth.mode: oidc` and `auth.provider: <name>` then signs its callers
in. The code behind it reads who they are from the `X-Funcd-Principal` headers.

A sign-out in one App, on rauthy's account page or by an admin [ends the session in every App](docs/sign-out.md).

## Set the password policy

The settings kind `RauthyPasswordPolicy` holds the password policy of one IdentityProvider, which its `provider`
names. It runs no engine. funcd sends each IdentityProvider's policy to the settings Function, which puts it into
rauthy through its binding, and sends it again at each resync, so a policy changed at rauthy's own API is put back.
Deleting the object puts rauthy's default back. A provider holds one policy, and `lengthMin` may not exceed
`lengthMax`.

```sh
funcdctl apply -f examples/passwordpolicy.yaml
funcdctl get rauthypasswordpolicys -n default
```

[The settings Functions](docs/settings.md) page describes the Function that applies it and the API key it signs in
with.

## Brand a client's sign-in page

The settings kind `RauthyClientBranding` sets the logo and the main color that rauthy's sign-in page shows for the
clients that funcd registered for one host: the logo takes the place of funcd's at the top left of the page. A branding
names the IdentityProvider in `provider` and the host, in lower case without a port, in `host`, and sets a `logo`, a
`theme` or both:

| `spec.config` | What |
|---|---|
| `logo` | `mediaType` (`image/svg+xml`, `image/png` or `image/jpeg`) and `data`, the image in base64, at most 64 KiB. A PNG or a JPEG is at least 84 pixels high |
| `theme` | `color`, as `#rrggbb`: rauthy's buttons take it, lighter in the dark theme, and the other colors stay funcd's |

```sh
funcdctl apply -f examples/clientbranding.yaml
funcdctl get rauthyclientbrandings -n default
```

Deleting the branding puts rauthy's default back. A namespace holds one branding per host. The hosts of one
OIDCProvider share its client, which only the first of their brandings by name sets: the others report `ClientShared`.

A branding without `host` is the namespace's look: the namespace's admin applies it, and an App's template declares only
its host's branding. It brands the IdentityProvider's own pages, those that rauthy shows for no client: password reset,
a new password, registration, account and the logout confirmation, and its logo goes in rauthy's emails when it is a PNG
or a JPEG, since mail clients do not show SVG. One such branding per IdentityProvider takes effect, the first by name.
Without one, those pages and the emails keep funcd's look, as does the sign-in page of a client without a branding.
An IdentityProvider created before this kind first needs [rights on its API key](docs/settings.md#the-api-key).

## Sign in with Google

The settings kind `RauthyUpstreamProvider` declares an upstream provider of rauthy, such as Google or any OpenID
Connect provider, whose button rauthy's sign-in page shows ([example](examples/upstream-provider.yaml)). The client
secret stays in a Secret that the IdentityProvider binds, named by `clientSecretKey`. Once one names an
IdentityProvider, its providers are exactly the declared ones: [the settings Functions](docs/settings.md) page says how.

## Back up and restore

rauthy writes a copy of its data every 15 minutes, and a BackupSchedule with `scope.addons` copies
the newest one. A Restore of an IdentityProvider is in place only: funcd restarts rauthy with the copy, then again
without it, and holds the namespace meanwhile.

## Run it under funcdctl dev

`funcdctl dev` runs rauthy on the local Docker or containerd. Set `https: false`, and sign users in only on `localhost`
or `127.0.0.1` hosts: rauthy accepts an http callback on a loopback host only.

## The plugin

[`funcdctl-rauthy`](docs/plugin.md) is a [funcdctl plugin](https://github.com/pyvvo/funcd/tree/main/docs/guide/develop/tools/funcdctl/plugins.md).
Each release attaches it for Linux and macOS. Put it on PATH, or build it:

```sh
go install github.com/pyvvo/funcd-addons/rauthy/plugin/funcdctl-rauthy@latest
```

## In an App

[`app/`](app/) is an App template that carries the Addon. An admin's `funcdctl app deploy` registers or updates the
Addon, then deploys an App that holds an IdentityProvider `<app>-login`. A developer's deploy needs the kind
registered already. The values are `host`, `https`, `keys`, the Secret that `funcdctl rauthy keys` writes, and
`publicHost`, the host that callers reach rauthy at, which defaults to empty, meaning `host`:

```sh
funcdctl push --template app <registry>/rauthy:0.2.0
funcdctl app deploy <registry>/rauthy:0.2.0 -f values.yaml --name web-auth
```

An App brands its sign-in page with an entry of its `addons` section:

```yaml
addons:
  - name: ${{ app.name + "-branding" }}
    kind: RauthyClientBranding
    config:
      provider: login
      host: ${{ values.host }}
      theme:
        color: "#0b7285"
```
