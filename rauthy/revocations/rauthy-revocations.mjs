// The rauthy add-on's revocations Function (funcd ADR-0377 Decision 6). An OIDCProvider names it in
// spec.revocationsFunction: funcd's edge sends it each back-channel logout it applies, as funcd.oidc.revocation.keep, and
// after a start reads them back with funcd.oidc.revocation.list before it serves a session of the provider. It keeps each
// record in its KV binding under sid:<sid> or sub:<sub> until the record's expiresAt, and lists them a page at a time.

const BINDING = 'revocations';
// A record is about 150 bytes, so a page stays far under the 1 MiB that funcd reads of an answer.
const PAGE = 500;

const keyOf = (r) => (r.sid ? `sid:${r.sid}` : `sub:${r.sub}`);

const latest = (a, b) => (a && b ? (Date.parse(a) >= Date.parse(b) ? a : b) : a || b);

// merged keeps, of two records of one key, the later expiry and the later cutoff, as the edge merges them.
const merged = (kept, r) => {
  if (!kept) return r;
  const out = { ...r, expiresAt: latest(kept.expiresAt, r.expiresAt) };
  if (!r.sid) out.before = latest(kept.before, r.before);
  return out;
};

const keep = async (kv, record) => {
  if (!record.sid && !record.sub) throw new Error('the record names neither a sid nor a sub');
  const key = keyOf(record);
  const r = merged(await kv.getJSON(BINDING, key), record);
  const ttl = Math.ceil((Date.parse(r.expiresAt) - Date.now()) / 1000);
  if (ttl >= 1) await kv.put(BINDING, key, JSON.stringify(r), { ttl });
  return {};
};

const list = async (kv, after) => {
  const keys = (await kv.list(BINDING))
    .filter((k) => k > after)
    .sort();
  const page = keys.slice(0, PAGE);
  const records = (await Promise.all(page.map((k) => kv.getJSON(BINDING, k)))).filter(Boolean);
  return { records, next: keys.length > PAGE ? page.at(-1) : '' };
};

export const handle = async (ctx, event) => {
  switch (event.type) {
    case 'funcd.oidc.revocation.keep':
      return keep(ctx.kv, event.data);
    case 'funcd.oidc.revocation.list':
      return list(ctx.kv, event.data.after ?? '');
    default:
      throw new Error(`no such event type: ${event.type}`);
  }
};
