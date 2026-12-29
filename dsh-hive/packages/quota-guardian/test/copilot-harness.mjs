// Shared harness for the Copilot allowance + override tests: fake DSH context
// with injected fetch/clock seams. No network, state lands in a temp HOME.
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const home = mkdtempSync(join(tmpdir(), 'quota-guardian-copilot-'));
process.env.HOME = home;
mkdirSync(join(home, '.dsh'), { recursive: true, mode: 0o700 });
export const TOKEN = 'ghu_SECRETSECRETSECRET0123456789';
export const plugin = await import('../index.js');

let seq = 0;
export function freshState() {
  seq += 1;
  process.env.DSH_QUOTA_GUARDIAN_STATE = join(home, '.dsh', `cp-${seq}.json`);
  return process.env.DSH_QUOTA_GUARDIAN_STATE;
}

export const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

/** Copilot endpoint body (premium_interactions). */
export const copilotBody = ({ entitlement = 300, remaining = 120, overage = 0, reset = '2027-01-01T00:00:00.000Z' } = {}) => ({
  login: 'someone', copilot_plan: 'individual',
  quota_reset_date_utc: reset,
  quota_snapshots: {
    premium_interactions: {
      entitlement, remaining, credits_used: entitlement - remaining, percent_remaining: (remaining / entitlement) * 100,
      overage_permitted: false, overage_count: overage, token_based_billing: false, unlimited: false,
    },
  },
});

/** Mutable fake endpoint + clock. `mode`: 'ok' | 401 | 'throw' | 429. */
export function makeWorld() {
  const w = { body: copilotBody(), mode: 'ok', now: Date.now(), hits: 0, auths: [], tokens: [TOKEN] };
  w.fetch = async (url, init) => {
    w.hits += 1;
    w.auths.push(init?.headers?.Authorization);
    if (w.mode === 'throw') throw new Error('boom ' + init?.headers?.Authorization);
    if (w.mode === 401) return { status: 401, headers: new Map(), json: async () => ({}) };
    if (w.mode === 429) return { status: 429, headers: new Map([['retry-after', '120']]), json: async () => ({}) };
    return { status: 200, headers: new Map(), json: async () => w.body };
  };
  return w;
}

export function makeCtx(world, opts = {}) {
  const listeners = new Map();
  const provided = new Map();
  const routes = [];
  const resumes = [];
  const toolRegistrations = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      const l = listeners.get(event) || [];
      l.push(fn); listeners.set(event, l);
      return () => { const a = listeners.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
    },
    get(service) {
      if (service === 'quotaGuardianSeams') return { fetch: world.fetch, now: () => world.now, copilotTokens: async () => world.tokens };
      if (service === 'credentials') return { resolve: async () => undefined };
      if (service === 'webServer') return { register: (route) => { routes.push(route); return () => {}; } };
      if (service === 'tools') return { register: (t) => { toolRegistrations.push(t); return () => {}; } };
      if (service === 'agents') {
        return {
          get: () => undefined,
          resume: async (o) => {
            resumes.push(o.resumeSessionId);
            if (opts.resumeThrows) throw opts.resumeThrows;
            return { agent: { id: o.resumeSessionId, followup: () => {} }, dispose: async () => {} };
          },
        };
      }
      return undefined;
    },
    effect(fn) { fn(); return () => {}; },
    provide(n, v) { provided.set(n, v); return () => provided.delete(n); },
    registerTool(t) { toolRegistrations.push(t); },
    tool(t) { toolRegistrations.push(t); },
    _provided: provided, _routes: routes, _resumes: resumes, _tools: toolRegistrations,
    _waterfall: async (event, payload, next) => {
      const l = listeners.get(event) || [];
      let i = 0;
      const run = () => { const fn = l[i++]; return fn ? Promise.resolve(fn(payload, run)) : Promise.resolve(next ? next() : undefined); };
      return run();
    },
    _emit: async (event, ...args) => { for (const fn of listeners.get(event) || []) await fn(...args); },
    // Async so in-flight saves of the old instance settle before the next test repoints the state file.
    dispose: async () => { for (const fn of listeners.get('dispose') || []) fn(); await tick(80); },
  };
  return ctx;
}

/** Gate a hive_dispatch to the copilot model from session `sid`. */
export const dispatchCopilot = (ctx, sid = 'caller-1', name = 'hive_dispatch') => ctx._waterfall('tools/pre-execute', {
  name, arguments: { capability: 'x', prompt: 'private brief', model: 'github-copilot/some-model' },
  agent: { id: sid, session: { id: sid } },
}, async () => ({ kind: 'allow' }));

export const callRoute = async (ctx, path, req) => {
  const route = ctx._routes.find((r) => r.path === path.split('?')[0]);
  const res = { statusCode: 0, body: '', writeHead(c) { this.statusCode = c; }, end(b) { this.body = b; } };
  await route.handler(req, res);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, raw: res.body };
};

export async function boot(world, opts) {
  freshState();
  const ctx = makeCtx(world, opts);
  plugin.apply(ctx);
  await tick();
  return ctx;
}
