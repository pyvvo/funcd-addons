// The Function of rauthy's settings kind RauthyClientBranding (funcd ADR-0341, ADR-0358): funcd creates it from its image
// for each IdentityProvider that a branding names and sends it that IdentityProvider's brandings. Through its binding of
// the IdentityProvider (funcd ADR-0338), it puts each branding's logo and theme on the clients that serve the branding's
// host, and removes the logo and the theme of every other client that funcd registered, so that rauthy's default comes
// back. funcd registers a client with one redirect URI per host, <scheme>://<host>[:<port>]/.auth/callback (funcd
// ADR-0335 Decision 9): a client whose redirect URIs are all such callbacks is funcd's. A branding without a host brands
// rauthy's own client, whose logo and theme rauthy's own pages show (password reset, a new password, registration,
// account, the logout confirmation); without one, that client is reset too, and no other client is touched. It keeps no
// state: each call applies the whole list. It signs in with the API key settings, which needs the rights read, update and
// delete of the group Clients.

const CALLBACK = '/.auth/callback';
const RAUTHY = 'rauthy';

// funcd's look, from pyvvo/funcd-rauthy's frontend/src/css/funcd.css, as HSL triples of integers, the form rauthy's API
// takes. A theme keeps it for every variable but action, accent and btn_text, which it derives from its color, so funcd's
// own color gives a theme near funcd's look, not equal to it.
const FUNCD = {
  light: {
    text: [247, 18, 19],
    text_high: [0, 0, 0],
    bg: [0, 0, 100],
    bg_high: [249, 14, 90],
    error: [0, 94, 65],
    theme_sun: '#838290',
    theme_moon: '#838290',
  },
  dark: {
    text: [240, 4, 78],
    text_high: [0, 0, 100],
    bg: [250, 17, 14],
    bg_high: [247, 15, 23],
    error: [0, 74, 54],
    theme_sun: '#8b8a90',
    theme_moon: '#8b8a90',
  },
};
const BORDER_RADIUS = '8px';
// funcd's button text on each side, and its text on a light surface, which a light button takes instead.
const BUTTON_TEXT = { light: '#fff5f5', dark: '#ffffff' };
const DARK_TEXT = '#2a2839';

// The lightness steps of funcd's look around its primary color, 63% light: the light accent is 8 points darker, and the
// dark action and accent 9 and 16 points lighter.
const LIGHT_ACCENT_STEP = -8;
const DARK_ACTION_STEP = 9;
const DARK_ACCENT_STEP = 16;
// The dark side lightens from at least this lightness, so that a dark color still shows on funcd's dark background.
const DARK_BASE_MIN = 55;

const rgbOf = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);

const hslOf = (hex) => {
  const [r, g, b] = rgbOf(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0 && max === r) h = (g - b) / d;
  else if (d !== 0 && max === g) h = (b - r) / d + 2;
  else if (d !== 0) h = (r - g) / d + 4;
  return [Math.round(h * 60 + 360) % 360, Math.round(s * 100), Math.round(l * 100)];
};

const rgbOfHsl = ([h, s, l]) => {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
};

// luminance is a color's relative luminance, and contrast the ratio of two, as WCAG 2 defines them.
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

const shade = ([h, s], l) => [h, s, Math.max(0, Math.min(100, l))];

const side = (name, action, accent) => {
  const button = luminance(rgbOfHsl(action));
  const light = BUTTON_TEXT[name];
  const lightWins = contrast(button, luminance(rgbOf(light))) >= contrast(button, luminance(rgbOf(DARK_TEXT)));
  return { ...FUNCD[name], action, accent, btn_text: lightWins ? light : DARK_TEXT };
};

// theme is rauthy's theme of a client for one main color, #rrggbb: the light side takes the color as its action, the dark
// side a lighter one, and each side's button text is the one that contrasts more with its action.
export const theme = (clientId, color) => {
  const hsl = hslOf(color);
  const base = Math.max(hsl[2], DARK_BASE_MIN);
  return {
    client_id: clientId,
    light: side('light', hsl, shade(hsl, hsl[2] + LIGHT_ACCENT_STEP)),
    dark: side('dark', shade(hsl, base + DARK_ACTION_STEP), shade(hsl, base + DARK_ACCENT_STEP)),
    border_radius: BORDER_RADIUS,
  };
};

// callbackHost is the host of one of funcd's callbacks, or null for any other URI.
const callbackHost = (uri) => {
  let u;
  try {
    u = new URL(uri);
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || uri !== `${u.protocol}//${u.host}${CALLBACK}`) return null;
  return u.hostname.replace(/^\[(.*)\]$/, '$1');
};

