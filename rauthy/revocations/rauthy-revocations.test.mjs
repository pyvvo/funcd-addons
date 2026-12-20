// The revocations Function with a stand-in for ctx.kv that keeps each key until its ttl, as funcd's KV store does.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { handle } from './rauthy-revocations.mjs';

const store = () => {
  const keys = new Map();
  const live = (key) => {
    const k = keys.get(key);
    return k && k.until > Date.now() ? k : null;
  };
  return {
    keys,
    kv: {
      async getJSON(binding, key) {
        assert.equal(binding, 'revocations');
        const k = live(key);
        return k ? JSON.parse(k.value) : null;
      },
      async put(binding, key, value, { ttl }) {
        assert.equal(binding, 'revocations');
        keys.set(key, { value, ttl, until: Date.now() + ttl * 1000 });
      },
      async list(binding) {
        assert.equal(binding, 'revocations');
        return [...keys.keys()].filter(live).reverse();
      },
    },
  };
};

const at = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
const keep = (ctx, data) => handle(ctx, { type: 'funcd.oidc.revocation.keep', data });
const list = (ctx, after = '') => handle(ctx, { type: 'funcd.oidc.revocation.list', data: { after } });

test('a session is kept under its sid until the record expires', async () => {
  const ctx = store();
  assert.deepEqual(await keep(ctx, { sid: 's1', sub: 'u1', expiresAt: at(3600) }), {}, 'an object, as the contract says');
  const k = ctx.keys.get('sid:s1');
  assert.ok(k.ttl >= 3599 && k.ttl <= 3600, `ttl ${k.ttl}`);
  assert.deepEqual(JSON.parse(k.value), { sid: 's1', sub: 'u1', expiresAt: JSON.parse(k.value).expiresAt });
});

test('a subject without a sid is kept under its sub, and the later cutoff and expiry win', async () => {
  const ctx = store();
  await keep(ctx, { sub: 'u1', before: at(-60), expiresAt: at(7200) });
  await keep(ctx, { sub: 'u1', before: at(-120), expiresAt: at(3600) });
  const r = JSON.parse(ctx.keys.get('sub:u1').value);
  assert.ok(Date.parse(r.before) > Date.now() - 90_000, 'the later cutoff');
  assert.ok(Date.parse(r.expiresAt) > Date.now() + 7000_000, 'the later expiry');
});

test('a record past its expiry is not kept, and one with neither a sid nor a sub fails', async () => {
  const ctx = store();
  await keep(ctx, { sid: 's1', expiresAt: at(-1) });
  assert.equal(ctx.keys.size, 0);
  await assert.rejects(keep(ctx, { expiresAt: at(60) }), /neither a sid nor a sub/);
});

test('the list pages in key order, and its last page names no next', async () => {
  const ctx = store();
  for (let i = 0; i < 501; i++) await keep(ctx, { sid: `s${String(i).padStart(3, '0')}`, expiresAt: at(60) });
  const first = await list(ctx);
  assert.equal(first.records.length, 500);
  assert.equal(first.next, 'sid:s499');
  const second = await list(ctx, first.next);
  assert.deepEqual(second.records.map((r) => r.sid), ['s500']);
  assert.equal(second.next, '');
});

test('an unknown event fails', async () => {
  await assert.rejects(handle(store(), { type: 'funcd.other', data: {} }), /no such event type/);
});
