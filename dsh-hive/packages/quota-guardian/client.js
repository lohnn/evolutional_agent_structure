// dsh-quota-guardian — client half. A 'Quota guardian' tab beside the Copilot
// tab in the dsh-provider-usage panel (slot `provider-usage.tab`, id
// 'quota-guardian', order 210), with a standalone main + sidebar.panellist
// fallback when the core client is not composed into the boot.
//
// Module-loader contract: a classic script that registers a factory whose
// exports are the client plugin ({ name, inject, apply(ctx) }).
//
// Data: same-origin GET /api/quota-guardian/status (sanitized; no tokens).
// Grants: POST /api/quota-guardian/override, DELETE ...?id=. Same-origin only.
window.__ModuleLoader__.load({
  id: 'dsh-quota-guardian',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;

    const STATUS_URL = '/api/quota-guardian/status';
    const OVERRIDE_URL = '/api/quota-guardian/override';
    const GRANT_BUCKET = 'github-copilot';
    const REFRESH_MS = 30 * 1000;

    const CSS = '.qg-panel{height:100%;overflow-y:auto;box-sizing:border-box;padding:24px 28px 40px;font-size:13px;line-height:1.5}@media(max-width:640px){.qg-panel{padding:16px 14px 32px}}.qg-title-row{display:flex;align-items:center;gap:10px;margin-bottom:2px;flex-wrap:wrap}.qg-title{font-size:15px;font-weight:600}.qg-chip{display:inline-block;padding:0 8px;border-radius:999px;font-size:11px;border:1px solid rgba(128,128,128,.4);color:rgba(128,128,128,1);white-space:nowrap}.qg-chip-ok{border-color:#30a46c80;color:#30a46c}.qg-chip-warn{border-color:#f5a52480;color:#f5a524}.qg-chip-bad{border-color:#e5484d80;color:#e5484d}.qg-refresh{margin-left:auto}.qg-sub{color:rgba(128,128,128,.9);margin-bottom:14px}.qg-card{border:1px solid rgba(128,128,128,.28);border-radius:10px;padding:14px 16px;margin:0 0 12px}.qg-headline{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:10px}.qg-strong{font-weight:600}.qg-bigpct{font-size:26px;font-weight:700;font-variant-numeric:tabular-nums}.qg-track{position:relative;height:8px;border-radius:4px;background:rgba(128,128,128,.22);margin:8px 0 10px}.qg-fill{position:absolute;left:0;top:0;height:100%;border-radius:4px;transition:width .4s ease}.qg-muted{color:rgba(128,128,128,.9);font-size:12px}.qg-row{display:flex;gap:10px;font-size:12px;flex-wrap:wrap}.qg-val{margin-left:auto;font-variant-numeric:tabular-nums}.qg-btn{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;padding:4px 12px;cursor:pointer;font:inherit;font-size:12px}.qg-btn:hover{background:rgba(128,128,128,.14)}.qg-btn:disabled{opacity:.55;cursor:default}.qg-btn-primary{background:#2f81f7;border-color:#2f81f7;color:#fff}.qg-btn-primary:hover{background:#1f6feb}.qg-error{color:#e5484d;margin-top:8px;font-size:12px;white-space:pre-wrap;word-break:break-word}.qg-section{margin:18px 0 8px;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:rgba(128,128,128,1)}.qg-form{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px}.qg-input{flex:1;min-width:160px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;padding:4px 8px;font:inherit;font-size:12px}.qg-select{border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;border-radius:6px;padding:4px 8px;font:inherit;font-size:12px}';

    const num = (v) => (typeof v === 'number' && isFinite(v)) ? v : null;
    const fmtN = (v) => { const n = num(v); return n === null ? '—' : Math.round(n).toLocaleString('en-US'); };
    const fmtPct = (p) => {
      const n = num(p);
      if (n === null) return '—';
      const v = Math.min(100, Math.max(0, n));
      return (v >= 10 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1)) + '%';
    };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const fmtDate = (ms) => {
      const n = num(ms);
      if (n === null) return '—';
      const d = new Date(n);
      return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
    };
    const fmtTime = (ms) => {
      const n = num(ms);
      if (n === null) return '—';
      return new Date(n).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    };
    const barColor = (pct) => {
      const f = num(pct) / 100;
      if (!isFinite(f)) return 'rgba(128,128,128,.6)';
      return f >= 0.9 ? '#e5484d' : f >= 0.65 ? '#f5a524' : '#30a46c';
    };
    const REASONS = {
      'allowance-spent': 'personal allowance spent',
      'allowance-unknown': 'allowance unreadable for too long',
    };
    const reasonText = (r) => REASONS[r] || r || 'unknown';
    const scopeText = (s) => !s ? '—'
      : s.kind === 'hours' ? s.hours + ' h'
      : s.kind === 'until-reset' ? 'until reset'
      : s.kind === 'session' ? 'session ' + s.sessionId
      : s.kind;

    function Chip(props) {
      return h('span', { className: 'qg-chip' + (props.tone ? ' qg-chip-' + props.tone : ''), title: props.title }, props.text);
    }
    function Row(props) {
      return h('div', { className: 'qg-row' },
        h('span', { className: 'qg-muted' }, props.k), h('span', { className: 'qg-val' }, props.v));
    }

    function AllowanceCard(props) {
      const a = props.bucket && props.bucket.allowance;
      if (!a || !a.known) {
        return h('div', { className: 'qg-card', 'data-qg': 'allowance' },
          h('div', { className: 'qg-headline' }, h('span', { className: 'qg-strong' }, 'Personal allowance')),
          h('div', { className: 'qg-muted' }, 'Allowance not known yet' + (a && a.errorCategory ? ' (' + a.errorCategory + ')' : '') + '.'));
      }
      const ent = num(a.entitlement), rem = num(a.remaining);
      const pctUsed = ent && rem !== null ? Math.min(100, Math.max(0, (1 - rem / ent) * 100)) : null;
      return h('div', { className: 'qg-card', 'data-qg': 'allowance' },
        h('div', { className: 'qg-headline' },
          h('span', { className: 'qg-strong' }, 'Personal allowance'),
          h('span', { className: 'qg-bigpct' }, fmtPct(pctUsed)),
          h('span', { className: 'qg-muted' }, 'used')),
        h('div', { className: 'qg-track' },
          h('div', { className: 'qg-fill', style: { width: (pctUsed || 0) + '%', background: barColor(pctUsed) } })),
        h(Row, { k: 'Remaining', v: fmtN(rem) + ' / ' + fmtN(ent) + ' credits' }),
        h(Row, { k: 'Resets', v: fmtDate(a.resetAt) }));
    }

    function BucketCard(props) {
      const b = props.bucket;
      const tone = b.gate === 'open' ? 'ok' : b.gate === 'paused' ? 'warn' : 'bad';
      let why = null;
      if (b.gate === 'paused') why = reasonText(b.allowanceReason);
      else if (b.gate === 'blocked') why = 'quota blocked' + (b.blockedWindows && b.blockedWindows.length ? ' (' + b.blockedWindows.join(', ') + ')' : '');
      return h('div', { className: 'qg-card', 'data-qg': 'bucket' },
        h('div', { className: 'qg-headline' },
          h('span', { className: 'qg-strong' }, b.bucket),
          h(Chip, { tone, text: 'gate ' + b.gate })),
        why ? h('div', { className: 'qg-muted' }, 'Reason: ' + why) : null,
        h(Row, { k: 'Queued', v: fmtN(b.queuedCount) }));
    }

    function GrantsCard(props) {
      const grants = props.grants;
      const [busy, setBusy] = React.useState(false);
      const [err, setErr] = React.useState(null);
      const revoke = (id) => {
        setBusy(true); setErr(null);
        fetch(OVERRIDE_URL + '?id=' + encodeURIComponent(id), { method: 'DELETE' })
          .then((r) => r.json().catch(() => ({})).then((j) => { if (!(j && j.ok === true)) setErr('Revoke failed: ' + ((j && j.reason) || 'error')); }))
          .catch((e) => setErr('Revoke failed: ' + String(e)))
          .then(() => { setBusy(false); props.onChange(); });
      };
      return h('div', { className: 'qg-card', 'data-qg': 'grants' },
        grants.length === 0 ? h('div', { className: 'qg-muted' }, 'No active grants.') : null,
        grants.map((g) => h('div', { className: 'qg-row', key: g.id, style: { alignItems: 'center', marginBottom: 6 } },
          h('span', null, g.bucket + ' · ' + scopeText(g.scope)),
          h('span', { className: 'qg-muted' }, 'expires ' + fmtTime(g.expiresAt)),
          h('button', { className: 'qg-btn qg-val', disabled: busy, onClick: () => revoke(g.id) }, 'Revoke'))),
        err ? h('div', { className: 'qg-error' }, err) : null);
    }

    function GrantForm(props) {
      const [dur, setDur] = React.useState('1');
      const [session, setSession] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [err, setErr] = React.useState(null);
      const submit = () => {
        const scope = session.trim()
          ? { kind: 'session', sessionId: session.trim() }
          : dur === 'reset' ? { kind: 'until-reset' } : { kind: 'hours', hours: Number(dur) };
        setBusy(true); setErr(null);
        fetch(OVERRIDE_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ bucket: GRANT_BUCKET, scope }),
        })
          .then((r) => r.json().catch(() => ({})).then((j) => {
            if (j && j.ok === true) setSession(''); else setErr('Grant failed: ' + ((j && j.reason) || 'error'));
          }))
          .catch((e) => setErr('Grant failed: ' + String(e)))
          .then(() => { setBusy(false); props.onChange(); });
      };
      return h('div', { className: 'qg-card', 'data-qg': 'grant-form' },
        h('div', { className: 'qg-strong' }, 'Grant for ' + GRANT_BUCKET),
        h('div', { className: 'qg-muted' }, 'Lets paused automated work continue. Capped at 24 h, audited.'),
        h('div', { className: 'qg-form' },
          h('select', { className: 'qg-select', value: dur, onChange: (e) => setDur(e.target.value) },
            h('option', { value: '1' }, '1 hour'),
            h('option', { value: '4' }, '4 hours'),
            h('option', { value: 'reset' }, 'Until reset')),
          h('input', { className: 'qg-input', placeholder: 'Session id (optional)', value: session, onChange: (e) => setSession(e.target.value) }),
          h('button', { className: 'qg-btn qg-btn-primary', disabled: busy, onClick: submit }, 'Grant')),
        err ? h('div', { className: 'qg-error' }, err) : null);
    }

    let apply_ctx = null;

    function GuardianPanel() {
      const [view, setView] = React.useState({ phase: 'loading', data: null });
      const load = () => {
        fetch(STATUS_URL, { cache: 'no-store' })
          .then((res) => res.json().catch(() => ({})))
          .then((d) => setView(d && d.ok === true ? { phase: 'ready', data: d } : { phase: 'error', data: d || {} }))
          .catch((err) => setView({ phase: 'error', data: { reason: 'network', error: String(err) } }));
      };
      React.useEffect(() => {
        load();
        const ctx = apply_ctx;
        if (ctx && typeof ctx.interval === 'function') return ctx.interval(load, REFRESH_MS);
        const t = setInterval(load, REFRESH_MS);
        return () => clearInterval(t);
      }, []);
      const head = h('div', { className: 'qg-title-row' },
        h('span', { className: 'qg-title' }, 'Quota guardian'),
        h('button', { className: 'qg-btn qg-refresh', onClick: load }, 'Refresh'));
      if (view.phase === 'loading') {
        return h('div', { className: 'qg-panel' }, head, h('div', { className: 'qg-sub' }, 'Fetching guardian status…'));
      }
      if (view.phase === 'error') {
        const d = view.data || {};
        return h('div', { className: 'qg-panel' }, head,
          h('div', { className: 'qg-card' },
            h('div', null, 'Could not load guardian status.'),
            h('div', { className: 'qg-error' }, d.error || d.reason || 'Status request failed.')));
      }
      const st = view.data;
      const buckets = Object.values(st.buckets || {});
      const copilot = (st.buckets || {})[GRANT_BUCKET] || null;
      const grants = Array.isArray(st.overrides) ? st.overrides : [];
      return h('div', { className: 'qg-panel' }, head,
        h('div', { className: 'qg-sub' }, 'Automated work is paused by quota; the operator decides.'),
        h(AllowanceCard, { bucket: copilot }),
        h('div', { className: 'qg-section' }, 'Buckets'),
        buckets.length ? buckets.map((b) => h(BucketCard, { key: b.bucket, bucket: b }))
          : h('div', { className: 'qg-card qg-muted' }, 'No buckets tracked yet.'),
        h('div', { className: 'qg-section' }, 'Active grants'),
        h(GrantsCard, { grants, onChange: load }),
        h('div', { className: 'qg-section' }, 'Grant'),
        h(GrantForm, { onChange: load }),
        h('div', { className: 'qg-muted', style: { marginTop: 14 } }, 'Same-origin, audited, capped at 24 h · auto-refresh 30 s'));
    }

    function PanelIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 20;
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true },
        h('path', { d: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', fill: 'currentColor', opacity: 0.6 }));
    }

    const PROVIDER_USAGE_CORE = 'dsh-provider-usage';
    function coreClientComposed() {
      if (typeof window === 'undefined') return false;
      const boot = window.__DSH_BOOT__;
      return !!(boot && Array.isArray(boot.entries) && boot.entries.some((row) => row && row.id === PROVIDER_USAGE_CORE));
    }

    let applied_once = false;
    return {
      name: 'dsh-quota-guardian',
      inject: ['slots', 'timer'],
      apply(ctx) {
        if (applied_once) return;
        applied_once = true;
        apply_ctx = ctx;
        const slots = ctx.get('slots');
        if (slots === undefined) {
          console.error('[dsh-quota-guardian] no slots service — panel not registered');
          return;
        }
        ctx.effect(() => {
          const style = document.createElement('style');
          style.setAttribute('data-plugin-css', 'dsh-quota-guardian');
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'quota-guardian panel styles');
        if (coreClientComposed()) {
          slots.inject('provider-usage.tab', () => {
            slots.register(
              { name: 'provider-usage.tab', id: 'quota-guardian', order: 210, label: 'Quota guardian' },
              () => h(GuardianPanel),
            );
          });
        } else {
          slots.inject('main', () => { slots.register({ name: 'main', key: 'quota-guardian' }, () => h(GuardianPanel)); });
          slots.inject('sidebar.panellist', () => { slots.register({ name: 'sidebar.panellist', id: 'quota-guardian', order: 115, label: 'Quota guardian' }, (props) => h(PanelIcon, props)); });
        }
      },
    };
  },
});
