# The settings Functions

rauthy's settings kinds, `RauthyPasswordPolicy`, `RauthyClientBranding` and `RauthyUpstreamProvider`, run no engine. funcd sends the objects of
a kind that name an IdentityProvider to the kind's Function, which applies them to rauthy through its binding of the
IdentityProvider. funcd sends them again at each resync, every 10 minutes, so that a change made at rauthy's own API is
put back, and sends an empty list once the last object is deleted, which puts rauthy's default back. For
`RauthyClientBranding`, each resync sends every branded client's logo and theme again and resets funcd's other clients,
which costs little with a few clients.

| Kind | Function | Image |
|---|---|---|
| `RauthyPasswordPolicy` | [`settings/rauthy-settings.mjs`](../settings/rauthy-settings.mjs) | `ghcr.io/pyvvo/funcd-rauthy-settings` |
| `RauthyClientBranding` | [`settings/rauthy-client-branding.mjs`](../settings/rauthy-client-branding.mjs) | `ghcr.io/pyvvo/funcd-rauthy-client-branding` |
| `RauthyUpstreamProvider` | [`settings/rauthy-upstream-provider.mjs`](../settings/rauthy-upstream-provider.mjs) | `ghcr.io/pyvvo/funcd-rauthy-upstream-provider` |

Each Function's contract, the `.contract.yaml` file beside it, is its kind's schema. A release publishes each Function
as its image, which the Addon pins by digest. funcd
[creates the Function](https://github.com/pyvvo/funcd/blob/main/docs/adr/0358-an-add-on-kinds-function-comes-from-an-image-and-its-contract-is-the-kinds-schema.md)
`<identityprovider>-<kind in lower case>`, such as `login-rauthyclientbranding`, once an object of the kind names the
IdentityProvider. An IdentityProvider may name its own Function for a kind in `spec.functions`.

## The API key

The Functions sign in to rauthy with the API key `settings`, which `funcdctl rauthy keys` writes into the Secret that
the IdentityProvider binds, and which rauthy creates at its first start. The password policy's Function needs the right
update of the group Secrets. The branding's Function needs the rights read, update and delete of the group Clients,
and the upstream provider's the rights read, create, update and delete of the group AuthProviders.

rauthy creates the key at its first start only. On an IdentityProvider whose Secret an older `funcdctl rauthy keys`
wrote, an admin adds the groups the key lacks to the key `settings` once, in rauthy's admin UI under API Keys: Clients
with read, update and delete, and AuthProviders with read, create, update and delete. Until then, each branding or
upstream provider reports `EngineRefused` with rauthy's 403.

## How a branding finds its clients

funcd registers its client of an OIDCProvider with one redirect URI per host, `<scheme>://<host>[:<port>]/.auth/callback`.
At each call, the branding's Function lists rauthy's clients and takes as funcd's each client whose redirect URIs are all
such callbacks. It puts each branding's logo and theme on funcd's clients that name the branding's host, and removes
what the branding leaves out. A branding may name an App's `OIDCClient` in `client` instead of a host, which an App's
template does not know: funcd sends that client's ID with the branding, and the Function brands that client. A branding
without `host` or `client` takes rauthy's own client, whose logo and theme rauthy's own pages show. It removes the logo
and the theme of each other client of funcd, and of rauthy's own when no branding takes it, and it never touches
another client that funcd did not register. `client` needs funcd v0.58.0 or later.

The theme keeps funcd's look and derives rauthy's `action` and `accent` colors from `theme.color`. The light theme takes
the color as its action and a shade 8 points darker as its accent. The dark theme takes the color 9 and 16 points
lighter, from a lightness of at least 55%, so that a dark color shows on the dark background. Each theme's button text
is funcd's light or dark text, whichever contrasts more with its action.

## How the upstream providers are kept

While at least one `RauthyUpstreamProvider` names an IdentityProvider, rauthy's upstream providers are exactly the
declared ones. At each call, the Function lists rauthy's providers, deletes each one that no object names, including
one made in rauthy's admin UI, and creates or updates each declared one by its `name`. It reads the endpoints from
rauthy's lookup of the `issuer`, `https://accounts.google.com` for `type: google`, and the client secret from the key
`clientSecretKey` of a Secret that the IdentityProvider binds, so the secret never sits in the object. Deleting the
last object removes every provider. A logo, once put, stays when the object drops it: rauthy offers no way to remove
one.

## Status

| Reason | What it means |
|---|---|
| `ClientNotFound` | No client of funcd names the host, or holds the named OIDCClient's ID, yet. funcd registers it with the OIDCProvider of a host that signs users in, and the next resync applies the branding |
| `ClientNotReady` | The OIDCClient that `client` names is missing or holds no client ID yet; funcd sends the branding again once it does |
| `ClientShared` | Another branding, first by name, sets a client that names this host too: one client serves every host of its OIDCProvider. This branding is applied nowhere |
| `EngineRefused` | rauthy refused a request, such as a PNG under 84 pixels high or an API key without the rights above; the message holds its answer |
| `EngineUnreachable` | funcd did not pass a request to rauthy, or rauthy did not answer, such as while the namespace is held; the message holds funcd's answer |
| `LookupFailed` | rauthy could not read the upstream provider's endpoints from its `issuer`, which it needs to reach; the message holds its answer |
| `SecretMissing` | No Secret that the IdentityProvider binds holds the provider's `clientSecretKey` |
