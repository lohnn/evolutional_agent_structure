// dsh-berget-usage — client half (prebuilt-style client bundle).
//
// dsh client-module contract: a classic script whose only job is to register
// the package's factory with the boot-time module loader. The factory's
// exports ARE the client plugin ({ name, apply(ctx) }) — the vendored cordis
// Loader imports the package row and mounts it on the client context like any
// other plugin.
//
// SPLIT NOTE — this is now a PROVIDER plugin. The general shape (one sidebar
// entry, one panel, a tab per provider) lives in dsh-provider-usage; this
// package contributes the "Berget" TAB into that panel via the
// `provider-usage.tab` list slot. See the registration block at the bottom:
// when the provider-usage core is composed into this boot (checked from
// window.__DSH_BOOT__) it registers there; otherwise it keeps the standalone
// `main` + `sidebar.panellist` surface for core-less machines.
//
// Differences vs the dynamic-plug-in twin (session-scoped berget-1):
//   - CSS: a fiber-owned <style data-plugin-css="dsh-berget-usage"> tag
//     (the module system recognizes that attribute) instead of the dynamic
//     runner's injected `styles` global.
//   - RPC: same-origin GET /api/berget-usage/snapshot (the host half's
//     webserver route) instead of dynamic per-package `host.call`.
window.__ModuleLoader__.load({
  id: 'dsh-berget-usage',
  factory: (require) => {
    const React = require('react');

    const CSS = '.berget-panel{height:100%;overflow-y:auto;box-sizing:border-box;padding:24px 28px 40px;font-size:13px;line-height:1.5}.berget-title-row{display:flex;align-items:center;gap:10px;margin-bottom:2px;flex-wrap:wrap}.berget-title{font-size:15px;font-weight:600}.berget-chip{display:inline-block;padding:0 8px;border-radius:999px;font-size:11px;border:1px solid rgba(128,128,128,.4);color:rgba(128,128,128,1);white-space:nowrap}.berget-chip-accent{border-color:#30a46c80;color:#30a46c}.berget-refresh{margin-left:auto}.berget-sub{color:rgba(128,128,128,.9);margin-bottom:14px}.berget-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px 16px;margin:0 0 12px}.berget-headline{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}.berget-strong{font-weight:600}.berget-bigpct{font-size:26px;font-weight:700;font-variant-numeric:tabular-nums}.berget-track{position:relative;height:8px;border-radius:4px;background:rgba(128,128,128,.22);overflow:visible;margin:8px 0 10px}.berget-fill{position:absolute;left:0;top:0;height:100%;border-radius:4px;transition:width .4s ease}.berget-clock{position:absolute;top:-3px;bottom:-3px;width:2px;margin-left:-1px;background:rgba(255,255,255,.85);box-shadow:0 0 0 1px rgba(0,0,0,.45);border-radius:1px;pointer-events:none}.berget-muted{color:rgba(128,128,128,.9);font-size:12px}.berget-nums{display:flex;flex-direction:column;gap:2px;margin-top:6px}.berget-num-row{display:flex;gap:10px;font-size:12px}.berget-num-val{margin-left:auto;font-variant-numeric:tabular-nums}.berget-btn{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;padding:4px 12px;cursor:pointer;font:inherit;font-size:12px}.berget-btn:hover{background:rgba(128,128,128,.14)}.berget-error-text{color:#e5484d;margin-top:8px;font-size:12px;white-space:pre-wrap;word-break:break-word}.berget-note{color:rgba(128,128,128,.9);font-size:12px}.berget-section{margin:18px 0 8px;font-size:11px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:rgba(128,128,128,.9)}.berget-model-row{display:flex;gap:8px;font-size:12px;align-items:center}.berget-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0}.berget-model-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.berget-model-val{margin-left:auto;font-variant-numeric:tabular-nums;flex-shrink:0;text-align:right}.berget-models{margin-top:8px;display:flex;flex-direction:column;gap:3px}.berget-period-name{font-weight:600;letter-spacing:.04em;font-size:11px;text-transform:uppercase}.berget-pct{margin-left:auto;font-variant-numeric:tabular-nums;text-align:right}.berget-auth{margin-bottom:16px}.berget-btnrow{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}.berget-btn-accent{border-color:#30a46c80;color:#30a46c}.berget-btn-danger{border-color:#e5484d80;color:#e5484d}.berget-btn:disabled{opacity:.5;cursor:default}.berget-auth-flow{margin-top:12px;display:flex;flex-direction:column;gap:6px;font-size:12px;color:rgba(128,128,128,.95)}.berget-auth-flow a{color:#30a46c}.berget-auth-flow code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;background:rgba(128,128,128,.14);border-radius:4px;padding:1px 5px}.berget-auth-pasterow{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}.berget-input{flex:1;min-width:260px;font:inherit;font-size:12px;color:inherit;background:transparent;border:1px solid rgba(128,128,128,.4);border-radius:6px;padding:5px 10px}.berget-input::placeholder{color:rgba(128,128,128,.6)}.berget-ok-text{color:#30a46c;margin-top:8px;font-size:12px}.berget-smallinput{width:340px}.berget-limits{width:100%;border-collapse:collapse;font-size:12px}.berget-limits th{text-align:right;font-weight:500;color:rgba(128,128,128,.9);padding:3px 0 3px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.04em}.berget-limits td{padding:3px 0 3px 12px;font-variant-numeric:tabular-nums;text-align:right}.berget-limits th:first-child,.berget-limits td:first-child{text-align:left;padding-left:0}.berget-limits td:first-child{max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.berget-warn{color:#f5a524;font-weight:600}';

    // Rolling window lengths inferred from Berget's limiter (reset offsets are
    // consistent with 24h / 7d / 30d windows anchored at first usage).
    const PERIOD_WINDOWS = { daily: 86400, weekly: 604800, monthly: 2592000 };
    const PERIOD_WINDOW_LABEL = { daily: '24h', weekly: '7d', monthly: '30d' };

    const SNAPSHOT_URL = '/api/berget-usage/snapshot';
    const AUTH_URL = '/api/berget-usage/auth';
    const LOGIN_START_URL = '/api/berget-usage/auth/login/start';
    const LOGIN_FINISH_URL = '/api/berget-usage/auth/login/finish';
    const LOGOUT_URL = '/api/berget-usage/auth/logout';
    const MODEL_TEST_URL = '/api/berget-usage/model-test';
    // Same default as ./auth.js DEFAULT_TEST_MODEL (client is standalone — keep in sync).
    const DEFAULT_TEST_MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1214';
    // Same callback port as ./auth.js PKCE_CALLBACK_PORT (opencode-berget-auth parity).
    const PKCE_CALLBACK_PORT = 8787;

    function authPost(url, body) {
      return fetch(url, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      }).then((res) => res.json().catch(() => ({})));
    }

    const fmtEur = (cents) => (typeof cents === 'number' && isFinite(cents)) ? '€ ' + (cents / 100).toFixed(2) : '—';
    const fmtDate = (iso) => (typeof iso === 'string' && iso.length >= 10) ? iso.slice(0, 10) : '—';
    const num = (v) => (typeof v === 'number' && isFinite(v)) ? v : ((typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) ? Number(v) : null);
    const fmtEurUnit = (v) => { const n = num(v); return n === null ? '—' : '€ ' + n.toFixed(2); };
    const fmtPct = (p) => { const n = num(p.usedPercent); return n === null ? '—' : ((n % 1 === 0 ? String(n) : n.toFixed(1)) + '%'); };
    const fmtDur = (s) => {
      const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
      if (d > 0) return d + 'd ' + h + 'h';
      if (h > 0) return h + 'h ' + m + 'm';
      return m + 'm';
    };
    const resetText = (s) => {
      if (typeof s !== 'number' || !isFinite(s)) return 'no active window';
      if (s <= 0) return 'resets any moment now';
      return 'resets in ' + fmtDur(s);
    };
    const barColor = (pct) => { const f = num(pct) / 100; return !isFinite(f) ? 'rgba(128,128,128,.6)' : f >= 0.9 ? '#e5484d' : f >= 0.65 ? '#f5a524' : '#30a46c'; };
    const MODEL_COLORS = ['#8FD6B4', '#A8C7FA', '#E8C07D', '#D9A7C7', '#B5A7E8', '#7DD3D9'];
    const modelColor = (id) => { let t = 0; for (let i = 0; i < id.length; i++) t = (t * 31 + id.charCodeAt(i)) | 0; return MODEL_COLORS[Math.abs(t) % MODEL_COLORS.length]; };
    const prettyModel = (id) => {
      const slash = id.indexOf('/');
      const vendor = slash > -1 ? id.slice(0, slash) : '';
      const base = slash > -1 ? id.slice(slash + 1) : id;
      return { name: base.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), vendor: vendor };
    };

    function StatusChip(props) {
      return React.createElement('span', { className: 'berget-chip' + (props.accent === true ? ' berget-chip-accent' : ''), title: props.title }, props.text);
    }
    function NumRows(props) {
      return React.createElement('div', { className: 'berget-nums' },
        props.rows.map((r) => React.createElement('div', { className: 'berget-num-row', key: r[0] },
          React.createElement('span', { className: 'berget-muted' }, r[0]),
          React.createElement('span', { className: 'berget-num-val' }, r[1]))));
    }
    function SubscriptionCard(props) {
      const sub = props.sub;
      const kids = [React.createElement('div', { className: 'berget-headline', key: 'h' },
        React.createElement('span', { className: 'berget-strong' }, sub.name || sub.planCode || 'Subscription'),
        sub.status ? React.createElement(StatusChip, { key: 's', text: sub.status, accent: sub.status === 'active' }) : null,
        sub.planCode ? React.createElement('span', { className: 'berget-muted', key: 'p' }, sub.planCode) : null)];
      const start = sub.currentBillingPeriodStartDate, end = sub.currentBillingPeriodEndDate;
      if (typeof start === 'string' && typeof end === 'string') {
        const anchor = props.serverNow || (props.fetchedAt ? new Date(props.fetchedAt).toISOString() : null);
        const t0 = Date.parse(start), t1 = Date.parse(end), nowMs = anchor ? Date.parse(anchor) : Date.now();
        let progress = null;
        if (isFinite(t0) && isFinite(t1) && t1 > t0 && isFinite(nowMs)) progress = Math.min(1, Math.max(0, (nowMs - t0) / (t1 - t0)));
        const totalDays = Math.max(1, Math.round((t1 - t0) / 86400000));
        const dayNo = isFinite(nowMs) && isFinite(t0) ? Math.min(totalDays, Math.max(1, Math.floor((nowMs - t0) / 86400000) + 1)) : null;
        kids.push(React.createElement('div', { key: 'pl' },
          React.createElement('div', { className: 'berget-num-row' },
            React.createElement('span', { className: 'berget-muted' }, 'Billing period'),
            React.createElement('span', { className: 'berget-num-val' }, fmtDate(start) + ' → ' + fmtDate(end) + (dayNo ? '  ·  day ' + dayNo + '/' + totalDays : ''))),
          progress !== null ? React.createElement('div', { className: 'berget-track', key: 't', title: 'Calendar progress through the billing period — not usage' },
            React.createElement('div', { className: 'berget-fill', style: { width: (progress * 100).toFixed(1) + '%', background: 'rgba(128,128,128,.55)' } })) : null));
      }
      const usage = sub.usage || {};
      kids.push(React.createElement(NumRows, { key: 'u', rows: [
        ['Usage this period', fmtEur(usage.currentUsageAmountCents)],
        ['Invoiced to date', fmtEur(usage.invoicedUsageAmountCents)],
        ['Historical (external)', fmtEur(usage.externalHistoricalUsageAmountCents)],
      ] }));
      return React.createElement('div', { className: 'berget-card' }, kids);
    }
    function CreditsCard(props) {
      const c = props.credits;
      const kids = [React.createElement('div', { className: 'berget-headline', key: 'h' },
        React.createElement('span', { className: 'berget-strong' }, 'API credits'),
        c.currency ? React.createElement('span', { className: 'berget-muted' }, c.currency) : null)];
      kids.push(React.createElement(NumRows, { key: 'b', rows: [
        ['Current', fmtEurUnit(c.current)],
        ['Available', fmtEurUnit(c.available)],
        ['Consumed credits', (c.consumedCredits === null || c.consumedCredits === undefined) ? '—' : String(c.consumedCredits)],
      ] }));
      if (c.lastUpdated) kids.push(React.createElement('div', { className: 'berget-muted', key: 'lu', style: { marginTop: 6 } }, 'updated ' + fmtDate(c.lastUpdated)));
      return React.createElement('div', { className: 'berget-card' }, kids);
    }
    function PeriodCard(props) {
      const period = props.period;
      const used = num(period.usedPercent);
      let remaining = null;
      if (typeof period.resetInSeconds === 'number') {
        remaining = period.resetInSeconds;
        if (props.now && props.fetchedAt) remaining -= Math.max(0, Math.floor((props.now - props.fetchedAt) / 1000));
      }
      // Position of "now" inside the rolling window: elapsed/window.
      const windowSec = props.windowSeconds;
      let elapsedFrac = null;
      let elapsedSec = null;
      if (windowSec && typeof period.resetInSeconds === 'number') {
        elapsedSec = windowSec - remaining;
        elapsedFrac = Math.min(1, Math.max(0, elapsedSec / windowSec));
      }
      const kids = [React.createElement('div', { className: 'berget-headline', key: 'h' },
        React.createElement('span', { className: 'berget-period-name' }, props.name),
        React.createElement('span', { className: 'berget-pct' },
          React.createElement('span', { className: 'berget-bigpct' }, fmtPct(period)),
          React.createElement('span', { className: 'berget-muted' }, ' of period budget')))];
      const trackTitle = elapsedFrac === null
        ? 'Used this rolling window'
        : fmtDur(Math.max(0, elapsedSec)) + ' elapsed of ' + props.windowLabel + ' window — the white needle marks now; resets in ' + fmtDur(Math.max(0, remaining));
      kids.push(React.createElement('div', { className: 'berget-track', key: 't', title: trackTitle },
        React.createElement('div', { className: 'berget-fill', style: { width: Math.min(100, Math.max(0, used === null ? 0 : used)) + '%', background: barColor(used) } }),
        elapsedFrac !== null ? React.createElement('div', {
          className: 'berget-clock',
          style: { left: (elapsedFrac * 100).toFixed(2) + '%' },
        }) : null));
      kids.push(React.createElement('div', { className: 'berget-muted', key: 'r' },
        elapsedSec !== null
          ? fmtDur(Math.max(0, elapsedSec)) + ' elapsed of ' + props.windowLabel + ' window  ·  ' + resetText(remaining)
          : (remaining === null ? 'no active window' : resetText(remaining))));
      const entries = Object.keys(period.models || {}).map((id) => ({ id: id, share: num(period.models[id]) })).filter((e) => e.share !== null);
      if (entries.length > 0) {
        entries.sort((a, b) => b.share - a.share);
        entries.forEach((e) => { e.ofBudget = (used !== null) ? Math.round(e.share * used / 100) : null; });
        const fmtOf = (v) => (v === null) ? '—' : (v === 0 ? '<1%' : v + '%');
        kids.push(React.createElement('div', { className: 'berget-models', key: 'm' },
          entries.map((e0) => {
            const pretty = prettyModel(e0.id);
            return React.createElement('div', { className: 'berget-model-row', key: e0.id },
              React.createElement('span', { className: 'berget-dot', style: { background: modelColor(e0.id) } }),
              React.createElement('span', { className: 'berget-model-name', title: e0.id }, pretty.name,
                pretty.vendor ? React.createElement('span', { className: 'berget-muted' }, '  ' + pretty.vendor) : null),
              React.createElement('span', { className: 'berget-model-val' },
                fmtOf(e0.ofBudget) + ' of budget',
                React.createElement('span', { className: 'berget-muted' }, '  ·  ' + e0.share + '% of used')));
          })));
      }
      return React.createElement('div', { className: 'berget-card' }, kids);
    }
    function LimitsCard(props) {
      const limits = props.limits, usedByPeriod = props.usedByPeriod, modelsByPeriod = props.modelsByPeriod || {};
      const ids = Object.keys(limits).sort();
      if (ids.length === 0) return null;
      const periods = ['daily', 'weekly', 'monthly'];
      const head = React.createElement('tr', { key: 'head' },
        React.createElement('th', null, 'Per-model cap'), periods.map((p) => React.createElement('th', { key: p }, p)));
      const rows = ids.map((id) => {
        const cells = periods.map((p) => {
          const cap = limits[id] ? num(limits[id][p]) : null;
          let usedPct = null;
          if (modelsByPeriod[p] && usedByPeriod[p] !== null && usedByPeriod[p] !== undefined) {
            const share = num(modelsByPeriod[p][id]);
            if (share !== null) usedPct = Math.round(share * usedByPeriod[p] / 100);
          }
          const over = cap !== null && usedPct !== null && usedPct > cap;
          return React.createElement('td', { key: p, className: over ? 'berget-warn' : undefined },
            (cap === null ? '—' : cap + '%') + (over ? ' (' + usedPct + '% used)' : ''));
        });
        const pretty = prettyModel(id);
        return React.createElement('tr', { key: id },
          React.createElement('td', { title: id }, pretty.name + (pretty.vendor ? ' · ' + pretty.vendor : '')), cells);
      });
      return React.createElement('div', { className: 'berget-card' },
        React.createElement('div', { className: 'berget-muted', style: { marginBottom: 8 } },
          'Per-model hard caps — a model is rate-limited once its own use crosses the cap for a period, even with total budget left. Amber = currently over.'),
        React.createElement('table', { className: 'berget-limits' }, React.createElement('tbody', null, [head].concat(rows))));
    }

    // ── WI-126 login card ────────────────────────────────────────────────
    //
    // Truthful auth state for the Berget credential that feeds the panel
    // (and the dsh Berget model route). Server states come from the
    // dsh-berget-refresh `bergetAuth` service via GET /api/berget-usage/auth.
    // No token ever crosses this surface — only state names and timestamps.
    function formatCountdown(msLeft) {
      if (typeof msLeft !== 'number' || !isFinite(msLeft)) return null;
      if (msLeft <= 0) return 'expired';
      const s = Math.floor(msLeft / 1000);
      if (s >= 3600) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
      if (s >= 60) return Math.floor(s / 60) + 'm';
      return s + 's';
    }

    function BergetAuthCard(props) {
      const ctx = apply_ctx;
      const statusState = React.useState({ phase: 'loading', data: null });
      const status = statusState[0], setStatus = statusState[1];
      const flowState = React.useState({ phase: 'idle' }); // idle|starting|awaiting-paste|finishing
      const flow = flowState[0];
      // Effect closures (the 30s poll) must read the LIVE flow phase, not the
      // first-render closure — keep a ref in lockstep with the state.
      const flowRef = React.useRef(flowState[0]);
      const setFlow = (next) => {
        flowState[1]((prev) => {
          const value = typeof next === 'function' ? next(prev) : next;
          flowRef.current = value;
          return value;
        });
      };
      const pasteState = React.useState('');
      const paste = pasteState[0], setPaste = pasteState[1];
      const flowErrorState = React.useState(null);
      const flowError = flowErrorState[0], setFlowError = flowErrorState[1];
      const busyState = React.useState(null); // 'logout' | 'model-test' | null
      const busy = busyState[0], setBusy = busyState[1];
      const testState = React.useState(null); // model-test result
      const test = testState[0], setTest = testState[1];
      const modelState = React.useState(DEFAULT_TEST_MODEL);
      const model = modelState[0], setModel = modelState[1];
      const tickState = React.useState(null);
      const tick = tickState[0], setTick = tickState[1];

      const loadStatus = () => fetch(AUTH_URL, { cache: 'no-store' })
        .then((res) => res.json().catch(() => ({})))
        .then((data) => {
          const d = data && typeof data === 'object' ? data : {};
          setStatus({ phase: 'ready', data: d });
          if (d.state === 'signed-in' && (flowRef.current.phase === 'starting' || flowRef.current.phase === 'finishing')) {
            setFlow({ phase: 'idle' });
            setPaste('');
            setFlowError(null);
          }
        })
        .catch((err) => setStatus({ phase: 'error', data: { state: 'unreachable', lastError: String(err) } }));

      React.useEffect(() => {
        loadStatus();
        return typeof ctx.interval === 'function' ? ctx.interval(loadStatus, 30 * 1000) : undefined;
      }, []);
      React.useEffect(() => {
        return typeof ctx.interval === 'function' ? ctx.interval(() => setTick(Date.now()), 5000) : undefined;
      }, []);
      const nowMs = tick || Date.now();

      const startLogin = () => {
        setFlowError(null);
        setFlow({ phase: 'starting' });
        authPost(LOGIN_START_URL, {}).then((r) => {
          if (r && r.ok === true) {
            setFlow({ phase: 'awaiting-paste', authorizeUrl: r.authorizeUrl, redirectUri: r.redirectUri, expiresAt: r.expiresAt });
          } else {
            setFlow({ phase: 'idle' });
            setFlowError((r && (r.error || r.reason)) || 'login start failed');
          }
        }).catch((err) => {
          setFlow({ phase: 'idle' });
          setFlowError(String(err));
        });
      };

      const finishLogin = () => {
        if (!paste || paste.trim().length === 0) {
          setFlowError('Paste the redirect URL from the browser address bar (or just the code).');
          return;
        }
        setFlowError(null);
        setFlow({ phase: 'finishing', ...flow });
        authPost(LOGIN_FINISH_URL, { paste: paste.trim() }).then((r) => {
          if (r && r.ok === true) {
            setFlow({ phase: 'idle' });
            setPaste('');
            loadStatus();
            if (props.onAuthChange) props.onAuthChange();
          } else {
            setFlow({ phase: 'awaiting-paste', ...flow });
            setFlowError(
              'Login failed' +
              (r && r.reason ? ' (' + r.reason + ')' : '') +
              (r && r.errorDescription ? ': ' + r.errorDescription : (r && r.error ? ': ' + r.error : '')),
            );
          }
        }).catch((err) => {
          setFlow({ phase: 'idle' });
          setFlowError(String(err));
        });
      };

      const logout = () => {
        setBusy('logout');
        setFlowError(null);
        authPost(LOGOUT_URL, {}).then(() => {
          setBusy(null);
          loadStatus();
          if (props.onAuthChange) props.onAuthChange();
        }).catch((err) => {
          setBusy(null);
          setFlowError(String(err));
        });
      };

      const runModelTest = () => {
        setBusy('model-test');
        setTest(null);
        authPost(MODEL_TEST_URL, { model: model }).then((r) => {
          setBusy(null);
          setTest(r && typeof r === 'object' ? r : { ok: false, reason: 'bad-reply' });
        }).catch((err) => {
          setBusy(null);
          setTest({ ok: false, reason: 'network', error: String(err) });
        });
      };

      const cancelFlow = () => {
        setFlow({ phase: 'idle' });
        setPaste('');
        setFlowError(null);
      };

      if (status.phase === 'loading') {
        return React.createElement('div', { className: 'berget-card berget-auth' },
          React.createElement('div', { className: 'berget-muted' }, 'Checking Berget login…'));
      }

      const s = status.data || {};
      const st = s.state;

      const titleRow = React.createElement('div', { className: 'berget-headline', key: 'h' },
        React.createElement('span', { className: 'berget-strong' }, 'Berget login'),
        st === 'signed-in' ? React.createElement(StatusChip, { key: 'chip', text: 'signed in', accent: true }) : null,
        st === 'expired' ? React.createElement(StatusChip, { key: 'chip', text: 'token expired' }) : null,
        st === 'signed-out' ? React.createElement(StatusChip, { key: 'chip', text: 'signed out' }) : null,
        st === 'auth-unavailable' ? React.createElement(StatusChip, { key: 'chip', text: 'auth service offline' }) : null,
        st === 'unreachable' ? React.createElement(StatusChip, { key: 'chip', text: 'unreachable' }) : null,
        flow.phase === 'awaiting-paste' || flow.phase === 'finishing' ? React.createElement(StatusChip, { key: 'flowchip', text: 'login in progress' }) : null);

      const kids = [titleRow];

      if (st === 'auth-unavailable') {
        kids.push(React.createElement('div', { className: 'berget-muted' },
          'The credential/refresh service (dsh-berget-refresh) is not composed in this boot, so login cannot persist. This panel will still show usage if a token already exists.'));
      } else if (st === 'signed-in') {
        const left = formatCountdown(typeof s.expires === 'number' ? s.expires - nowMs : null);
        kids.push(React.createElement('div', { className: 'berget-muted' },
          'Access token valid for ' + (left || 'an unknown window') +
          ' — it refreshes automatically (rotating refresh token, persists across restarts).'));
        kids.push(React.createElement('div', { className: 'berget-btnrow', key: 'btns' },
          React.createElement('button', { className: 'berget-btn', onClick: runModelTest, disabled: busy !== null }, busy === 'model-test' ? 'Testing…' : 'Test model call'),
          React.createElement('button', { className: 'berget-btn berget-btn-danger', onClick: logout, disabled: busy !== null }, busy === 'logout' ? 'Disconnecting…' : 'Disconnect')));
        if (test) {
          kids.push(React.createElement('div', { key: 'test', className: test.ok === true ? 'berget-ok-text' : 'berget-error-text' },
            test.ok === true
              ? 'Model call succeeded — ' + test.model + ' (' + test.latencyMs + ' ms' + (test.finishReason ? ', finish ' + test.finishReason : '') + ')'
              : 'Model call failed — ' + (test.reason || 'error') +
                (test.httpStatus ? ' (HTTP ' + test.httpStatus + ')' : '') +
                (test.error ? (test.reason === 'auth-rejected' ? ': token rejected — try refreshing or logging in again' : ': ' + test.error) : '')));
        }
      } else if (st === 'expired') {
        kids.push(React.createElement('div', { className: 'berget-muted' },
          'The stored access token has expired. The refresher rotates it automatically; a failing refresh shows here as an error. If refreshes keep failing (revoked login), sign in again below.'));
        if (typeof s.lastError === 'string' && s.lastError.length > 0) {
          kids.push(React.createElement('div', { className: 'berget-error-text' }, s.lastError));
        }
        if (s.credentialFed === false) {
          kids.push(React.createElement('div', { className: 'berget-btnrow', key: 'btns' }));
        }
        kids.push(React.createElement('div', { className: 'berget-btnrow', key: 'btns2' },
          React.createElement('button', { className: 'berget-btn', onClick: startLogin, disabled: flow.phase !== 'idle' }, 'Sign in again')));
      } else if (st === 'signed-out') {
        kids.push(React.createElement('div', { className: 'berget-muted' },
          'No Berget credential is stored. Sign in once from here — it feeds both this panel and the Berget model route.'));
        if (flow.phase === 'idle') {
          kids.push(React.createElement('div', { className: 'berget-btnrow', key: 'btns' },
            React.createElement('button', { className: 'berget-btn berget-btn-accent', onClick: startLogin }, 'Sign in with Berget')));
        }
      } else {
        // unreachable / other: show the truth, keep the retry affordance
        kids.push(React.createElement('div', { className: 'berget-muted' },
          'Berget auth status is unavailable.',
          typeof s.lastError === 'string' && s.lastError.length > 0 ? ' (' + s.lastError + ')' : ''));
        kids.push(React.createElement('div', { className: 'berget-btnrow', key: 'btns' },
          React.createElement('button', { className: 'berget-btn', onClick: loadStatus }, 'Retry')));
      }

      if (flow.phase === 'awaiting-paste' || flow.phase === 'finishing') {
        const base = flow.authorizeUrl || '';
        kids.push(React.createElement('div', { className: 'berget-auth-flow', key: 'flow' },
          React.createElement('div', null,
            React.createElement('a', { href: base, target: '_blank', rel: 'noreferrer' }, '1. Open the Berget sign-in page'),
            ' (new tab), complete the login personally.'),
          React.createElement('div', null,
            '2. After sign-in the browser lands on a dead ', React.createElement('code', null, 'localhost:' + (flow.redirectUri ? new URL(flow.redirectUri).port : PKCE_CALLBACK_PORT) + '/callback') , ' page — that is expected. Copy its full address.'),
          React.createElement('div', { className: 'berget-auth-pasterow' },
            React.createElement('input', {
              className: 'berget-input',
              type: 'text',
              placeholder: 'Paste the redirect URL (or just the code)',
              value: paste,
              onChange: (e) => setPaste(e.target.value),
              disabled: flow.phase === 'finishing',
              spellCheck: false,
              autoComplete: 'off',
            }),
            React.createElement('button', { className: 'berget-btn berget-btn-accent', onClick: finishLogin, disabled: flow.phase === 'finishing' },
              flow.phase === 'finishing' ? 'Finishing…' : 'Complete login'),
            React.createElement('button', { className: 'berget-btn', onClick: cancelFlow, disabled: flow.phase === 'finishing' }, 'Cancel'))));
      }

      if (flowError) {
        kids.push(React.createElement('div', { className: 'berget-error-text', key: 'flowerr' }, String(flowError)));
      }

      return React.createElement('div', { className: 'berget-card berget-auth' }, kids);
    }

    function BergetPanel() {
      const state = React.useState({ phase: 'loading', data: null, at: null });
      const view = state[0], setView = state[1];
      const tickState = React.useState(null);
      const now = tickState[0], setNow = tickState[1];
      const ctx = apply_ctx;
      const load = () => {
        fetch(SNAPSHOT_URL, { cache: 'no-store' })
          .then((res) => res.json().catch(() => ({})))
          .then((result) => {
            setView({ phase: result && result.ok === true ? 'ready' : 'error', data: result || {}, at: Date.now() });
          })
          .catch((err) => setView({ phase: 'error', data: { ok: false, reason: 'network', error: String(err) }, at: Date.now() }));
      };
      React.useEffect(() => { load(); return typeof ctx.interval === 'function' ? ctx.interval(() => { load(); }, 60 * 1000) : undefined; }, []);
      React.useEffect(() => { return typeof ctx.interval === 'function' ? ctx.interval(() => { setNow(Date.now()); }, 15000) : undefined; }, []);

      if (view.phase === 'loading') {
        return React.createElement('div', { className: 'berget-panel' },
          React.createElement('div', { className: 'berget-title-row' },
            React.createElement('span', { className: 'berget-title' }, 'Berget'),
            React.createElement('button', { className: 'berget-btn berget-refresh', onClick: load }, 'Refresh')),
          React.createElement('div', { className: 'berget-sub' }, 'Fetching account status…'),
          React.createElement(BergetAuthCard, { onAuthChange: load }));
      }
      if (view.phase !== 'ready' || !view.data) {
        const reason = view.data && view.data.reason;
        let message = (view.data && view.data.error) || 'Snapshot failed.';
        if (reason === 'no-token') message = 'No Berget credential found on the host. Sign in from the login card below — it feeds both this panel and the Berget model route.';
        if (reason === 'network') message = 'Could not reach the host snapshot route (' + SNAPSHOT_URL + '). ' + ((view.data && view.data.error) || '');
        return React.createElement('div', { className: 'berget-panel' },
          React.createElement('div', { className: 'berget-title-row' },
            React.createElement('span', { className: 'berget-title' }, 'Berget'),
            React.createElement('button', { className: 'berget-btn berget-refresh', onClick: load }, 'Refresh')),
          React.createElement('div', { className: 'berget-card' },
            React.createElement('div', null, 'Could not load Berget status.'),
            React.createElement('div', { className: 'berget-error-text' }, message)),
          React.createElement(BergetAuthCard, { onAuthChange: load }));
      }

      const snap = view.data;
      const seat = snap.seat;
      const chips = [];
      if (seat && seat.tier) chips.push(React.createElement(StatusChip, { key: 'tier', text: seat.tier, accent: true }));
      if (seat && seat.seatId !== null && seat.seatId !== undefined) chips.push(React.createElement(StatusChip, { key: 'seat', text: 'seat #' + seat.seatId }));
      if (snap.tokenSource) chips.push(React.createElement(StatusChip, { key: 'src', text: snap.tokenSource === 'state-file' ? 'login (state file)' : 'Berget Code login', title: 'Credential used for these calls — refreshed automatically by dsh-berget-refresh' }));

      const subscriptions = Array.isArray(snap.subscriptions) ? snap.subscriptions : [];
      const subCards = subscriptions.map((sub, i) => React.createElement(SubscriptionCard, { key: i, sub: sub, fetchedAt: view.at, serverNow: sub.usage && sub.usage.toDateTime }));
      const creditsCard = snap.credits ? React.createElement(CreditsCard, { credits: snap.credits }) : null;

      let budgetSection = null;
      const budget = snap.seatBudget;
      if (budget) {
        const defs = [
          { name: 'Daily', key: 'daily' },
          { name: 'Weekly', key: 'weekly' },
          { name: 'Monthly', key: 'monthly' },
        ];
        const cards = [], usedByPeriod = {}, modelsByPeriod = {};
        for (let i = 0; i < defs.length; i++) {
          const p = budget.periods[defs[i].key];
          if (!p) continue;
          usedByPeriod[defs[i].key] = num(p.usedPercent);
          modelsByPeriod[defs[i].key] = p.models || {};
          cards.push(React.createElement(PeriodCard, {
            key: defs[i].key,
            name: defs[i].name,
            period: p,
            fetchedAt: view.at,
            now: now,
            windowSeconds: PERIOD_WINDOWS[defs[i].key],
            windowLabel: PERIOD_WINDOW_LABEL[defs[i].key],
          }));
        }
        budgetSection = React.createElement('div', null,
          React.createElement('div', { className: 'berget-section' }, 'Rolling seat budget'),
          React.createElement('div', { className: 'berget-muted', style: { marginBottom: 8 } },
            'White needle on each bar = where you are inside the rolling window (24h / 7d / 30d).'),
          budget.shadowMode ? React.createElement('div', { className: 'berget-muted', style: { marginBottom: 8 } }, 'shadow mode — limiter observes only, numbers are advisory') : null,
          cards,
          budget.modelLimits ? React.createElement(LimitsCard, { limits: budget.modelLimits, usedByPeriod: usedByPeriod, modelsByPeriod: modelsByPeriod }) : null);
      } else {
        budgetSection = React.createElement('div', null,
          React.createElement('div', { className: 'berget-section' }, 'Rolling seat budget'),
          React.createElement('div', { className: 'berget-card' },
            React.createElement('div', { className: 'berget-muted' }, 'Seat budget unavailable' + (snap.seatBudgetReason ? ' (' + snap.seatBudgetReason + ')' : '') + '.')));
      }

      const whoami = seat && seat.name ? seat.name : (seat && seat.email ? seat.email : null);
      return React.createElement('div', { className: 'berget-panel' },
        React.createElement('div', { className: 'berget-title-row' },
          React.createElement('span', { className: 'berget-title' }, 'Berget'), chips,
          React.createElement('button', { className: 'berget-btn berget-refresh', onClick: load }, 'Refresh')),
        React.createElement('div', { className: 'berget-sub' }, whoami || 'api.berget.ai'),
        React.createElement(BergetAuthCard, { onAuthChange: load }),
        subscriptions.length > 0 ? React.createElement('div', { className: 'berget-section' }, 'Subscription') : null,
        subCards,
        creditsCard ? React.createElement('div', { className: 'berget-section' }, 'Balance') : null,
        creditsCard,
        budgetSection,
        React.createElement('div', { className: 'berget-note', style: { marginTop: 14 } },
          'GET /v1/auth/status · GET /v1/usage/tokens · GET /v1/account · GET /v1/seats/budgets · auto-refresh 1 min'));
    }

    let apply_ctx = null;
    let applied_once = false;

    function PanelIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 20;
      return React.createElement('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true },
        React.createElement('rect', { x: 4, y: 12, width: 4, height: 7, rx: 1, fill: 'currentColor', opacity: 0.55 }),
        React.createElement('rect', { x: 10, y: 7, width: 4, height: 12, rx: 1, fill: 'currentColor', opacity: 0.8 }),
        React.createElement('rect', { x: 16, y: 3, width: 4, height: 16, rx: 1, fill: 'currentColor' }));
    }

    // ── registration ────────────────────────────────────────────────────────
    //
    // Provider plugin for the shared, tabbed usage panel (dsh-provider-usage).
    // When that core's client half is composed into THIS boot, register as a
    // provider tab and let the core own the sidebar + panel chrome. When it is
    // absent (older compositions, or machines that want only the Berget
    // panel), fall back to the standalone surface this package owned before
    // the split: its own `main` panel + `sidebar.panellist` entry.
    //
    // The decision reads the boot manifest (window.__DSH_BOOT__) — static
    // truth about this boot's composition — so there is no timing race with
    // the core's fiber: after a composition that includes the core, the tab
    // route is taken from the very first render.
    const PROVIDER_USAGE_CORE = 'dsh-provider-usage';
    function coreClientComposed() {
      if (typeof window === 'undefined') return false;
      const boot = window.__DSH_BOOT__;
      return !!(boot && Array.isArray(boot.entries) &&
        boot.entries.some((row) => row && row.id === PROVIDER_USAGE_CORE));
    }

    return {
      name: 'dsh-berget-usage',
      // Hard dependencies: registration goes through the slots service, and
      // the panel's refresh/tick effects use ctx.interval. The client context
      // guard throws "cannot get property X without inject" for any undeclared
      // service property, so both must be declared for the loader to sequence.
      inject: ['slots', 'timer'],
      apply(ctx) {
        if (applied_once) return; // idempotent: duplicate apply would re-register the same slot keys and throw
        applied_once = true;
        apply_ctx = ctx;
        const slots = ctx.get('slots');
        if (slots === undefined) {
          console.error('[dsh-berget-usage] no slots service — panel not registered');
          return;
        }
        ctx.effect(() => {
          const style = document.createElement('style');
          style.setAttribute('data-plugin-css', 'dsh-berget-usage');
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'berget-usage panel styles');
        if (coreClientComposed()) {
          slots.inject('provider-usage.tab', () => {
            slots.register(
              { name: 'provider-usage.tab', id: 'berget', order: 100, label: 'Berget' },
              () => React.createElement(BergetPanel),
            );
          });
          console.log('[dsh-berget-usage] client plugin applied (provider-usage tab: Berget)');
        } else {
          slots.inject('main', () => { slots.register({ name: 'main', key: 'berget-usage' }, () => React.createElement(BergetPanel)); });
          slots.inject('sidebar.panellist', () => { slots.register({ name: 'sidebar.panellist', id: 'berget-usage', order: 100, label: 'Berget usage' }, (props) => React.createElement(PanelIcon, props)); });
          console.log('[dsh-berget-usage] client plugin applied (standalone panel + rolling budget needles)');
        }
      },
    };
  },
});
