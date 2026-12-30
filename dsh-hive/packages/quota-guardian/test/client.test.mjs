// Client module test: load client.js with a fake __ModuleLoader__/React/DOM and
// assert it registers the tab and renders the states.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

// Minimal React: element tree + a synchronous hooks runtime.
const h = (type, props, ...kids) => ({ type, props: props || {}, kids: kids.flat(Infinity) });
function makeReact() {
  let cur = null;
  const React = {
    createElement: h, Fragment: 'frag',
    useState(init) {
      const c = cur, i = c.i++;
      if (!(i in c.s)) c.s[i] = init;
      return [c.s[i], (v) => { c.s[i] = v; c.dirty = true; }];
    },
    useEffect(fn) { const c = cur, i = c.i++; if (!c.e[i]) { c.e[i] = true; c.pending.push(fn); } },
  };
  const root = { s: [], i: 0, e: [], pending: [] };
  const render = (comp, props = {}) => {
    const c = root;
    c.i = 0;
    const expand = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return node;
      if (typeof node.type === 'function') {
        const prev = cur; const ctx = node.type === comp ? c : (node.ctx ??= { s: [], i: 0, e: [], pending: [] });
        cur = ctx; ctx.i = 0;
        const out = node.type({ ...node.props, children: node.kids });
        cur = prev;
        return expand(out);
      }
      return { ...node, kids: node.kids.map(expand) };
    };
    const out = expand(h(comp, props));
    const run = c.pending.splice(0); run.forEach((f) => f());
    return out;
  };
  return { React, render };
}
const text = (n) => (n === null || n === undefined || n === false) ? '' : typeof n !== 'object' ? String(n) : n.kids.map(text).join(' ');
const find = (n, pred, out = []) => { if (n && typeof n === 'object') { if (pred(n)) out.push(n); n.kids.forEach((k) => find(k, pred, out)); } return out; };

function load({ composed }) {
  const { React, render } = makeReact();
  let factory;
  const registered = [];
  const win = {
    __ModuleLoader__: { load: (m) => { factory = m; } },
    __DSH_BOOT__: { entries: composed ? [{ id: 'dsh-provider-usage' }] : [] },
  };
  const fetches = [];
  const sandbox = {
    window: win, console, document: { createElement: () => ({ setAttribute() {}, remove() {} }), head: { appendChild() {} } },
    fetch: (url, opts) => { fetches.push({ url, opts }); return sandbox._next(url, opts); },
    setInterval: () => 0, clearInterval() {}, encodeURIComponent, Date, JSON, Math, Number, isFinite, Object, Array, String,
  };
  vm.runInNewContext(src, sandbox);
  const mod = factory.factory((name) => { assert.equal(name, 'react'); return React; });
  const slots = {
    inject: (name, fn) => fn(),
    register: (meta, comp) => registered.push({ meta, comp }),
  };
  const ctx = { get: (n) => (n === 'slots' ? slots : undefined), effect: (fn) => fn() };
  mod.apply(ctx);
  return { mod, registered, render, fetches, sandbox };
}

const STATUS = {
  ok: true,
  buckets: {
    'github-copilot': {
      bucket: 'github-copilot', gate: 'paused', allowanceReason: 'allowance-spent', queuedCount: 3, blockedWindows: [],
      allowance: { known: true, entitlement: 300, remaining: 3, resetAt: Date.UTC(2027, 0, 1) },
    },
  },
  overrides: [{ id: 'g1', bucket: 'github-copilot', scope: { kind: 'hours', hours: 4 }, grantedAt: 1, expiresAt: Date.now() + 3600000 }],
};

test('registers module id and the provider-usage tab (order 210) when the core is composed', () => {
  const { mod, registered } = load({ composed: true });
  assert.equal(mod.name, 'dsh-quota-guardian');
  assert.equal(registered.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(registered[0].meta)), { name: 'provider-usage.tab', id: 'quota-guardian', order: 210, label: 'Quota guardian' });
});

test('falls back to main + sidebar.panellist without the core', () => {
  const { registered } = load({ composed: false });
  assert.deepEqual(registered.map((r) => r.meta.name), ['main', 'sidebar.panellist']);
});

const tick = () => new Promise((r) => setTimeout(r, 5));

async function mount(status) {
  const env = load({ composed: true });
  env.sandbox._next = async (url) => ({ json: async () => (typeof status === 'function' ? status(url) : status) });
  const Panel = env.registered[0].comp().type;
  env.render(Panel);            // loading render; effect fires the fetch
  await tick();
  return { env, tree: env.render(Panel), Panel };
}

test('loading state first', () => {
  const env = load({ composed: true });
  env.sandbox._next = () => new Promise(() => {});
  const t = env.render(env.registered[0].comp().type);
  assert.match(text(t), /Fetching guardian status/);
});

test('renders allowance, paused reason, queued, grants with Revoke, and the grant form', async () => {
  const { tree } = await mount(STATUS);
  const t = text(tree);
  assert.match(t, /Personal allowance/);
  assert.match(t, /99%/);
  assert.match(t, /3 \/ 300 credits/);
  assert.match(t, /1 Jan 2027/);
  assert.match(t, /gate paused/);
  assert.match(t, /Reason: personal allowance spent/);
  assert.match(t, /Queued\s+3/);
  assert.match(t, /github-copilot · 4 h/);
  assert.equal(find(tree, (n) => n.type === 'button' && text(n) === 'Revoke').length, 1);
  assert.match(t, /Grant for github-copilot/);
  const opts = find(tree, (n) => n.type === 'option').map(text);
  assert.deepEqual(opts, ['1 hour', '4 hours', 'Until reset']);
  assert.equal(find(tree, (n) => n.type === 'input' && /Session id/.test(n.props.placeholder)).length, 1);
});

test('allowance-unknown reason and error state', async () => {
  const unk = structuredClone(STATUS);
  unk.buckets['github-copilot'].allowanceReason = 'allowance-unknown';
  unk.buckets['github-copilot'].allowance = { known: false, errorCategory: 'poll-error' };
  const { tree } = await mount(unk);
  assert.match(text(tree), /allowance unreadable for too long/);
  assert.match(text(tree), /Allowance not known yet \(poll-error\)/);
  const { tree: err } = await mount({ ok: false, reason: 'boom' });
  assert.match(text(err), /Could not load guardian status/);
  assert.match(text(err), /boom/);
});

test('Revoke sends DELETE ?id= and Grant posts the scope JSON', async () => {
  const { env, tree } = await mount(STATUS);
  find(tree, (n) => n.type === 'button' && text(n) === 'Revoke')[0].props.onClick();
  await tick();
  const del = env.fetches.find((f) => f.opts && f.opts.method === 'DELETE');
  assert.equal(del.url, '/api/quota-guardian/override?id=g1');
  find(tree, (n) => n.type === 'button' && text(n) === 'Grant')[0].props.onClick();
  await tick();
  const p = env.fetches.find((f) => f.opts && f.opts.method === 'POST');
  assert.equal(p.url, '/api/quota-guardian/override');
  assert.deepEqual(JSON.parse(p.opts.body), { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } });
});

test('client carries no token material', () => {
  assert.doesNotMatch(src, /Authorization|Bearer|ghu_/);
});