const registeredByFuncd = (client) =>
  Array.isArray(client.redirect_uris) &&
  client.redirect_uris.length > 0 &&
  client.redirect_uris.every((uri) => callbackHost(uri) !== null);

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

// brand puts config's logo and theme on one client, and removes each one that config lacks, or both without a config.
// It answers why it failed, or null.
const brand = async (rauthy, id, config = {}) => {
  const client = encodeURIComponent(id);
  let sent;
  if (config.logo) {
    const form = new FormData();
    form.append('logo', new Blob([Buffer.from(config.logo.data, 'base64')], { type: config.logo.mediaType }));
    sent = await rauthy('PUT', `/auth/v1/clients/${client}/logo`, { body: form });
  } else {
    sent = await rauthy('DELETE', `/auth/v1/clients/${client}/logo`);
  }
  if (sent.failed) return sent.failed;
  if (config.theme) {
    sent = await rauthy('PUT', `/auth/v1/theme/${client}`, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(theme(id, config.theme.color)),
    });
  } else {
    sent = await rauthy('DELETE', `/auth/v1/theme/${client}`);
  }
  return sent.failed ?? null;
};

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export const handle = async (ctx, event) => {
  const { target, objects } = event.data;
  const auth = `API-Key settings$${await ctx.secret.get('BOOTSTRAP_API_KEY_SECRET')}`;
  const rauthy = (method, path, init) => send(ctx, target.alias, auth, method, path, init);
  // answer answers every object with one failure, or ok; an empty list that is not applied throws, so funcd calls again.
  const answer = (failure) => {
    if (failure && objects.length === 0) throw new Error(`rauthy's default branding is not back: ${failure.message}`);
    return { results: objects.map((o) => ({ name: o.name, ok: !failure, ...failure })) };
  };

  const listed = await rauthy('GET', '/auth/v1/clients');
  if (listed.failed) return answer(listed.failed);
  const clients = await listed.res.json().catch(() => null);
  if (!Array.isArray(clients)) return answer({ reason: 'EngineRefused', message: "rauthy's client list is no JSON array" });
  const ours = clients.filter(registeredByFuncd);

  // Each object takes, in name order, the client of the OIDCClient it names, whose ID funcd sends in refs (funcd ADR-0341
  // Decision 2), else the clients that serve its host, else rauthy's own; one that would share a client takes none.
  const holder = new Map();
  const taken = new Map();
  const failed = new Map();
  for (const o of [...objects].sort(byName)) {
    const { host, client } = o.config;
    const id = o.refs?.client?.clientId;
    if (client !== undefined && !id) {
      failed.set(o.name, { reason: 'ClientNotReady', message: `the OIDCClient ${client} holds no client ID yet` });
      continue;
    }
    const mine =
      client !== undefined
        ? ours.filter((c) => c.id === id)
        : host === undefined
          ? [{ id: RAUTHY }]
          : ours.filter((c) => c.redirect_uris.some((uri) => callbackHost(uri) === host));
    const shared = mine.find((c) => holder.has(c.id));
    if (mine.length === 0) {
      const what = client !== undefined ? `the OIDCClient ${client} (${id})` : host;
      failed.set(o.name, { reason: 'ClientNotFound', message: `no client that funcd registered serves ${what}` });
    } else if (shared && host === undefined && client === undefined) {
      failed.set(o.name, {
        reason: 'ClientShared',
        message: `rauthy's own pages take one branding without a host, and ${holder.get(RAUTHY).name} sets them`,
      });
    } else if (shared) {
      const first = holder.get(shared.id);
      const of = (b) => (b.config.client !== undefined ? `the OIDCClient ${b.config.client}` : b.config.host);
      failed.set(o.name, {
        reason: 'ClientShared',
        message: `the client ${shared.id} serves ${of(o)} and ${of(first)}, which the branding ${first.name} sets`,
      });
    } else {
      for (const c of mine) holder.set(c.id, o);
      taken.set(o.name, mine);
    }
  }

  for (const o of objects) {
    for (const c of taken.get(o.name) ?? []) {
      const why = await brand(rauthy, c.id, o.config);
      if (why) {
        failed.set(o.name, why);
        break;
      }
    }
  }
  let reset = null;
  for (const c of [...ours, { id: RAUTHY }].filter((c) => !holder.has(c.id))) {
    const why = await brand(rauthy, c.id);
    reset ??= why;
  }
  if (objects.length === 0) return answer(reset);
  return {
    results: objects.map((o) => {
      const why = failed.get(o.name) ?? reset;
      return { name: o.name, ok: !why, ...why };
    }),
  };
};
