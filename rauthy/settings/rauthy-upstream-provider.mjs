// The Function of rauthy's settings kind RauthyUpstreamProvider (funcd ADR-0341, ADR-0358): funcd creates it from its
// image for each IdentityProvider that a provider names and sends it that IdentityProvider's providers. Through its
// binding of the IdentityProvider (funcd ADR-0338), it makes rauthy's upstream providers exactly the declared ones: it
// creates or updates each by its name, with the endpoints that rauthy's lookup reads from its issuer, and deletes every
// other, so a provider made in rauthy's admin UI goes at the next call. The client secret is read from the key of a
// Secret that the IdentityProvider binds, never from the object. It keeps no state: each call applies the whole list.
// It signs in with the API key settings, which needs the rights read, create, update and delete of the group
// AuthProviders.

const GOOGLE = 'https://accounts.google.com';

// send sends one request to the rauthy bound as alias, and answers its response, or why it failed.
const send = async (ctx, alias, auth, method, path, init = {}) => {
  let res;
  try {
    res = await ctx.addon.fetch(alias, path, { ...init, method, headers: { ...init.headers, Authorization: auth } });
  } catch (err) {
    return { failed: { reason: 'EngineUnreachable', message: String(err?.message ?? err) } };
  }
  if (res.ok) return { res };
  const text = (await res.text()).slice(0, 300);
  return { failed: { reason: 'EngineRefused', message: `rauthy answered ${res.status} to ${method} ${path}: ${text}` } };
};

const json = (body) => ({ body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

// request is the ProviderRequest of config, from the endpoints of the issuer's lookup and the client secret.
const request = (config, found, secret) => ({
  name: config.name,
  typ: config.type,
  enabled: true,
  issuer: found.issuer,
  authorization_endpoint: found.authorization_endpoint,
  token_endpoint: found.token_endpoint,
  userinfo_endpoint: found.userinfo_endpoint,
  jwks_endpoint: found.jwks_endpoint ?? null,
  use_pkce: found.use_pkce,
  client_secret_basic: found.client_secret_basic,
  client_secret_post: found.client_secret_post,
  auto_onboarding: config.autoOnboarding ?? false,
  auto_link: false,
  client_id: config.clientId,
  client_secret: secret,
  scope: config.scopes ?? found.scope,
  admin_claim_path: null,
  admin_claim_value: null,
  mfa_claim_path: null,
  mfa_claim_value: null,
});

// apply creates or updates one provider and puts its logo; it answers why it failed, or null.
const apply = async (ctx, rauthy, existing, config) => {
  const secret = await ctx.secret.get(config.clientSecretKey);
  if (!secret) {
    return { reason: 'SecretMissing', message: `no Secret that the IdentityProvider binds holds ${config.clientSecretKey}` };
  }
  const issuer = config.issuer ?? (config.type === 'google' ? GOOGLE : undefined);
  const lookup = await rauthy('POST', '/auth/v1/providers/lookup', json({ issuer }));
  if (lookup.failed) return { ...lookup.failed, reason: 'LookupFailed' };
  const body = request(config, await lookup.res.json(), secret);
  const sent = existing
    ? await rauthy('PUT', `/auth/v1/providers/${encodeURIComponent(existing.id)}`, json(body))
    : await rauthy('POST', '/auth/v1/providers/create', json(body));
  if (sent.failed) return sent.failed;
  if (!config.logo) return null;
  const id = existing?.id ?? (await sent.res.json()).id;
  const form = new FormData();
  form.append('logo', new Blob([Buffer.from(config.logo.data, 'base64')], { type: config.logo.mediaType }));
  const logo = await rauthy('PUT', `/auth/v1/providers/${encodeURIComponent(id)}/img`, { body: form });
  return logo.failed ?? null;
};

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export const handle = async (ctx, event) => {
  const { target, objects } = event.data;
  const auth = `API-Key settings$${await ctx.secret.get('BOOTSTRAP_API_KEY_SECRET')}`;
  const rauthy = (method, path, init) => send(ctx, target.alias, auth, method, path, init);
  // answer answers every object with one failure, or ok; an empty list that is not applied throws, so funcd calls again.
  const answer = (failure) => {
    if (failure && objects.length === 0) throw new Error(`rauthy's upstream providers are not removed: ${failure.message}`);
    return { results: objects.map((o) => ({ name: o.name, ok: !failure, ...failure })) };
  };

  const listed = await rauthy('POST', '/auth/v1/providers');
  if (listed.failed) return answer(listed.failed);
  const providers = await listed.res.json().catch(() => null);
  if (!Array.isArray(providers)) return answer({ reason: 'EngineRefused', message: "rauthy's provider list is no JSON array" });

  const declared = new Set(objects.map((o) => o.config.name));
  for (const p of providers.filter((p) => !declared.has(p.name))) {
    const gone = await rauthy('DELETE', `/auth/v1/providers/${encodeURIComponent(p.id)}`);
    if (gone.failed) return answer(gone.failed);
  }
  if (objects.length === 0) return answer(null);

  const results = [];
  for (const o of [...objects].sort(byName)) {
    const failed = await apply(
      ctx,
      rauthy,
      providers.find((p) => p.name === o.config.name),
      o.config,
    );
    results.push({ name: o.name, ok: !failed, ...failed });
  }
  return { results };
};
