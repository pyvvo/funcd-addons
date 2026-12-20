// rauthy's upstream provider Function with a stand-in for ctx.addon and ctx.secret (funcd ADR-0338): a rauthy that keeps
// its providers, answers the lookup of an issuer, and records each request.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { handle } from './rauthy-upstream-provider.mjs';

const GOOGLE = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
  jwks_endpoint: 'https://www.googleapis.com/oauth2/v3/certs',
  scope: 'openid email profile',
  use_pkce: true,
  client_secret_basic: true,
  client_secret_post: false,
};

const rauthy = ({ providers = [], secrets = {}, refuse = null } = {}) => {
  const requests = [];
  let next = 1;
  const state = { providers: providers.map((p) => ({ ...p })) };
  const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
  return {
    requests,
    state,
    secret: {
      get: async (key) => ({ BOOTSTRAP_API_KEY_SECRET: 'api-key', ...secrets })[key],
    },
    addon: {
      async fetch(alias, path, init) {
        const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
        requests.push({ alias, path, method: init.method, auth: init.headers.Authorization, body });
        if (refuse && refuse(init.method, path)) return reply(400, { error: 'refused' });
        if (path === '/auth/v1/providers' && init.method === 'POST') return reply(200, state.providers);
        if (path === '/auth/v1/providers/lookup') return reply(200, GOOGLE);
        if (path === '/auth/v1/providers/create') {
          const p = { ...body, id: `p${next++}` };
          state.providers.push(p);
          return reply(200, p);
        }
        const id = decodeURIComponent(path.split('/')[4] ?? '');
        if (init.method === 'DELETE') {
          state.providers = state.providers.filter((p) => p.id !== id);
          return reply(200);
        }
        if (path.endsWith('/img')) return reply(200);
        if (init.method === 'PUT') {
          state.providers = state.providers.map((p) => (p.id === id ? { ...body, id } : p));
          return reply(200, { ...body, id });
        }
        return reply(404, { error: 'no such route' });
      },
    },
  };
};

const call = (ctx, objects) =>
  handle(ctx, {
    data: { kind: 'RauthyUpstreamProvider', cause: 'change', target: { kind: 'IdentityProvider', name: 'login', alias: 'self' }, objects },
  });

const google = {
  name: 'google',
  uid: '1d2c',
  generation: 1,
  config: { provider: 'login', type: 'google', name: 'Google', clientId: 'app.apps.googleusercontent.com', clientSecretKey: 'GOOGLE_CLIENT_SECRET' },
};

test('a declared provider is created with the endpoints of its issuer and the secret of its key', async () => {
  const ctx = rauthy({ secrets: { GOOGLE_CLIENT_SECRET: 's3cret' } });
  assert.deepEqual(await call(ctx, [google]), { results: [{ name: 'google', ok: true }] });
  const lookup = ctx.requests.find((r) => r.path === '/auth/v1/providers/lookup');
  assert.deepEqual(lookup.body, { issuer: 'https://accounts.google.com' });
  const create = ctx.requests.find((r) => r.path === '/auth/v1/providers/create');
  assert.equal(create.auth, 'API-Key settings$api-key');
  assert.equal(create.body.name, 'Google');
  assert.equal(create.body.typ, 'google');
  assert.equal(create.body.client_id, 'app.apps.googleusercontent.com');
  assert.equal(create.body.client_secret, 's3cret');
  assert.equal(create.body.token_endpoint, GOOGLE.token_endpoint);
  assert.equal(create.body.scope, 'openid email profile');
  assert.equal(create.body.auto_onboarding, false);
});

test('a provider of the same name is updated, and its logo put', async () => {
  const ctx = rauthy({ providers: [{ id: 'p9', name: 'Google' }], secrets: { GOOGLE_CLIENT_SECRET: 's3cret' } });
  const logo = { mediaType: 'image/png', data: Buffer.from('png').toString('base64') };
  const withLogo = { ...google, config: { ...google.config, scopes: 'openid email', autoOnboarding: true, logo } };
  assert.deepEqual(await call(ctx, [withLogo]), { results: [{ name: 'google', ok: true }] });
  const put = ctx.requests.find((r) => r.method === 'PUT' && r.path === '/auth/v1/providers/p9');
  assert.equal(put.body.scope, 'openid email');
  assert.equal(put.body.auto_onboarding, true);
  assert.ok(ctx.requests.some((r) => r.method === 'PUT' && r.path === '/auth/v1/providers/p9/img'));
  assert.ok(!ctx.requests.some((r) => r.path === '/auth/v1/providers/create'));
});

test('a provider that no object declares is deleted, and an empty list deletes them all', async () => {
  const ctx = rauthy({ providers: [{ id: 'p1', name: 'Made in the UI' }, { id: 'p2', name: 'Google' }], secrets: { GOOGLE_CLIENT_SECRET: 's' } });
  await call(ctx, [google]);
  assert.deepEqual(ctx.state.providers.map((p) => p.name), ['Google']);
  assert.deepEqual(await call(ctx, []), { results: [] });
  assert.deepEqual(ctx.state.providers, []);
});

test('a missing secret fails its object only, and a refusal of rauthy is reported', async () => {
  const ctx = rauthy({ refuse: (method, path) => method === 'POST' && path === '/auth/v1/providers/create' });
  const other = { ...google, name: 'corp', config: { ...google.config, type: 'oidc', name: 'Corp', issuer: 'https://id.corp.example', clientSecretKey: 'CORP_SECRET' } };
  const { results } = await call({ ...ctx, secret: { get: async (k) => ({ BOOTSTRAP_API_KEY_SECRET: 'k', CORP_SECRET: 'c' })[k] } }, [google, other]);
  assert.deepEqual(results[0], { name: 'corp', ok: false, reason: 'EngineRefused', message: results[0].message });
  assert.match(results[0].message, /rauthy answered 400 to POST \/auth\/v1\/providers\/create/);
  assert.deepEqual(results[1], { name: 'google', ok: false, reason: 'SecretMissing', message: 'no Secret that the IdentityProvider binds holds GOOGLE_CLIENT_SECRET' });
});

test('an empty list that rauthy refuses to apply throws, so funcd calls again', async () => {
  const ctx = rauthy({ providers: [{ id: 'p1', name: 'Google' }], refuse: (method) => method === 'DELETE' });
  await assert.rejects(call(ctx, []), /rauthy's upstream providers are not removed/);
});
