// rauthy's client branding Function with a stand-in for ctx.addon and ctx.secret (funcd ADR-0338) that keeps rauthy's
// clients, logos and themes. It builds each request as the shim does, with new Request(path, init), so a logo's form is
// read back as rauthy reads it: one multipart part with its content type.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { handle, theme } from './rauthy-client-branding.mjs';

const AUTH = 'API-Key settings$BOOTSTRAP_API_KEY_SECRET-value';
// rauthy's check of a theme's CSS values (src/api_types/src/themes.rs).
const CSS_LOOSE = /^[a-z0-9-,.#()%/\s]+$/;

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="84" height="84"><rect fill="#2a7ae2"/></svg>');

const rauthy = (clients, refuse = () => undefined) => {
  const requests = [];
  const logos = new Map();
  const themes = new Map();
  for (const c of clients) {
    if (c.logo) logos.set(c.id, c.logo);
    if (c.theme) themes.set(c.id, c.theme);
  }
  return {
    requests,
    logos,
    themes,
    secret: { get: async (key) => `${key}-value` },
    addon: {
      async fetch(alias, path, init) {
        const req = new Request(new URL(path, 'http://rauthy.test'), init);
        requests.push({ alias, method: req.method, path, auth: req.headers.get('authorization') });
        const refused = refuse(req.method, path);
        if (refused) return refused();
        const [, , , what, id, part] = path.split('/').map(decodeURIComponent);
        if (path === '/auth/v1/clients') {
          return Response.json(clients.map(({ id: cid, redirect_uris }) => ({ id: cid, redirect_uris, enabled: true })));
        }
        const store = what === 'clients' && part === 'logo' ? logos : themes;
        if (req.method === 'DELETE') {
          store.delete(id);
        } else if (store === logos) {
          const [file, ...rest] = [...(await req.formData()).values()];
          assert.equal(rest.length, 0, 'rauthy reads one part');
          logos.set(id, { type: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
        } else {
          themes.set(id, await req.json());
        }
        return new Response(null, { status: 200 });
      },
    },
  };
};

const call = (ctx, objects) =>
  handle(ctx, {
    data: { kind: 'RauthyClientBranding', cause: 'change', target: { kind: 'IdentityProvider', name: 'login', alias: 'self' }, objects },
  });

const branding = (name, host, config) => ({ name, uid: `${name}-uid`, generation: 1, config: { provider: 'login', host, ...config } });
const LOGO = { logo: { mediaType: 'image/svg+xml', data: SVG.toString('base64') } };
const COLOR = { theme: { color: '#6c5ce7' } };

test("funcd's own color gives a theme near funcd's look, with each side's button text the one that contrasts more", () => {
  assert.deepEqual(theme('dyn$app', '#6c5ce7'), {
    client_id: 'dyn$app',
    light: {
      text: [247, 18, 19],
      text_high: [0, 0, 0],
      bg: [0, 0, 100],
      bg_high: [249, 14, 90],
      error: [0, 94, 65],
      theme_sun: '#838290',
      theme_moon: '#838290',
      action: [247, 74, 63],
      accent: [247, 74, 55],
      btn_text: '#fff5f5',
    },
    dark: {
      text: [240, 4, 78],
      text_high: [0, 0, 100],
      bg: [250, 17, 14],
      bg_high: [247, 15, 23],
      error: [0, 74, 54],
      theme_sun: '#8b8a90',
      theme_moon: '#8b8a90',
      action: [247, 74, 72],
      accent: [247, 74, 79],
      btn_text: '#2a2839',
    },
    border_radius: '8px',
  });
});

test('a light color gets the dark button text, and a dark one is lightened from 55% on the dark side', () => {
  const yellow = theme('c', '#ffd43b');
  assert.deepEqual([yellow.light.action, yellow.light.btn_text], [[47, 100, 62], '#2a2839']);
  const navy = theme('c', '#1a1a2e');
  assert.deepEqual([navy.light.action, navy.light.accent, navy.light.btn_text], [[240, 28, 14], [240, 28, 6], '#fff5f5']);
  assert.deepEqual([navy.dark.action, navy.dark.accent], [[240, 28, 64], [240, 28, 71]]);
  assert.deepEqual(theme('c', '#000000').light.accent, [0, 0, 0]);
  assert.deepEqual(theme('c', '#FFFFFF').dark.accent, [0, 0, 100]);
});

test("every color gives a theme that rauthy's checks take", () => {
  for (let r = 0; r < 256; r += 17) {
    for (let g = 0; g < 256; g += 51) {
      for (let b = 0; b < 256; b += 15) {
        const color = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        const t = theme('c', color);
        for (const s of [t.light, t.dark]) {
          for (const k of ['text', 'text_high', 'bg', 'bg_high', 'action', 'accent', 'error']) {
            const [h, sat, lum] = s[k];
            assert.ok(Number.isInteger(h) && h >= 0 && h <= 360 && sat >= 0 && sat <= 100 && lum >= 0 && lum <= 100, `${color} ${k}: ${s[k]}`);
          }
          for (const k of ['btn_text', 'theme_sun', 'theme_moon']) assert.match(s[k], CSS_LOOSE);
        }
        assert.match(t.border_radius, CSS_LOOSE);
      }
    }
  }
});

test("a branding's logo and theme go on the clients of its host; funcd's other clients and rauthy's own are reset, and no other client is touched", async () => {
  const ctx = rauthy([
    { id: 'dyn$app', redirect_uris: ['http://app.example.com:8081/.auth/callback', 'https://app.example.com/.auth/callback'] },
    { id: 'dyn$old', redirect_uris: ['https://old.example.com/.auth/callback'], logo: { type: 'image/png' }, theme: { client_id: 'dyn$old' } },
    { id: 'rauthy', redirect_uris: ['https://login.example.com/auth/v1/oidc/callback'], theme: { client_id: 'rauthy' } },
    { id: 'mixed', redirect_uris: ['https://app.example.com/.auth/callback', 'https://app.example.com/other'] },
    { id: 'query', redirect_uris: ['https://app.example.com/.auth/callback?x=1'] },
  ]);
  assert.deepEqual(await call(ctx, [branding('app', 'app.example.com', { ...LOGO, ...COLOR })]), { results: [{ name: 'app', ok: true }] });
  assert.deepEqual(ctx.logos.get('dyn$app'), { type: 'image/svg+xml', bytes: SVG });
  assert.deepEqual(ctx.themes.get('dyn$app'), theme('dyn$app', '#6c5ce7'));
  assert.ok(!ctx.logos.has('dyn$old') && !ctx.themes.has('dyn$old'));
  assert.ok(!ctx.themes.has('rauthy'), 'no branding without a host sets rauthy\'s own client');
  assert.deepEqual(
    ctx.requests.map((r) => `${r.method} ${r.path}`),
    [
      'GET /auth/v1/clients',
      'PUT /auth/v1/clients/dyn%24app/logo',
      'PUT /auth/v1/theme/dyn%24app',
      'DELETE /auth/v1/clients/dyn%24old/logo',
      'DELETE /auth/v1/theme/dyn%24old',
      'DELETE /auth/v1/clients/rauthy/logo',
      'DELETE /auth/v1/theme/rauthy',
    ],
  );
  assert.ok(ctx.requests.every((r) => r.alias === 'self' && r.auth === AUTH));
});

test('what a branding leaves out is removed from its clients', async () => {
  const ctx = rauthy([
    { id: 'dyn$app', redirect_uris: ['https://app.example.com/.auth/callback'], logo: { type: 'image/png' }, theme: { client_id: 'dyn$app' } },
  ]);
  assert.deepEqual(await call(ctx, [branding('app', 'app.example.com', COLOR)]), { results: [{ name: 'app', ok: true }] });
  assert.ok(!ctx.logos.has('dyn$app') && ctx.themes.has('dyn$app'));
  await call(ctx, [branding('app', 'app.example.com', LOGO)]);
  assert.ok(ctx.logos.has('dyn$app') && !ctx.themes.has('dyn$app'));
});

test('of two brandings whose hosts one client serves, the later one in name order takes no client', async () => {
  const ctx = rauthy([
    { id: 'dyn$both', redirect_uris: ['https://one.example.com/.auth/callback', 'https://two.example.com/.auth/callback'] },
    { id: 'dyn$two', redirect_uris: ['https://two.example.com/.auth/callback'], logo: { type: 'image/png' } },
  ]);
  assert.deepEqual(await call(ctx, [branding('b', 'two.example.com', COLOR), branding('a', 'one.example.com', LOGO)]), {
    results: [
      {
        name: 'b',
        ok: false,
        reason: 'ClientShared',
        message: 'the client dyn$both serves two.example.com and one.example.com, which the branding a sets',
      },
      { name: 'a', ok: true },
    ],
  });
  assert.ok(ctx.logos.has('dyn$both') && !ctx.themes.has('dyn$both'));
  assert.ok(!ctx.logos.has('dyn$two'));
});

test("a branding that names an OIDCClient brands the client whose ID funcd sends, and waits while it has none", async () => {
  const named = (refs) => ({ name: 'notes', uid: 'notes-uid', generation: 1, config: { provider: 'login', client: 'notes', ...COLOR }, refs });
  const ctx = rauthy([
    { id: 'dyn$notes', redirect_uris: ['https://notes.example.com/.auth/callback'] },
    { id: 'dyn$other', redirect_uris: ['https://other.example.com/.auth/callback'] },
  ]);
  assert.deepEqual(await call(ctx, [named({ client: { clientId: 'dyn$notes' } })]), { results: [{ name: 'notes', ok: true }] });
  assert.deepEqual(ctx.themes.get('dyn$notes'), theme('dyn$notes', '#6c5ce7'));
  assert.ok(!ctx.themes.has('dyn$other'));
  assert.deepEqual(await call(ctx, [named(undefined)]), {
    results: [{ name: 'notes', ok: false, reason: 'ClientNotReady', message: 'the OIDCClient notes holds no client ID yet' }],
  });
  assert.ok(!ctx.themes.has('dyn$notes'), 'a branding that waits for its client leaves it reset');
  assert.deepEqual(await call(ctx, [named({ client: { clientId: 'dyn$gone' } })]), {
    results: [{ name: 'notes', ok: false, reason: 'ClientNotFound', message: 'no client that funcd registered serves the OIDCClient notes (dyn$gone)' }],
  });
});

test('a branding whose host no client of funcd serves is not ok, and funcd waits for its client', async () => {
  const ctx = rauthy([{ id: 'mine', redirect_uris: ['https://app.example.com/callback'] }]);
  assert.deepEqual(await call(ctx, [branding('app', 'app.example.com', COLOR)]), {
    results: [{ name: 'app', ok: false, reason: 'ClientNotFound', message: 'no client that funcd registered serves app.example.com' }],
  });
  assert.deepEqual(
    ctx.requests.map((r) => `${r.method} ${r.path}`),
    ['GET /auth/v1/clients', 'DELETE /auth/v1/clients/rauthy/logo', 'DELETE /auth/v1/theme/rauthy'],
    "nothing but the reset of rauthy's own client",
  );
});

test("an empty list puts rauthy's default back on every client of funcd, and throws when it cannot", async () => {
  const clients = [
    { id: 'dyn$a', redirect_uris: ['https://a.example.com/.auth/callback'], logo: { type: 'image/png' }, theme: { client_id: 'dyn$a' } },
    { id: 'dyn$b', redirect_uris: ['https://b.example.com/.auth/callback'], theme: { client_id: 'dyn$b' } },
  ];
  const ctx = rauthy(clients);
  assert.deepEqual(await call(ctx, []), { results: [] });
  assert.equal(ctx.logos.size + ctx.themes.size, 0);
  const refused = rauthy(clients, (method, path) => method === 'DELETE' && path.includes('dyn%24a') && (() => new Response('no', { status: 403 })));
  await assert.rejects(call(refused, []), /default branding is not back: rauthy answered 403 to DELETE \/auth\/v1\/clients\/dyn%24a\/logo: no/);
  assert.equal(refused.themes.has('dyn$b'), false, 'the other clients are still reset');
  const gone = rauthy(clients, () => () => {
    throw new Error('503 EngineNotReady');
  });
  await assert.rejects(call(gone, []), /default branding is not back: 503 EngineNotReady/);
});

test('a refusal or an engine out of reach is the reason of the brandings it stops', async () => {
  const clients = [{ id: 'dyn$app', redirect_uris: ['https://app.example.com/.auth/callback'] }];
  const app = branding('app', 'app.example.com', { ...LOGO, ...COLOR });
  const forbidden = rauthy(clients, (method) => method === 'GET' && (() => new Response('{"error":"Forbidden"}', { status: 403 })));
  assert.deepEqual(await call(forbidden, [app]), {
    results: [{ name: 'app', ok: false, reason: 'EngineRefused', message: 'rauthy answered 403 to GET /auth/v1/clients: {"error":"Forbidden"}' }],
  });
  const small = rauthy(clients, (method, path) => path.endsWith('/logo') && (() => new Response('size must be at least 84 px', { status: 400 })));
  assert.deepEqual(await call(small, [app]), {
    results: [
      { name: 'app', ok: false, reason: 'EngineRefused', message: 'rauthy answered 400 to PUT /auth/v1/clients/dyn%24app/logo: size must be at least 84 px' },
    ],
  });
  const gone = rauthy(clients, () => () => {
    throw new Error('503 EngineNotReady');
  });
  assert.deepEqual(await call(gone, [app]), { results: [{ name: 'app', ok: false, reason: 'EngineUnreachable', message: '503 EngineNotReady' }] });
});

test("a client of funcd that cannot be reset fails the call's brandings, which are applied otherwise", async () => {
  const ctx = rauthy(
    [
      { id: 'dyn$app', redirect_uris: ['https://app.example.com/.auth/callback'] },
      { id: 'dyn$old', redirect_uris: ['https://old.example.com/.auth/callback'] },
    ],
    (method, path) => method === 'DELETE' && path === '/auth/v1/theme/dyn%24old' && (() => new Response('', { status: 403 })),
  );
  assert.deepEqual(await call(ctx, [branding('app', 'app.example.com', { ...LOGO, ...COLOR })]), {
    results: [{ name: 'app', ok: false, reason: 'EngineRefused', message: 'rauthy answered 403 to DELETE /auth/v1/theme/dyn%24old: ' }],
  });
  assert.ok(ctx.logos.has('dyn$app') && ctx.themes.has('dyn$app'));
});

test("a branding without a host brands rauthy's own client, whose logo and theme rauthy's own pages show", async () => {
  const ctx = rauthy([
    { id: 'dyn$app', redirect_uris: ['https://app.example.com/.auth/callback'] },
    { id: 'rauthy', redirect_uris: ['https://login.example.com/auth/v1/oidc/callback'] },
  ]);
  const own = branding('notes-pages', undefined, { ...LOGO, ...COLOR });
  delete own.config.host;
  assert.deepEqual(await call(ctx, [branding('notes', 'app.example.com', LOGO), own]), {
    results: [
      { name: 'notes', ok: true },
      { name: 'notes-pages', ok: true },
    ],
  });
  assert.deepEqual(ctx.logos.get('rauthy'), { type: 'image/svg+xml', bytes: SVG });
  assert.deepEqual(ctx.themes.get('rauthy'), theme('rauthy', '#6c5ce7'));
  assert.ok(ctx.logos.has('dyn$app') && !ctx.themes.has('dyn$app'));
});

test('of two brandings without a host, the later one in name order takes no page', async () => {
  const ctx = rauthy([{ id: 'rauthy', redirect_uris: ['https://login.example.com/auth/v1/oidc/callback'] }]);
  const [a, b] = ['a', 'b'].map((name) => {
    const o = branding(name, undefined, name === 'a' ? COLOR : LOGO);
    delete o.config.host;
    return o;
  });
  const { results } = await call(ctx, [b, a]);
  assert.deepEqual(results[1], { name: 'a', ok: true });
  assert.equal(results[0].ok, false);
  assert.equal(results[0].reason, 'ClientShared');
  assert.match(results[0].message, /one branding without a host, and a sets them/);
  assert.ok(ctx.themes.has('rauthy') && !ctx.logos.has('rauthy'), 'a stays as it is');
});

test("an empty list resets rauthy's own client too", async () => {
  const ctx = rauthy([
    { id: 'rauthy', redirect_uris: ['https://login.example.com/auth/v1/oidc/callback'], logo: { type: 'image/png' }, theme: { client_id: 'rauthy' } },
  ]);
  assert.deepEqual(await call(ctx, []), { results: [] });
  assert.ok(!ctx.logos.has('rauthy') && !ctx.themes.has('rauthy'));
});
