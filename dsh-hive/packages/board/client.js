// @hive/dsh-board — GENERATED client bundle (WI-062 slice 3+3b + WI-083). DO NOT EDIT BY HAND.
// Build: dsh-hive/packages/board/scripts/build-client.ts (bun) — bundles
// websrc/client-main.ts (the ported 4400 viewer engine + the tab engine + the
// favicon driver + the item drawer + the WI-083 hive-state dock overlay) into
// the twin classic shape; the wrapper below is the only React-using code and
// takes React from the loader's runtime module table (W-044).
// Build stamp (both sides of the I-152 staleness verdict): c01a28e-dirty
(()=>{var X9=Object.defineProperty;var V9=($)=>$;function q9($,J){this[$]=V9.bind(null,J)}var Y9=($,J)=>{for(var Z in J)X9($,Z,{get:J[Z],enumerable:!0,configurable:!0,set:q9.bind(J,Z)})};var t=($,J)=>()=>($&&(J=$($=0)),J);function e($){if($==null)return!0;let J=$.trim();if(J==="")return!0;return W9.test(J)}function K9($){return $!=null&&$.trim()!==""&&!e($)}function t0($,J,Z){if(!e($))return $;if(!J||!Z)return $;let Q=Z[J];return K9(Q)?Q:$}var W9;var O0=t(()=>{W9=/^New session - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/});function $2($){return e($)||$.startsWith("/")}function J2($,J){if($.length<=J)return $;let Z=$.slice(0,J),Q=Z.lastIndexOf(" ");return(Q>J*0.5?Z.slice(0,Q):Z).trimEnd()+"…"}function F6($){let J=$2($),Z=$.startsWith("/")?"awaken-input-slug":e($)?"opencode-placeholder":"";return{display:J?J2($,e9):$,raw:$,raw_:J,rawKind:Z}}var e9=48,P6='<span class="raw-title-chip" title="title is raw/unverified — no session-title surface exists under dsh yet (SHADOW-019)">(raw title)</span>';var N6=t(()=>{O0()});function Q2($){if(typeof $!=="string"||$.length>72)return!1;return/^(?:session-[0-9]{1,12}|session-[0-9a-zA-Z-]{4,64})$/.test($)}function j0($,J,Z){if(!Q2(J))return;if($.some((Q)=>Q.id===J))return;$.push({id:J,role:Z})}function G0($){let J=[];if(!$)return J;if($.owner_session!=null)j0(J,$.owner_session,"owner");if($.group_id!=null)j0(J,$.group_id,"group");for(let Z of Array.isArray($.released_sessions)?$.released_sessions:[])j0(J,Z,"released");for(let Z of Array.isArray($.transitions)?$.transitions:[])if(typeof Z?.session==="string")j0(J,Z.session,"history");return J}function D6($){return`session-${($.startsWith("session-")?$.slice(8):$).slice(0,8)}…`}function _6($,J){let Z=J?.byId?.[$];if(Z){let z=typeof Z.displayTitle==="string"&&Z.displayTitle.length>0?Z.displayTitle:typeof Z.title==="string"&&Z.title.length>0?Z.title:D6($);return{id:$,known:!0,title:z,running:Z.running,note:""}}let Q=J?.phase,X=Q&&Q!=="ready"?"session catalog still loading":"not in the live session list (ended, or from the other harness)";return{id:$,known:!1,title:D6($),running:void 0,note:X}}function A6($,J){if($&&typeof $==="object"){let Z=$.get;if(typeof Z==="function")try{return Z.call($,J)}catch{}}return}function z2($){if($&&typeof $==="object"&&typeof $.openSession==="function")return $;return}function X2($){if($&&typeof $==="object"){let J=$.list;if(J&&typeof J.getSnapshot==="function")return $}return}function L6($){if(O6||typeof $!=="object"||$===null)return;O6=!0;let J=$;if(typeof J.inject!=="function")return;try{J.inject(["sessions","uiWorkspace"],(Z)=>{r=z2(A6(Z,"uiWorkspace")),Z0=X2(A6(Z,"sessions"))})}catch{}}function E6(){return r!==void 0}function k6($){if(r?.openSession===void 0)return!1;try{return r.openSession($),!0}catch{return!1}}function V2(){try{return Z0?.list?.getSnapshot?.()}catch{return}}async function q2($,J){try{await navigator.clipboard.writeText($),J.textContent="session id copied",J.setAttribute("data-flash","1")}catch{J.textContent="copy failed — select the id text above"}window.setTimeout(()=>{J.textContent="",J.removeAttribute("data-flash")},2500)}function C6($,J,Z){let Q=G0(J);if(Q.length===0)return;let X=document.createElement("div");X.className="hvb-session-open";let z=document.createElement("div");z.className="hvb-section-title",z.textContent="connected session",X.appendChild(z);let q=(K=!1)=>{if(K&&!X.isConnected)return;let j=V2();X.textContent="",X.appendChild(z);for(let Y of Q){let W=_6(Y.id,j);if(!W.known&&!j&&Z0!==void 0)W.note="session catalog still loading";let M=document.createElement("div");M.className="hvb-session-row";let P=document.createElement("span");if(P.className="hvb-session-role mono",P.textContent=Y.role==="owner"?"owner":Y.role==="group"?"group":Y.role==="released"?"released":"history",M.appendChild(P),W.known&&r!==void 0){if(W.running){let I=document.createElement("span");I.className="hvb-session-dot",I.title="running right now (per the live session list)",M.appendChild(I)}let x=document.createElement("button");x.type="button",x.className="hvb-session-open-btn",x.textContent="Open ⇢",x.title=`open ${Y.id} in the dsh web app (switches the main panel to this session's conversation)`,x.addEventListener("click",()=>{let I=M.querySelector(".hvb-session-note");try{r?.openSession?.(Y.id),Z?.()}catch(u){if(I)I.textContent=`open failed: ${u instanceof Error?u.message:String(u)}`}}),M.appendChild(x)}let U=document.createElement("span");U.className="hvb-session-title",U.textContent=W.title,U.title=Y.id,M.appendChild(U);let A=document.createElement("span");if(A.className="hvb-session-note",W.note)A.textContent=W.note;M.appendChild(A);let D=document.createElement("button");D.type="button",D.className="hvb-session-copy mono",D.textContent="⧉",D.title=`copy the full session id (${Y.id})`,D.addEventListener("click",()=>void q2(Y.id,A)),M.appendChild(D),X.appendChild(M)}if(Q.length>0&&!Z0){let Y=document.createElement("div");Y.className="hvb-session-note",Y.textContent="session catalog unavailable in this composition — id copy still works",X.appendChild(Y)}};q();let V;V=Z0?.list?.subscribe?.(()=>{if(!X.isConnected){try{V?.()}catch{}return}q(!0)}),$.appendChild(X)}var r,Z0,O6=!1;var U0=()=>{};async function W2($,J){try{await navigator.clipboard.writeText($),J.textContent="session id copied",J.setAttribute("data-flash","1")}catch{J.textContent="copy failed — select the id text above"}window.setTimeout(()=>{J.textContent="",J.removeAttribute("data-flash")},2500)}function K2($){return`session-${($.startsWith("session-")?$.slice(8):$).slice(0,8)}…`}function x6($,J,Z){if(G0(J).length>0)return;if((J.status??"")==="done")return;if(J.paused===!0)return;let Q=document.createElement("div");Q.className="hvb-session-open";let X=document.createElement("div");X.className="hvb-section-title",X.textContent="awaken a new session",Q.appendChild(X);let z=document.createElement("div");z.className="hvb-session-row";let q=document.createElement("button");q.type="button",q.className="hvb-session-open-btn",q.textContent="Awaken ⚑",q.title=`create a REAL dsh session for ${J.id} and run the /awaken flip (host backend must compose board awaken:true; the session starts in this workspace with this item named in its brief)`;let V=document.createElement("span");V.className="hvb-session-note",V.textContent="creates a new top-level session owned by this item's brief";let K=!1;q.addEventListener("click",()=>{if(K)return;K=!0,q.setAttribute("disabled","1"),V.textContent="awakening — creating the session and running the /awaken flip…";let Y=JSON.stringify({itemId:J.id,hint:J.title});fetch(Y2,{method:"POST",headers:{"content-type":"application/json"},body:Y}).then(async(W)=>{let M=null;try{M=await W.json()}catch{M=null}if(M===null){V.textContent=`awaken failed: non-JSON response (HTTP ${W.status}) — check the host log; nothing was assumed`;return}j(M)}).catch((W)=>{V.textContent=`awaken failed: ${W instanceof Error?W.message:String(W)} — the route is unreachable from this surface; is the board served by the dsh host? Nothing was assumed`}).finally(()=>{K=!1,q.removeAttribute("disabled")})});let j=(Y)=>{if(z.textContent="",Y.ok!==!0){z.appendChild(q);let D=Y.code?`${Y.code}: `:"";V.textContent=`${D}${Y.error}`,z.appendChild(V);return}let W=document.createElement("span");if(W.className="hvb-session-role mono",W.textContent="created",z.appendChild(W),Y.awakened.ok===!0&&E6()){let D=document.createElement("button");D.type="button",D.className="hvb-session-open-btn",D.textContent="Open ⇢",D.title=`open ${Y.sessionId} in the dsh web app (switches the main panel to this session's conversation)`,D.addEventListener("click",()=>{k6(Y.sessionId),Z?.()}),z.appendChild(D)}let P=document.createElement("span");P.className="hvb-session-title",P.textContent=K2(Y.sessionId),P.title=Y.sessionId,z.appendChild(P);let H=document.createElement("button");H.type="button",H.className="hvb-session-copy mono",H.textContent="⧉",H.title=`copy the full session id (${Y.sessionId})`,H.addEventListener("click",()=>void W2(Y.sessionId,V)),z.appendChild(H);let U=document.createElement("span");U.className="hvb-session-note";let A=Y.awakened.ok?Y.awakened.text:`flip issue — ${Y.awakened.text}`;U.textContent=A.length>160?`${A.slice(0,160)}…`:A,z.appendChild(U)};z.appendChild(q),z.appendChild(V),Q.appendChild(z),$.appendChild(Q)}var Y2="/api/hive-board/awaken";var R6=t(()=>{U0()});var b6={};Y9(b6,{openDrawer:()=>T0,bindItemDrawer:()=>S0,ITEM_URL:()=>S6,ITEM_MAX_BYTES:()=>f6,DRAWER_CSS:()=>b0});function M0($){if(!$)return"—";let J=new Date($);if(isNaN(J.getTime()))return $;return J.toISOString().slice(0,16).replace("T"," ")}function N($,J,Z){let Q=document.createElement($);if(J)Q.className=J;if(Z!==void 0)Q.textContent=Z;return Q}function j2(){let $=document.getElementById(R0);if($)return $;$=document.createElement("div"),$.id=R0,$.setAttribute("hidden",""),$.setAttribute("role","dialog"),$.setAttribute("aria-modal","false"),$.appendChild(f0());let J=document.createElement("div");return J.id=I0,J.setAttribute("hidden",""),J.addEventListener("click",()=>z0()),document.body.appendChild(J),document.body.appendChild($),$}function z0(){document.getElementById(R0)?.setAttribute("hidden",""),document.getElementById(I0)?.setAttribute("hidden","")}function S0(){if(I6||typeof document>"u")return;I6=!0,document.addEventListener("keydown",($)=>{if($.key==="Escape")z0()}),document.addEventListener("click",($)=>{let J=$.target;if(!(J instanceof Element))return;let Z=J.closest("a.open-link");if(Z instanceof HTMLAnchorElement){$.preventDefault();let V=Z.closest('[data-key^="wi:"]')?.getAttribute("data-key");if(V)T0(V.slice(3));return}let Q=J.closest('[data-key^="wi:"]');if(!Q)return;if(J.closest("a,button,input,textarea,select,form"))return;let z=(Q.getAttribute("data-key")??"").slice(3);if(z)T0(z)},!1)}function f0(){let $=N("button","hvb-drawer-close","×");return $.type="button",$.title="close the item detail (Esc works too)",$.addEventListener("click",z0),$}async function T0($){let J=j2();J.textContent="",J.appendChild(f0());let Z=N("div","hvb-drawer-head mono");Z.appendChild(N("span","hvb-wi-id",$)),Z.appendChild(N("span","meta","loading…")),J.appendChild(Z),document.getElementById(I0)?.removeAttribute("hidden"),J.removeAttribute("hidden");try{let Q=await fetch(`${S6}?id=${encodeURIComponent($)}`,{headers:{accept:"application/json"}});if(!Q.ok){x0(J,$,`HTTP ${Q.status}`);return}let X=await Q.json();if(!X||X.ok!==!0||!X.item){x0(J,$,X?.missing?.join(", ")??"unknown reason");return}U2(J,X.item,X)}catch(Q){x0(J,$,Q instanceof Error?Q.message:String(Q))}}function x0($,J,Z){let Q=N("div","hvb-drawer-body");Q.appendChild(N("div","meta",`${J} is not on the board (${Z}). It may have been dissolved or the board moved — hit the 15 s lane refresh and retry. Nothing was written; nothing was assumed.`)),$.appendChild(Q)}function G2($){let J=N("div","hvb-chip-row"),Z=[[$.status,`hvb-chip status-${$.status}`],[$.priority,`hvb-chip prio-${$.priority}`],...$.paused?[["paused","hvb-chip status-paused"]]:[]];for(let[Q,X]of Z)J.appendChild(N("span",X,Q));return J}function g($,J){let Z=N("div","hvb-face-row");return Z.appendChild(N("span","mono dim",$)),Z.appendChild(N("span","mono",J&&J.length?J:"—")),Z}function Q0($){return N("div","hvb-section-title",$)}function U2($,J,Z){$.textContent="",$.appendChild(f0());let Q=F6(J.title),X=N("div","hvb-drawer-head"),z=N("div","hvb-drawer-title-row"),q=N("h3","hvb-drawer-title",Q.display);if(q.title=Q.raw,z.appendChild(q),Q.raw_){let P=document.createElement("span");P.innerHTML=P6,z.appendChild(P.firstChild)}X.appendChild(z),X.appendChild(G2(J)),$.appendChild(X);let V=N("div","hvb-face mono");if(V.appendChild(g("id",J.id)),V.appendChild(g("owner",J.owner_session)),V.appendChild(g("group",J.group_id)),V.appendChild(g("origin",J.origin)),V.appendChild(g("created",M0(J.created))),V.appendChild(g("updated",M0(J.updated))),V.appendChild(g("recency",J.recency)),V.appendChild(g("spec",J.spec_hash)),J.released_sessions&&J.released_sessions.length>0)V.appendChild(g("released",J.released_sessions.join(", ")));if(J.dream_id)V.appendChild(g("dream",J.dream_id));$.appendChild(V),C6($,J,z0),x6($,J,z0);let K=J.problems??[];if(K.length>0){let P=N("div","hvb-problems");P.appendChild(Q0("⚠ invariant problems (detection only — SCHEMA §3, WI-071)"));for(let H of K)P.appendChild(N("div","hvb-problem mono",H));$.appendChild(P)}if(J.subtasks&&J.subtasks.length>0){let P=N("div","hvb-subtasks");P.appendChild(Q0(`subtasks (${J.subtasks.filter((H)=>H.status==="completed").length}/${J.subtasks.length})`));for(let H of J.subtasks){let U=N("div","hvb-subtask-row");U.appendChild(N("span","mono hvb-subtask-icon",H.status==="completed"?"☑":H.status==="in_progress"?"▸":H.status==="cancelled"?"✕":"○")),U.appendChild(N("span",void 0,H.content)),P.appendChild(U)}$.appendChild(P)}let j=J.todo_mirror??[];if(j.length>0){let P=N("div","hvb-mirror");P.appendChild(Q0(`todo mirror (${j.length}${J.todo_mirror_updated?` · updated ${M0(J.todo_mirror_updated)}`:""})`));for(let H of j){let U=N("div","hvb-mirror-row"),A=String(H.state??H.status??"");U.appendChild(N("span","mono hvb-subtask-icon",A==="completed"?"☑":A==="in_progress"?"▸":"○")),U.appendChild(N("span",void 0,typeof H.content==="string"?H.content:JSON.stringify(H))),P.appendChild(U)}$.appendChild(P)}let Y=J.transitions??[];if(Y.length>0){let P=N("div","hvb-history");P.appendChild(Q0(`history (${Y.length})`));let H=Y.slice(0,T6);for(let U of H){let A=N("div","hvb-history-row mono"),D=U.absorbed?`${U.from??"∅"} ⇢ ${U.to} (absorbed ${U.absorbed})`:`${U.from??"∅"} ⇢ ${U.to}`;A.appendChild(N("span","meta",M0(U.at))),A.appendChild(N("span",void 0,D)),A.appendChild(N("span","meta",U.by+(U.session?` · ${U.session}`:"")+(U.superseded?` · spec ${U.superseded} superseded`:""))),P.appendChild(A)}if(Y.length>H.length)P.appendChild(N("div","meta",`+ ${Y.length-H.length} older transitions not shown (drawer cap ${T6} — nothing dropped from the record; the board file keeps them all)`));$.appendChild(P)}let W=N("div","hvb-spec");W.appendChild(Q0("spec"));let M=N("pre","mono hvb-spec-body",J.body);if(M.setAttribute("tabindex","0"),W.appendChild(M),Z.truncated)W.appendChild(N("div","meta",`spec truncated for display at ${f6} chars (full spec is ${Z.bodyBytes??"?"} chars — served from the board file; this is a DISPLAY cap, the file is untouched)`));$.appendChild(W),$.appendChild(N("div","meta hvb-drawer-foot","read-only depth view — the board's write path stays sealed behind the hive_board_* tools (WI-062)"))}var S6="/api/hive-board/item",R0="hvb-drawer",I0="hvb-drawer-scrim",T6=50,f6=1e4,I6=!1,b0=`
/* ── item drawer (WI-062 slice 3b; authored — reuse of the ported palette) ── */
#hvb-drawer-scrim{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9990}
#hvb-drawer{position:fixed;top:0;right:0;height:100vh;width:min(560px,94vw);background:#161b22;border-left:1px solid #30363d;z-index:9991;overflow-y:auto;box-sizing:border-box;padding:14px 16px 28px;font-size:12.5px;line-height:1.45;color:#e6edf3}
#hvb-drawer .hvb-drawer-close{position:sticky;top:0;float:right;background:#21262d;color:#8b949e;border:1px solid #30363d;border-radius:6px;width:26px;height:26px;font-size:15px;cursor:pointer;z-index:2}
#hvb-drawer .hvb-drawer-close:hover{color:#e6edf3}
#hvb-drawer .hvb-drawer-id,.hvb-wi-id{color:#3fb950;font-weight:600}
#hvb-drawer .hvb-drawer-head{margin:2px 0 10px}
#hvb-drawer .hvb-drawer-title-row{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
#hvb-drawer .hvb-drawer-title{margin:0;font-size:14.5px;overflow-wrap:anywhere}
#hvb-drawer .raw-title-chip{color:#d29922;font-size:11px;border:1px solid #30363d;border-radius:8px;padding:0 6px}
#hvb-drawer .hvb-chip-row{display:flex;gap:6px;margin-top:6px;flex-wrap:wrap}
#hvb-drawer .hvb-chip{border:1px solid #30363d;border-radius:8px;padding:0 8px;font-size:11px;color:#8b949e}
#hvb-drawer .hvb-chip.status-in_progress{color:#3fb950;border-color:#3fb950}
#hvb-drawer .hvb-chip.prio-high{color:#f85149;border-color:#f85149}
#hvb-drawer .hvb-chip.status-paused{color:#d29922;border-color:#d29922}
#hvb-drawer .hvb-face{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin:10px 0;padding:8px 10px;background:#0d1117;border:1px solid #21262d;border-radius:8px}
#hvb-drawer .hvb-face .dim{color:#8b949e}
#hvb-drawer .hvb-section-title{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#8b949e;margin:14px 0 4px}
#hvb-drawer .hvb-problem{color:#d29922;margin:2px 0;overflow-wrap:anywhere}
#hvb-drawer .hvb-subtask-row,#hvb-drawer .hvb-mirror-row,#hvb-drawer .hvb-history-row{display:flex;gap:8px;margin:2px 0;align-items:baseline}
#hvb-drawer .hvb-subtask-icon{color:#8b949e}
#hvb-drawer .hvb-history-row{overflow-wrap:anywhere}
#hvb-drawer .hvb-spec-body{background:#0d1117;border:1px solid #21262d;border-radius:8px;padding:10px;margin:4px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:46vh;overflow-y:auto;font-size:11.5px}
#hvb-drawer .hvb-drawer-foot{margin-top:14px}
#hvb-drawer .meta,#hvb-drawer .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
#hvb-drawer .meta{color:#8b949e;font-size:11px}
/* ── WI-087 connected-session affordance (same palette, drawer-scoped) ── */
#hvb-drawer .hvb-session-open{margin:10px 0;padding:8px 10px;background:#0d1117;border:1px solid #21262d;border-radius:8px}
#hvb-drawer .hvb-session-open .hvb-section-title{margin:0 0 6px}
#hvb-drawer .hvb-session-row{display:flex;gap:8px;align-items:center;margin:2px 0;flex-wrap:wrap}
#hvb-drawer .hvb-session-role{color:#8b949e;font-size:11px;flex:0 0 auto}
#hvb-drawer .hvb-session-open-btn{background:#21262d;color:#3fb950;border:1px solid #30363d;border-radius:6px;padding:1px 8px;font-size:11px;cursor:pointer;flex:0 0 auto}
#hvb-drawer .hvb-session-open-btn:hover{border-color:#3fb950;color:#56d364}
#hvb-drawer .hvb-session-copy{background:#21262d;color:#8b949e;border:1px solid #30363d;border-radius:6px;padding:1px 6px;font-size:11px;cursor:pointer;flex:0 0 auto}
#hvb-drawer .hvb-session-copy:hover{color:#e6edf3;border-color:#8b949e}
#hvb-drawer .hvb-session-title{color:#e6edf3;font-size:11.5px;overflow-wrap:anywhere}
#hvb-drawer .hvb-session-note{color:#8b949e;font-size:11px;overflow-wrap:anywhere}
#hvb-drawer .hvb-session-note[data-flash="1"]{color:#3fb950}
#hvb-drawer .hvb-session-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:#3fb950}
@media (prefers-reduced-motion: reduce){#hvb-drawer .hvb-session-dot{animation:none}}
/* ── WI-064 awaken affordance (same palette; reuses hvb-session-open-btn) ── */
#hvb-drawer .hvb-session-open-btn[disabled]{color:#8b949e;border-color:#21262d;cursor:default}
`;var B0=t(()=>{N6();U0();R6()});function i0($){let J=new Set;for(let Z of $.transitions){if(Z.superseded!==void 0)continue;if(Z.session&&Z.session!==$.owner_session)J.add(Z.session)}return[...J]}function a0($){return $.transitions.filter((J)=>typeof J.superseded==="string"&&J.superseded!=="").map((J)=>({at:J.at,by:J.by,...J.session?{session:J.session}:{},supersededHash:J.superseded}))}function s0($){return $.transitions.filter((J)=>typeof J.absorbed==="string"&&J.absorbed!=="").map((J)=>({id:J.absorbed,at:J.at}))}O0();function w($){let J="";for(let Z of $.transitions)if(Z.at&&Z.at>J)J=Z.at;return J||$.updated}function e0($){let J=0,Z=0,Q=0,X=0,z=null;for(let q of $)switch(q.status){case"completed":J++;break;case"in_progress":if(Z++,z===null)z=q.content;break;case"pending":Q++;break;case"cancelled":X++;break}return{total:$.length,completed:J,inProgress:Z,pending:Q,cancelled:X,current:z}}var E={field:"#0d1117",panel:"#161b22",border:"#30363d",edge:"#30363d",node:"#484f58",strata:"#30363d",divider:"#8b949e",amber:"#d29922",red:"#f85149"},i2=E.field,R={cx:32,cy:32},q0=[[0,-19],[13,-13],[19,0],[13,13],[0,19],[-13,13],[-19,0],[-13,-13]].map(([$,J])=>[R.cx+$,R.cy+J]);function j9($){return $%2?1.1:1.6}function G9([$,J]){let{cx:Z,cy:Q}=R,X=$-Z,z=J-Q,q=(V)=>Math.round(V*100)/100;return`${$},${J} ${q(Z+X*0.45+z*0.22)},${q(Q+z*0.45-X*0.22)} ${q(Z+X*0.45-z*0.22)},${q(Q+z*0.45+X*0.22)}`}var $6=[0,2,4,6];function J6($){return $==="intervene"?E.red:$==="active"?E.amber:E.node}function A0($,J={}){let{idPrefix:Z="hbf",animate:Q=!1,size:X,title:z}=J,q=J6($.session),V=$.session==="quiet"?0:Math.min(Math.max($.count,1),$6.length),K=new Set($6.slice(0,V)),j=Q?' class="hot"':"",Y=$.dreaming?`<circle cx="${R.cx}" cy="${R.cy}" r="23.5" fill="none" stroke="${E.amber}" stroke-width="2.6" stroke-dasharray="4 3" opacity=".9"${$.dreaming&&Q?' class="dream"':""}/>`:`<circle cx="${R.cx}" cy="${R.cy}" r="22" fill="none" stroke="${E.divider}" stroke-width="1.6" opacity=".6"/>`,W="";for(let U=0;U<q0.length;U++){let A=K.has(U),[D,x]=q0[U];W+=`<line x1="${R.cx}" y1="${R.cy}" x2="${D}" y2="${x}" stroke="${A?q:E.node}" stroke-width="${j9(U)}"${A?j:""}/>`}for(let U=0;U<q0.length;U++){let A=K.has(U);W+=`<polygon points="${G9(q0[U])}" fill="${A?q:E.node}"${A?j:""}/>`}W+=`<circle cx="${R.cx}" cy="${R.cy}" r="2.4" fill="${E.divider}"/>`;let M=X?` width="${X}" height="${X}"`:"",P=z?' role="img"':' aria-hidden="true"',H=z?`<title>${z}</title>`:"";return`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"${M}${P}>`+H+`<rect x="4" y="4" width="56" height="56" rx="12" fill="${E.panel}" stroke="${E.border}" stroke-width="1.5"/><g>${Y}${W}</g></svg>`}var Y0=[[0,-14],[12,0],[0,14],[-12,0]].map(([$,J])=>[R.cx+$,R.cy+J]);function U9($){let{cx:J,cy:Z}=R,Q=J6($.session),X=$.session==="quiet"?0:Math.min(Math.max($.count,1),4),z=$.dreaming?`<circle cx="${J}" cy="${Z}" r="19.5" fill="none" stroke="${E.amber}" stroke-width="3.6" stroke-dasharray="5 3" opacity=".95"/>`:`<circle cx="${J}" cy="${Z}" r="18" fill="none" stroke="${E.divider}" stroke-width="2.6" opacity=".55"/>`,q="";for(let V=0;V<Y0.length;V++){let K=V<X,[j,Y]=Y0[V];q+=`<line x1="${J}" y1="${Z}" x2="${j}" y2="${Y}" stroke="${K?Q:E.node}" stroke-width="5"/>`}for(let V=0;V<Y0.length;V++){let K=V<X,[j,Y]=Y0[V],W=j-J,M=Y-Z;q+=`<polygon points="${j},${Y} ${J+W*0.5+M*0.34},${Z+M*0.5-W*0.34} ${J+W*0.5-M*0.34},${Z+M*0.5+W*0.34}" fill="${K?Q:E.node}"/>`}return q+=`<circle cx="${J}" cy="${Z}" r="2.2" fill="${E.divider}"/>`,`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect x="3" y="3" width="58" height="58" rx="13" fill="${E.panel}" stroke="${E.border}" stroke-width="2"/>`+z+q+"</svg>"}function L0($,J={}){let{idPrefix:Z="hbr"}=J;return U9($)}function Z6($,J={}){let Z=typeof J.size==="number"&&isFinite(J.size)?J.size:20,Q=J.active===!0,X=$.session==="intervene",z=X?E.red:$.dreaming?E.amber:"currentColor",q=$.dreaming?`<circle cx="32" cy="32" r="22" fill="none" stroke="${E.amber}" stroke-width="3.5" stroke-dasharray="7 5"/>`:`<circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="3.5" opacity="${Q?".95":".75"}"/>`,V='<polygon points="56,32 32,37 8,32 32,27" fill="currentColor" opacity=".8"/>',K=`<polygon points="32,8 37,32 32,56 27,32" fill="${X?E.red:"currentColor"}" opacity="${X?"1":".95"}"/>`,j=`<circle cx="32" cy="32" r="3.5" fill="transparent" stroke="${z}" stroke-width="2.5"/>`;return`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${Z}" height="${Z}">`+q+'<polygon points="56,32 32,37 8,32 32,27" fill="currentColor" opacity=".8"/>'+K+j+"</svg>"}function G($){return $.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;")}function l($,J){return $.length>J?$.slice(0,J-1)+"…":$}function $0($){if(!$)return"—";let J=new Date($);return Number.isNaN(J.getTime())?$:J.toISOString().replace("T"," ").slice(0,16)+"Z"}function M9($){let J=$==="unknown"?"build unknown":`build ${G($)}`,Z=$==="unknown"?"git unavailable — running build could not be identified":"server build SHA — HEAD of the HIVE plugin repo, which ships this viewer";return`<span id="build-badge" class="build-badge" data-server-sha="${G($)}" title="${G(Z)}">${J}</span>`}function B9($,J){if(!$)return"absent";if(!J.available)return"unknown";return J.persistedIds.includes($)?"exists":"absent"}function H9($,J,Z){if(!$)return"";return`<a class="open-link" href="${G(`${J}/?session=${$}`)}" target="_blank" rel="noopener" title="open in web GUI">Open ↗</a>`}var F9={completed:"✓",in_progress:"▸",pending:"○",cancelled:"✕"};function P9($){if($.length===0)return"";let J=$.filter((Q)=>Q.status==="completed").length,Z=$.map((Q)=>`<li class="st st-${G(Q.status)}"><span class="st-icon">${F9[Q.status]??"?"}</span>${G(l(Q.content,70))}</li>`).join("");return`<div class="lane"><span class="lane-count">${J}/${$.length}</span><ul>${Z}</ul></div>`}var N9={completed:"✓",in_progress:"▸",pending:"○",cancelled:"✕"};function D9($){if(!$||$.source==="none"||$.todos.length===0)return"";let J=e0($.todos),Z=J.total-J.cancelled,Q=Z>0?Math.round(J.completed/Z*100):0,X=$.source==="mirror"?' <span class="todo-cached" title="session not reachable now — showing the last mirrored snapshot (may lag)">cached</span>':"",z=J.current?`<div class="todo-current" title="${G(J.current)}"><span class="st-icon">▸</span>${G(l(J.current,72))}</div>`:J.inProgress===0&&J.pending>0?`<div class="todo-current dim">${J.pending} pending — none in progress</div>`:"",q=$.todos.map((V)=>`<li class="st st-${G(V.status)}"><span class="st-icon">${N9[V.status]??"?"}</span>${G(l(V.content,70))}</li>`).join("");return`<div class="todos" title="owning session TodoWrite progress (WI-038)">
    <div class="todo-head">
      <span class="todo-label">activity</span>
      <span class="todo-count mono">${J.completed}/${Z}</span>${X}
      <div class="todo-bar"><div class="todo-bar-fill" style="width:${Q}%"></div></div>
    </div>
    ${z}
    <details class="todo-list"><summary>${$.todos.length} todo${$.todos.length===1?"":"s"}</summary><ul>${q}</ul></details>
  </div>`}function _9($){let J=a0($);if(J.length===0)return"";let Z=J[J.length-1],Q=J.map((z)=>{let q=z.session?` <span class="mono dim">${G(z6(z.session))}</span>`:"",V=`superseded body — board/${$.id}/${z.supersededHash}.md`;return`<li><span class="mono dim">${G($0(z.at))}</span> ${G(z.by)}${q} <span class="mono dim" title="${G(V)}">${G(z.supersededHash)}</span></li>`}).join("");return`<details class="revisions"><summary>spec revised ${J.length===1?"once":`${J.length}×`}<span class="dim"> · latest ${G($0(Z.at))}</span></summary><ul>${Q}</ul></details>`}function O9($,J,Z){let Q=[],X=i0($);if(X.length>0){let z=X.map((q)=>B9(q,Z)==="exists"?`<a href="${G(`${J}/?session=${q}`)}" target="_blank" rel="noopener" class="mono">${G(q)}</a>`:`<span class="mono" title="session not available here">${G(q)}</span>`).join(", ");Q.push(`previously attempted in ${z}`)}for(let z of s0($))Q.push(`absorbed <span class="mono">${G(z.id)}</span> at bind${z.at?` (${$0(z.at)})`:""}`);if(Q.length===0)return"";return`<div class="lineage">${Q.join(" · ")}</div>`}function z6($){return $.length>16?$.slice(0,16)+"…":$}function X6($,J){if(!$)return"";let Z=J.actionRequired[$];if(!Z)return"";let Q=[];if(Z.awaitingQuestion){let X=Z.questionCount>1?` (${Z.questionCount})`:"",z=Z.questionHeader?`the owning session is asking: "${Z.questionHeader}" — answer it in the session (WI-043)`:"the owning session is waiting on an answer to a question (WI-043)";Q.push(`<span class="badge badge-action badge-action-question" title="${G(z)}">❓ needs answer${X}</span>`)}if(Z.awaitingPermission){let X=Z.permissionCount>1?` (${Z.permissionCount})`:"";Q.push(`<span class="badge badge-action badge-action-permission" title="the owning session is waiting on a command/permission approval (WI-043)">✋ needs approval${X}</span>`)}return Q.join(" ")}function V6($,J){if(!$)return"";let Z=J.actionRequired[$];if(Z&&(Z.awaitingQuestion||Z.awaitingPermission))return"";let Q=J.sessionStatus[$];if(!Q)return"";switch(Q){case"busy":return'<span class="badge badge-status badge-status-busy" title="the owning session is actively processing (WI-044)">⚙ working</span>';case"retry":return'<span class="badge badge-status badge-status-retry" title="the owning session hit a provider error and is retrying (WI-044)">⟳ retrying</span>';case"idle":return`<span class="badge badge-status badge-status-idle" title="the owning session is idle — not currently processing (this is NOT 'done'; completion is dream/column-driven) (WI-044)">✓ idle</span>`}}function c($,J,Z){return` data-confirm="1" data-confirm-severity="${$}" data-confirm-title="${G(J)}" data-confirm-body="${G(Z)}"`}function A9($,J){let Z=J.decisions[$.id];if(!Z)return"";let Q=`<input type="hidden" name="id" value="${G($.id)}">`;if(Z.kind==="fresh"&&J.sessionBackend==="unconfigured")return'<div class="actions"><span class="act disabled" title="opencode server not configured (--opencode-url / OPENCODE_SERVER_PASSWORD) — session creation unavailable">Start ⏻</span></div>';if(Z.kind==="refuse")return`<div class="actions"><span class="act disabled" title="${G(`${Z.reason}: ${Z.detail}`)}">Promote</span></div>`;if(Z.kind==="fresh")switch(Z.reason){case"never-owned":return`<div class="actions"><form method="post" action="/transitions/start"${c("start","Start a session?","This creates a fresh top-level HIVE session, binds it, and runs /awaken seeded with the spec. Confirm to proceed.")}>${Q}<button class="act act-start" title="create a fresh top-level session, bind it, auto-/awaken seeded with the spec (§5.3c)">Start</button></form></div>`;case"spec-changed":return`<div class="actions"><form method="post" action="/transitions/promote"${c("start","Start a fresh session? (spec edited)","The spec was edited after this item was demoted, so promotion creates a FRESH session (the edit is the decision, Q13) — the previous session is not reattached. Confirm to proceed.")}>${Q}<button class="act act-start" title="spec was edited after demote — promotion creates a FRESH session (Q13: the edit is the decision)">Start fresh session (spec edited)</button></form></div>`;case"done-never-owned":return`<div class="actions"><form method="post" action="/transitions/promote"${c("start","Reopen as a fresh session?","This item was marked done without ever owning a session. Promotion un-does the done state (done→todo) and starts a FRESH session (Q16). Confirm to proceed.")}>${Q}<button class="act act-start" title="done without a session — promote un-does the item (done→todo) then starts a fresh session (Q16)">Reopen as fresh session</button></form></div>`}let z=Z.reason==="done-reopen",q=z?"Reopen — re-attach original session":`Re-attach ${z6(Z.sessionID)} (spec unchanged)`;return`<div class="actions"><form method="post" action="/transitions/promote"${z?c("start","Reopen this item?","This re-opens the item and RE-ATTACHES its original owning session by id — a deep link only; /awaken is never re-run (invariant 4). Confirm to proceed."):c("start","Re-attach session?","This re-opens the existing owning session (deep link only; /awaken is not re-run). Confirm to proceed.")}>${Q}<button class="act" title="re-attaches ${G(Z.sessionID)} — deep link only, /awaken is NEVER re-run (invariant 4)">${G(q)}</button></form></div>`}function L9($,J){if($.status!=="in_progress")return A9($,J);let Z=[],Q=`<input type="hidden" name="id" value="${G($.id)}">`;if(Z.push($.paused?`<form method="post" action="/transitions/unpause">${Q}<button class="act" title="resume — same owning session">Unpause</button></form>`:`<form method="post" action="/transitions/pause">${Q}<button class="act" title="park it; resume the same session later (§5.5)">Pause</button></form>`),Z.push(`<form method="post" action="/transitions/demote"${c("warn","Demote this item?","This detaches and TOMBSTONES the owning session. The idea becomes fluid again and the session will not be reattached. Confirm to proceed.")}>${Q}<select name="to" class="act-select"><option value="todo">todo</option><option value="backlog">backlog</option></select><button class="act act-warn" title="true demote: detach + tombstone the session; the idea is fluid again (§5.5)">Demote</button></form>`),!$.paused)Z.push(`<form method="post" action="/transitions/done-without-dream"${c("warn","Mark done without a dream?","This is a terminal state and skips dreamtime — no artifacts will be linked and no consolidation happens (§5.4). Confirm to proceed.")}>${Q}<button class="act" title="manual done — skips dreamtime, badged no-dream (§5.4)">Done (no dream)</button></form>`);return`<div class="actions">${Z.join("")}</div>`}function Q6($){return`<details class="create" data-key="create:${$}"><summary>+ new item</summary>
  <form method="post" action="/transitions/create" class="create-form">
    <input type="hidden" name="status" value="${$}">
    <input name="title" placeholder="title" required>
    <select name="priority"><option value="medium">medium</option><option value="high">high</option><option value="low">low</option></select>
    <input name="tags" placeholder="tags, comma-separated">
    <textarea name="body" rows="3" placeholder="spec / notes (markdown)"></textarea>
    <button type="submit">Create in ${$}</button>
  </form></details>`}function E9($,J){let{guiBaseUrl:Z,mirror:Q,writesEnabled:X}=J,z=[],q=X6($.owner_session,J);if(q)z.push(q);let V=V6($.owner_session,J);if(V)z.push(V);if($.priority)z.push(`<span class="chip chip-prio-${G($.priority)}">${G($.priority)}</span>`);for(let W of $.tags)z.push(`<span class="chip">${G(W)}</span>`);if($.paused)z.push('<span class="badge badge-paused" title="parked — resume the same session (§5.5)">paused</span>');if($.done_without_dream)z.push('<span class="badge badge-nodream" title="done without a dream — consolidation skipped (§5.4)">no-dream</span>');for(let W of $.problems)z.push(`<span class="badge badge-problem" title="${G(W)}">⚠ invariant</span>`);let K=$.artifacts.length>0?`<div class="cap-desc">produced: ${$.artifacts.map((W)=>`<span class="chip mono">${G(W)}</span>`).join(" ")}${$.dream_id?` <span class="dim mono">(${G($.dream_id)})</span>`:""}</div>`:$.dream_id?`<div class="cap-desc dim mono">dream: ${G($.dream_id)}</div>`:"",j=$.body?`<details class="spec"><summary>spec</summary><div class="spec-body">${G(l($.body,600))}</div></details>`:"",Y=t0($.title,$.owner_session,Q.sessionTitles);return`<div class="card wi ${$.paused?"paused":""}" data-key="wi:${G($.id)}">
    <div class="cap-head">
      <span class="mono dim">${G($.id)}</span>
      <span class="cap-name">${G(l(Y,90))}</span>
      ${H9($.owner_session,Z,Q)}
    </div>
    <div class="chips">${z.join(" ")}</div>
    ${P9($.subtasks)}
    ${D9(J.todoSubStates[$.id])}
    ${K}
    ${_9($)}
    ${O9($,Z,Q)}
    ${j}
    ${X?L9($,J):""}
  </div>`}function k9($,J){let Z=X6($.id,J),Q=V6($.id,J),X=[Z,Q].filter(Boolean).join(" ");return`<div class="card session-only" data-key="ses:${G($.id)}">
    <div class="cap-head">
      <span class="cap-name">${G(l($.title,80))}</span>
      <a class="open-link" href="${G($.openUrl)}" target="_blank" rel="noopener">Open ↗</a>
    </div>
    ${X?`<div class="chips">${X}</div>`:""}
    <div class="cap-desc mono">${G($.id)}</div>
    <div class="cap-desc dim">session-only — awakened, no work item yet · updated ${$0($.updated)}</div>
  </div>`}function W0($,J,Z=""){return`<div class="col" data-key="col:${G($)}" data-col="${G($)}">
    <div class="col-head"><button type="button" class="col-toggle" data-col-toggle="${G($)}" aria-pressed="false" title="collapse/expand this column (survives refresh)">${G($)} <span class="count">(${J.length})</span><span class="col-toggle-icon" aria-hidden="true">▾</span></button></div>
    <div class="col-body">
      ${Z}
      ${J.length===0?'<div class="empty">—</div>':J.join(`
`)}
    </div>
  </div>`}function C9($){let J=$.map((Z)=>{let Q=Array.isArray(Z.tags)?Z.tags:[];return{id:Z.id,status:Z.status,title:Z.title??"",tags:Q,hay:`${Z.id} ${Z.title??""} ${Q.join(" ")} ${Z.body??""}`.toLowerCase()}});return JSON.stringify(J).replaceAll("</","<\\/")}function x9($,J,Z){let Q=(V)=>E9(V,J),X=[...$.inProgress.map((V)=>({key:w(V),tie:V.id,html:Q(V)})),...$.sessionOnly.map((V)=>({key:V.updated,tie:V.id,html:k9(V,J)}))];X.sort((V,K)=>V.key!==K.key?K.key.localeCompare(V.key):K.tie.localeCompare(V.tie));let z=X.map((V)=>V.html);return`${`<script id="filter-corpus" type="application/json" data-key="filter:corpus">${C9(Z)}</script>`}<div class="kanban">
    ${W0("Backlog",$.backlog.map(Q),J.writesEnabled?Q6("backlog"):"")}
    ${W0("Todo",$.todo.map(Q),J.writesEnabled?Q6("todo"):"")}
    ${W0("In Progress",z)}
    ${W0("Done",$.done.map(Q))}
  </div>`}var q6=`
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { background:#0d1117; color:#c9d1d9; font:14px/1.45 system-ui, sans-serif; margin:0; padding:1.5rem 2rem 4rem; }
h1 { font-size:1.3rem; margin:0; display:flex; align-items:center; gap:.55rem; flex-wrap:wrap; }
h1 .phase { color:#8b949e; font-weight:400; font-size:.85rem; margin-left:.6rem; }
/* The full mark beside the <h1> (icon.ts). Unlike the favicon — which is a
   static data: URI by decision, since browsers won't animate SVG favicons and
   background tabs clamp timers to ~1fps — this is a real element in the
   document, so the lit rose spokes and a dreaming ring may breathe. Motion is
   OPT-IN: everything below sits inside prefers-reduced-motion:no-preference,
   so a user who asked for stillness gets the identical mark, held still. */
.hb-mark { display:inline-flex; flex:0 0 auto; line-height:0; }
.hb-mark svg { display:block; }
@media (prefers-reduced-motion: no-preference) {
  .hb-mark svg .hot { animation:mark-breathe 2.4s ease-in-out infinite; }
  .hb-mark svg .dream { animation:mark-spin 20s linear infinite; transform-box:fill-box; transform-origin:center; }
}
@keyframes mark-breathe { 50% { opacity:.55; } }
/* The dreaming rose ring: a slow 20s rotation — the dashed ring visibly
   creeps around its centre. transform-box:fill-box pins the origin to the
   circle's own centre regardless of where the rose centre sits in the
   viewBox (30, not 32 — a touch high, as candB drew it). */
@keyframes mark-spin { to { transform:rotate(360deg); } }
h2 { font-size:1.05rem; margin:2rem 0 .8rem; border-bottom:1px solid #21262d; padding-bottom:.4rem; }
h2 .count { color:#8b949e; font-weight:400; font-size:.85rem; }
.meta { color:#8b949e; font-size:.8rem; margin-top:.3rem; }
.mono { font-family:ui-monospace, monospace; font-size:.85em; }
.dim { color:#8b949e; }
.build-badge { padding:.02rem .4rem; border-radius:10px; border:1px solid #30363d; background:#161b22; }
.build-badge.stale { color:#f85149; border-color:#f85149; background:#f8514922; font-weight:600; }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(340px,1fr)); gap:.8rem; }
.cap { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.7rem .9rem; }
.cap-head { display:flex; align-items:baseline; gap:.6rem; flex-wrap:wrap; }
.cap-name { font-weight:600; min-width:0; overflow-wrap:anywhere; }
.cap-domain { color:#8b949e; font-size:.75rem; }
.cap-energy { margin-left:auto; font-family:ui-monospace,monospace; font-size:.85rem; }
.cap-energy.dissolve { color:#f85149; } .cap-energy.split { color:#a371f7; }
.cap-energy.healthy { color:#3fb950; } .cap-energy.unknown { color:#8b949e; }
.cap-desc { color:#8b949e; font-size:.78rem; margin-top:.45rem; }
.bar { position:relative; height:8px; background:#21262d; border-radius:4px; margin-top:.55rem; overflow:hidden; }
.bar-fill { height:100%; border-radius:4px; }
.bar-fill.healthy { background:#3fb950; } .bar-fill.dissolve { background:#f85149; }
.bar-fill.split { background:#a371f7; } .bar-fill.unknown { background:#30363d; }
.bar-mark { position:absolute; top:0; bottom:0; width:1px; background:#8b949e88; }
.badge { font-size:.68rem; padding:.05rem .45rem; border-radius:10px; }
.badge-dissolve { background:#f8514922; color:#f85149; border:1px solid #f8514955; }
.badge-split { background:#a371f722; color:#a371f7; border:1px solid #a371f755; }
.tiles { display:flex; gap:.8rem; flex-wrap:wrap; margin-bottom:1rem; }
.tile { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.6rem 1.1rem; min-width:110px; }
.tile .n { font-size:1.5rem; font-weight:700; }
.tile .l { color:#8b949e; font-size:.75rem; }
.tile.insight .n { color:#58a6ff; } .tile.warning .n { color:#d29922; }
.tile.songline .n { color:#3fb950; } .tile.shadow .n { color:#a371f7; }
table { width:100%; border-collapse:collapse; font-size:.82rem; }
th { text-align:left; color:#8b949e; font-weight:500; padding:.3rem .55rem; border-bottom:1px solid #21262d; }
td { padding:.3rem .55rem; border-bottom:1px solid #161b22; vertical-align:top; }
tr.active-dream td { background:#1c2128; }
.intent { color:#b1bac4; }
.status { font-size:.72rem; padding:.05rem .45rem; border-radius:10px; border:1px solid transparent; }
.status.complete { color:#3fb950; border-color:#3fb95055; }
.status.dreaming { color:#d29922; border-color:#d2992255; animation:pulse 1.6s infinite; }
.status.pending { color:#d29922; border-color:#d2992255; }
.status.delivered { color:#58a6ff; border-color:#58a6ff55; }
.status.unknown { color:#8b949e; border-color:#30363d; }
@keyframes pulse { 50% { opacity:.45; } }
.atype, .mtype { font-size:.72rem; padding:.05rem .45rem; border-radius:10px; background:#21262d; }
.atype-insight { color:#58a6ff; } .atype-warning { color:#d29922; }
.atype-songline { color:#3fb950; } .atype-shadow { color:#a371f7; }
.mtype-question { color:#d29922; } .mtype-result { color:#3fb950; }
.mtype-info { color:#58a6ff; } .mtype-request { color:#a371f7; }
.empty { color:#8b949e; font-style:italic; padding:.5rem 0; }
.panel { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.8rem 1rem; margin-bottom:1rem; }
.open-link { margin-left:auto; color:#58a6ff; text-decoration:none; font-size:.8rem; white-space:nowrap; }
.open-link:hover { text-decoration:underline; }
.open-link.disabled { color:#484f58; cursor:not-allowed; }
/* ── Board controls (WI-084): filter bar + collapse strip ───────────────────
   Lives in the page shell OUTSIDE #board-root (I-219) so typed text / focus /
   chip selection survive the 15s poll morph for free. All styling is on the
   controls themselves; the board-side verdicts ride as classes on the cards
   (.filter-hidden / .collapsed above). */
#board-controls { position:sticky; top:0; z-index:50; background:#0d1117; padding:.5rem 0 .6rem; margin-bottom:.4rem; }
/* The whole-controls collapse (mobile-space follow-up): #controls-row is the
   one-line compact strip that is ALWAYS visible (toggle + search + active-
   filter summary); #controls-panel is everything below it. The client toggles
   .controls-collapsed on #board-controls; the class is shell-side so the poll
   morph cannot touch it. No fixed positioning — expanded, the panel is plain
   normal flow and the page scrolls exactly as before; collapsing simply
   returns the space. */
#controls-row { display:flex; align-items:center; gap:.45rem; }
#controls-toggle { flex:0 1 auto; min-width:0; background:#21262d; color:#8b949e; border:1px solid #30363d; border-radius:6px; font-size:.72rem; padding:.25rem .6rem; cursor:pointer; font-family:inherit; white-space:nowrap; }
#controls-toggle:hover { background:#30363d; color:#c9d1d9; }
/* When collapsed, the summary — not the search input — is the row's flexible
   element (flex:1 1 auto): it takes exactly what the toggle + input leave.
   Its own overflow is honest: children wider than the box are clipped by
   overflow:hidden (that's how the query ellipsizes). Priority INSIDE the
   summary: the query text (.summary-q) is the shrinkable element — it can
   shrink to zero and ellipsize; chips, the "+N more" fold and the N/M
   verdict are pinned flex:0 0 auto so the verdict can never be the element
   that disappears (it is the most important one). */
#board-controls.controls-collapsed #controls-row #filter-q { flex:0 1 11rem; }
#board-controls.controls-collapsed #controls-summary { flex:1 1 auto; }
#controls-summary { flex:0 1 auto; min-width:2rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#484f58; font-size:.75rem; display:none; align-items:center; gap:.3rem; }
#controls-summary .tag-chip { cursor:default; flex:0 0 auto; }
/* The query fragment truncates with an ellipsis when space is tight (raw text
   nodes in a flex container do not ellipsize — it needs its own box). */
#controls-summary .summary-q { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* A lone remaining chip gets the same shrink-to-ellipsis treatment as the
   query — the verdict must never be the element clipped off the row. */
#controls-summary .tag-chip.summary-chip-shrink { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
/* The match count never truncates — it is the verdict. */
#controls-summary .summary-n { flex:0 0 auto; }
/* Overflowing active tags fold into this indicator (never clipped, row stays
   one line) — visually quiet, it just says "more than shown". */
#controls-summary .summary-more { flex:0 0 auto; font-size:.68rem; color:#8b949e; border:1px dashed #30363d; border-radius:10px; padding:.1rem .45rem; white-space:nowrap; }
#board-controls.controls-collapsed #controls-panel { display:none; }
#board-controls.controls-collapsed #controls-summary { display:inline-flex; }
#board-controls.controls-collapsed #controls-summary.has-filter { color:#c9d1d9; }
#board-controls:not(.controls-collapsed) #controls-row { margin-bottom:.5rem; }
#filter-bar { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; }
#filter-q { flex:1 1 220px; min-width:160px; background:#161b22; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.85rem; padding:.4rem .6rem; font-family:inherit; }
#filter-q::placeholder { color:#484f58; }
#controls-row #filter-q { flex:1 1 auto; min-width:5rem; }
#filter-tags { display:flex; flex-wrap:wrap; gap:.35rem; align-items:center; }
.tag-chip { background:#21262d; color:#8b949e; border:1px solid #30363d; border-radius:10px; font-size:.7rem; padding:.15rem .55rem; cursor:pointer; }
.tag-chip:hover { background:#30363d; color:#c9d1d9; }
.tag-chip.active { background:#1f6feb; color:#fff; border-color:#388bfd; }
/* The untagged pseudo-chip is visually distinct (dashed) — it is a STRUCTURAL
   filter ("items this corpus cannot tag-reach"), not a real tag (W-019). */
.tag-chip[data-tag="__untagged__"] { border-style:dashed; font-style:italic; }
.tag-chip[data-tag="__untagged__"].active { background:#9e6a03; border-color:#d29922; color:#fff; font-style:normal; }
#filter-clear { background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.72rem; padding:.25rem .6rem; cursor:pointer; }
#filter-clear:hover { background:#30363d; }
/* The "+N more tags" disclosure folds the long tail of a large corpus. It is
   shell-side (outside #board-root) so its open state survives the poll morph
   for free — same reason the whole control bar lives out here. */
#filter-tags-more > summary { font-size:.72rem; color:#58a6ff; cursor:pointer; min-height:auto; display:inline-flex; align-items:center; padding:.15rem .4rem; margin:0; }
#filter-tags-more[open] > summary { margin-bottom:.35rem; }
#filter-tags-more .tag-tail { display:flex; flex-wrap:wrap; gap:.35rem; }
#collapse-strip { display:flex; flex-wrap:wrap; gap:.35rem; margin-top:.5rem; }
#collapse-strip .col-toggle { width:auto; flex:0 0 auto; background:#161b22; border:1px solid #21262d; border-radius:6px; padding:.3rem .6rem; text-transform:none; letter-spacing:0; font-size:.75rem; font-weight:500; }
#collapse-strip .col-toggle .col-toggle-icon { margin-left:.35rem; }
#collapse-strip .col-toggle[aria-pressed="true"] { background:#10141a; color:#6e7681; }
.kanban { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:.8rem; align-items:start; }
.col { background:#10141a; border:1px solid #21262d; border-radius:10px; padding:.6rem; min-height:80px; min-width:0; }
.col-head { padding:.15rem .3rem .5rem; }
/* The collapse toggle is the WHOLE column header (name + count + chevron) —
   one wide, obvious tap target. Rendered as a button so it is keyboard-
   focusable and announces as an action. */
.col-toggle { display:flex; align-items:center; gap:.4rem; width:100%; background:none; border:none; padding:0; margin:0; color:#8b949e; font:inherit; font-weight:600; font-size:.85rem; text-transform:uppercase; letter-spacing:.04em; cursor:pointer; text-align:left; }
.col-toggle .count { color:#8b949e; font-weight:400; }
.col-toggle-icon { margin-left:auto; font-size:.75rem; transition:transform .15s; }
/* Collapsed state: the client toggles .collapsed on the column (and
   aria-pressed on its header button). The body is display:none'd — the column
   KEEPS its grid track and shrinks to its header, which stays readable (name +
   count). Mobile wants it tight; on desktop the collapsed column just narrows. */
.col.collapsed .col-body { display:none; }
.col.collapsed .col-toggle-icon, .col-toggle[aria-pressed="true"] .col-toggle-icon { transform:rotate(-90deg); }
/* Client-side filtering hides cards + empty shells with a class, never by
   removing them — the morph owns the tree; the filter only annotates it. */
.card.filter-hidden { display:none; }
/* All-hidden hint (mobile feedback follow-up): when the filter hides EVERY
   work-item card the board otherwise renders as bare column shells with no
   card-shaped hint. The client stamps .filter-empty on #board-root; the
   empty-shell rows and the Board heading dim so the all-hidden case reads as
   "items exist but are filtered away", not as an empty board. The heading
   text itself names the reason in words (filter.ts stampCount). */
#board-root.filter-empty > h2:first-of-type { opacity:.55; }
#board-root.filter-empty .col .empty { opacity:.3; }
.card { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.6rem .8rem; margin-bottom:.6rem; min-width:0; overflow-wrap:anywhere; }
.card.wi { border-left:3px solid #3fb950; }
.card.wi.paused { opacity:.55; border-left-color:#8b949e; }
.card.session-only { border-left:3px solid #d29922; border-style:solid solid solid dashed; }
.chips { margin-top:.35rem; display:flex; flex-wrap:wrap; gap:.3rem; }
.chip { font-size:.68rem; padding:.05rem .45rem; border-radius:10px; background:#21262d; color:#8b949e; }
.chip-prio-high { color:#f85149; } .chip-prio-medium { color:#d29922; } .chip-prio-low { color:#58a6ff; }
.badge-paused { background:#8b949e22; color:#8b949e; border:1px solid #8b949e55; }
.badge-nodream { background:#d2992222; color:#d29922; border:1px solid #d2992255; }
.badge-problem { background:#f8514922; color:#f85149; border:1px solid #f8514955; }
/* Action-required (WI-043): pulses (reusing the DREAMING keyframe) so a session
   blocked on the user catches the eye. Two distinct states, two colours:
   question=amber (answer needed), permission=blue (approval needed). */
.badge-action { animation:pulse 1.6s infinite; font-weight:600; }
.badge-action-question { background:#d2992222; color:#d29922; border:1px solid #d2992288; }
.badge-action-permission { background:#58a6ff22; color:#58a6ff; border:1px solid #58a6ff88; }
/* Processing status (WI-044): live busy/retry/idle. busy & retry pulse (active),
   idle is static. Suppressed by the renderer when action-required is present. */
.badge-status { font-weight:600; }
.badge-status-busy { background:#3fb95022; color:#3fb950; border:1px solid #3fb95088; animation:pulse 1.6s infinite; }
.badge-status-retry { background:#db6d2822; color:#db6d28; border:1px solid #db6d2888; animation:pulse 1.6s infinite; }
.badge-status-idle { background:#8b949e22; color:#8b949e; border:1px solid #8b949e55; }
.lane { margin-top:.45rem; display:flex; gap:.5rem; align-items:baseline; }
.lane-count { font-family:ui-monospace,monospace; font-size:.72rem; color:#8b949e; white-space:nowrap; }
.lane ul { list-style:none; margin:0; padding:0; font-size:.75rem; }
.lane .st { color:#8b949e; }
.lane .st-completed { text-decoration:line-through; opacity:.6; }
.lane .st-in_progress { color:#d29922; }
.lane .st-cancelled { text-decoration:line-through; opacity:.35; }
.st-icon { display:inline-block; width:1.1em; }
.todos { margin-top:.5rem; padding-top:.45rem; border-top:1px dashed #21262d; }
.todo-head { display:flex; align-items:center; gap:.5rem; }
.todo-label { font-size:.66rem; text-transform:uppercase; letter-spacing:.05em; color:#8b949e; }
.todo-count { font-size:.72rem; color:#c9d1d9; }
.todo-cached { font-size:.6rem; padding:.02rem .35rem; border-radius:8px; background:#8b949e22; color:#8b949e; border:1px solid #8b949e44; }
.todo-bar { flex:1; height:5px; background:#21262d; border-radius:3px; overflow:hidden; min-width:40px; }
.todo-bar-fill { height:100%; background:#3fb950; border-radius:3px; transition:width .3s; }
.todo-current { margin-top:.35rem; font-size:.75rem; color:#d29922; }
.todo-current.dim { color:#8b949e; }
.todo-current .st-icon { color:#d29922; }
.todo-list > summary { font-size:.68rem; color:#8b949e; margin:.35rem 0 0; }
.todo-list ul { list-style:none; margin:.3rem 0 0; padding:0; font-size:.75rem; }
.todo-list .st { color:#8b949e; }
.todo-list .st-completed { text-decoration:line-through; opacity:.6; }
.todo-list .st-in_progress { color:#d29922; }
.todo-list .st-cancelled { text-decoration:line-through; opacity:.35; }
.lineage { margin-top:.4rem; font-size:.7rem; color:#484f58; }
.lineage a { color:#58a6ff88; }
.spec > summary { font-size:.72rem; margin:.35rem 0 0; }
.spec-body { font-size:.75rem; color:#8b949e; white-space:pre-wrap; margin-top:.3rem; }
.revisions > summary { font-size:.7rem; margin:.35rem 0 0; color:#6e7681; cursor:pointer; }
.revisions ul { margin:.25rem 0 0; padding-left:1rem; font-size:.68rem; color:#6e7681; }
.actions { margin-top:.5rem; display:flex; flex-wrap:wrap; gap:.35rem; align-items:center; }
.actions form { display:flex; gap:.25rem; align-items:center; margin:0; }
.act { background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.7rem; padding:.15rem .5rem; cursor:pointer; }
.act:hover { background:#30363d; }
.act-warn { color:#f85149; border-color:#f8514955; }
.act-start { background:#238636; color:#fff; border-color:#2ea043; }
.act.disabled { opacity:.45; cursor:not-allowed; }
.notices { margin:.6rem 0 1rem; }
.notice { background:#d2992218; border:1px solid #d2992255; color:#d29922; border-radius:8px; padding:.5rem .8rem; font-size:.8rem; margin-bottom:.4rem; }
.act-select { background:#0d1117; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.7rem; padding:.1rem; }
.create > summary { font-size:.75rem; color:#58a6ff; cursor:pointer; margin:.2rem .3rem .5rem; }
.create-form { display:flex; flex-direction:column; gap:.35rem; background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.6rem; margin-bottom:.6rem; }
.create-form input, .create-form textarea, .create-form select { background:#0d1117; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.78rem; padding:.3rem .45rem; font-family:inherit; }
.create-form button { background:#238636; color:#fff; border:none; border-radius:6px; font-size:.75rem; padding:.35rem; cursor:pointer; }
.refusal-code { color:#f85149; font-size:1.1rem; }
body > form button, .retry button { background:#238636; color:#fff; border:none; border-radius:6px; padding:.4rem .8rem; cursor:pointer; }
details > summary { cursor:pointer; color:#8b949e; font-size:.85rem; margin:.5rem 0; }

/* ── Confirmation modal (I-206) ─────────────────────────────────────────────
   Centered dark overlay + scrim, GitHub-ish palette to match the board. Lives
   in the page shell OUTSIDE #board-root so the poll morph never touches it. */
.modal-scrim { position:fixed; inset:0; z-index:1000; display:flex;
  align-items:center; justify-content:center; padding:1rem;
  background:#010409cc; -webkit-backdrop-filter:blur(1px); backdrop-filter:blur(1px); }
.modal-scrim[hidden] { display:none; }
.modal { background:#161b22; border:1px solid #30363d; border-radius:12px;
  box-shadow:0 12px 40px #000a; padding:1.2rem 1.3rem 1.1rem; width:min(30rem,100%);
  max-height:90vh; overflow:auto; }
.modal-title { font-size:1.05rem; margin:0 0 .55rem; border:none; padding:0; color:#f0f6fc; }
.modal-body { color:#c9d1d9; font-size:.88rem; line-height:1.5; margin:0 0 1.1rem; }
.modal-body strong { color:#f0f6fc; }
.modal-actions { display:flex; justify-content:flex-end; gap:.6rem; }
.modal .act { font-size:.85rem; padding:.45rem .95rem; border-radius:6px; }
.modal-cancel { background:#21262d; color:#c9d1d9; border:1px solid #30363d; }
.modal-cancel:hover { background:#30363d; }
.modal-confirm { background:#238636; color:#fff; border:1px solid #2ea043; font-weight:600; }
.modal-confirm:hover { background:#2ea043; }
.modal-confirm.warn { background:#da3633; border-color:#f85149; }
.modal-confirm.warn:hover { background:#f85149; }

/* Dense data tables (dream archive, DRM history, HIVEmind flow) can be wider
   than a phone; keep the overflow CONTAINED to their own horizontal scroller
   instead of blowing out the whole page width. -webkit-overflow-scrolling for
   momentum on iOS Safari. */
.table-scroll { overflow-x:auto; -webkit-overflow-scrolling:touch; max-width:100%; }
.table-scroll table { min-width:max-content; }

/* ── Tablet: 641–1024px → 2 columns ─────────────────────────────────────── */
@media (max-width:1024px) {
  .kanban { grid-template-columns:repeat(2,minmax(0,1fr)); }
}

/* ── Phone: ≤640px → single stacked column ──────────────────────────────────
   Vertical stacking (not horizontal column-swipe) is deliberate (task brief /
   I-186): the board is a keyed-morph polling renderer, and the page's normal
   VERTICAL scroll already survives a poll tick (morph.ts never detaches the
   scroll container). A horizontal column scroller would need its scrollLeft
   preserved across every 15s morph or yank the user back to column 1 — the
   risk asymmetry isn't worth it. Stacking inherits the already-safe vertical
   scroll for free. Touch targets are floored to ≥44px and the tiniest labels
   are floored to ~11px, since this is the width where it actually matters. */
@media (max-width:640px) {
  body { font-size:15px; padding:1rem .8rem 3rem; }
  h1 { font-size:1.2rem; }
  h2 { margin:1.4rem 0 .7rem; }

  .kanban { grid-template-columns:1fr; gap:.7rem; }
  .grid { grid-template-columns:1fr; }
  .col { padding:.6rem .55rem; }
  .card { padding:.7rem .75rem; }

  /* Board controls (WI-084): sticky so they stay reachable while scrolling the
     stacked columns; generous 44px touch targets; the tag corpus wraps. The
     collapse strip is the mobile headline feature — a collapsed board on a
     phone is 4 tappable headers instead of a wall of cards. */
  #board-controls { padding:.4rem 0 .5rem; }
  /* The collapsed controls are ONE 44px row: toggle + search + summary. */
  #controls-toggle { min-height:44px; font-size:.8rem; padding:.45rem .7rem; }
  #controls-summary { font-size:.78rem; }
  #controls-summary .tag-chip { min-height:0; padding:.1rem .5rem; }
  #filter-q { flex-basis:100%; min-height:44px; font-size:.9rem; }
  #controls-row #filter-q { flex:1 1 auto; min-width:4rem; }
  .tag-chip { min-height:34px; padding:.3rem .7rem; font-size:.72rem; }
  #filter-clear { min-height:44px; font-size:.85rem; }
  #collapse-strip { gap:.45rem; }
  #collapse-strip .col-toggle { min-height:44px; padding:.45rem .8rem; font-size:.85rem; flex:1 1 40%; }
  /* Column header toggle is already the whole header — make it thumb-sized. */
  .col-head .col-toggle { min-height:44px; align-items:center; }

  /* Comfortable, thumb-tappable interactive controls. 44px min height is the
     iOS/Android floor. Applies to every write affordance + navigation link. */
  .act, .act-select, .create-form button, .create-form input,
  .create-form textarea, .create-form select, body > form button, .retry button,
  .modal .act {
    min-height:44px; font-size:.9rem; padding:.5rem .75rem;
  }
  .modal { padding:1.1rem; }
  .modal-actions { gap:.7rem; }
  .actions { gap:.5rem; }
  .actions form { gap:.4rem; }
  /* select carries its own line-height chrome; keep the visible box ≥44px. */
  .act-select { padding:.45rem .5rem; }

  /* Tap-friendly disclosure toggles: spec, todos, create form, DRM/artifacts. */
  details > summary, .spec > summary, .todo-list > summary,
  .create > summary { min-height:44px; display:flex; align-items:center;
    font-size:.85rem; }

  /* Bigger, easier-to-hit navigation deep links. */
  .open-link { min-height:44px; display:inline-flex; align-items:center;
    padding:0 .3rem; font-size:.85rem; }

  /* Floor the very smallest labels so nothing renders below ~11px on a phone. */
  .cap-domain, .badge, .chip, .todo-label, .todo-count, .todo-cached,
  .lane-count, .lane ul, .todo-list ul, .lineage, .spec-body,
  .todo-current, .cap-desc, .meta { font-size:.72rem; }
  .badge, .chip { padding:.15rem .5rem; }
  table { font-size:.78rem; }
}
`;function Y6($){let J=new Map,Z=0;for(let K of $.items){let j=Array.isArray(K.tags)?K.tags:[];if(j.length===0)Z++;for(let Y of j)J.set(Y,(J.get(Y)??0)+1)}let Q=[...J.entries()].sort((K,j)=>j[1]-K[1]||K[0].localeCompare(j[0])),X=(K,j,Y)=>`<button type="button" class="tag-chip" data-tag="${G(K)}" title="${G(Y)}">${G(j)}</button>`,z=12,q=Q.slice(0,z),V=Q.slice(z);return`<div id="board-controls">
  <div id="controls-row">
    <button type="button" id="controls-toggle" aria-expanded="true" aria-controls="controls-panel" title="collapse/expand the filter/tag controls">filters ▴</button>
    <input id="filter-q" type="search" placeholder="filter — id, title, tag, spec…" autocomplete="off" spellcheck="false" aria-label="filter work items">
    <span id="controls-summary" title="active filter — tap “filters” to change it"></span>
  </div>
  <div id="controls-panel">
    <div id="filter-bar" role="search">
      <div id="filter-tags" role="group" aria-label="filter by tag">
        ${q.map(([K,j])=>X(K,`${K} ${j}`,`${j} item${j===1?"":"s"} tagged ${K} — tap to filter`)).join(`
        `)}
        ${V.length>0?`<details id="filter-tags-more"><summary>+${V.length} more tags</summary><div class="tag-tail">${V.map(([K,j])=>X(K,`${K} ${j}`,`${j} item${j===1?"":"s"} tagged ${K} — tap to filter`)).join(`
        `)}</div></details>`:""}
        ${X("__untagged__",`untagged ${Z}`,"show ONLY items with no tags — the tagging-backlog hunting set (W-019)")}
      </div>
      <button type="button" id="filter-clear" title="clear search text and all tag filters" hidden>clear</button>
    </div>
    <div id="collapse-strip" aria-label="collapse/expand columns">
      ${["Backlog","Todo","In Progress","Done"].map((K)=>`<button type="button" class="col-toggle" data-col-toggle="${G(K)}" title="collapse/expand the ${G(K)} column">${G(K)} <span class="col-toggle-icon" aria-hidden="true">▾</span></button>`).join(`
      `)}
    </div>
  </div>
</div>`}function W6($,J=[]){let{dreams:Z,messages:Q}=$,X={guiBaseUrl:$.guiBaseUrl,mirror:$.sessions,writesEnabled:$.writesEnabled,sessionBackend:$.sessionBackend,decisions:$.promoteDecisions,todoSubStates:$.todoSubStates,actionRequired:$.actionRequired,sessionStatus:$.sessionStatus},z=J.length===0?"":`<div class="notices">${J.map((V)=>`<div class="notice"><span class="mono dim">${$0(V.at)}</span> ${G(V.text)}</div>`).join("")}</div>`;return`${`<div class="meta mono">workspace ${G($.workspaceRoot)} · generated ${G($.generatedAt)} · live refresh 15s · ${M9($.buildSha)}</div>`}
<h2>Board <span class="count">(${$.items.length} items · ${$.board.sessionOnly.length} session-only)</span> <span id="filter-count" class="count" title="how many work items the current filter shows / total — updated live by the filter bar"></span></h2>
${z}
${x9($.board,X,$.items)}
${$.writesEnabled?"":'<div class="meta">read-only view — the board write path stays sealed behind the hive_board_* tools (WI-062)</div>'}`}function R9($){let J=$.tagName;return J==="INPUT"||J==="TEXTAREA"||J==="SELECT"}function T9($){let J=$.ownerDocument.activeElement??null;if(!J||!$.contains(J))return null;let Z=null,Q=null;if(J instanceof HTMLInputElement||J instanceof HTMLTextAreaElement)try{Z=J.selectionStart,Q=J.selectionEnd}catch{}return{key:I9(J,$),name:J.getAttribute("name"),start:Z,end:Q}}function I9($,J){let Z=$;while(Z&&Z!==J){let Q=Z.getAttribute("data-key");if(Q)return Q;Z=Z.parentElement}return null}function S9($,J){if(!J)return;let Z=J.key!==null?$.querySelector(`[data-key="${K6(J.key)}"]`)??$:$,Q=J.name?`[name="${K6(J.name)}"]`:null,X=Q?Z.querySelector(Q):null;if(X instanceof HTMLElement){if(X.focus(),(X instanceof HTMLInputElement||X instanceof HTMLTextAreaElement)&&J.start!==null)try{X.setSelectionRange(J.start,J.end??J.start)}catch{}}}function K6($){return $.replace(/["\\]/g,"\\$&")}function G6($,J){let Z=T9($);U6($,J,!0),S9($,Z)}function U6($,J,Z=!1){if($.tagName!==J.tagName){$.replaceWith(J);return}f9($,J,Z),b9($,J)}function f9($,J,Z=!1){let Q=$.tagName==="DETAILS",X=R9($);for(let z of Array.from(J.attributes)){if(Q&&z.name==="open")continue;if(X&&z.name==="value")continue;if($.getAttribute(z.name)!==z.value)$.setAttribute(z.name,z.value)}if(!Z)for(let z of Array.from($.attributes)){if(Q&&z.name==="open")continue;if(X&&z.name==="value")continue;if(!J.hasAttribute(z.name))$.removeAttribute(z.name)}}function E0($){return $ instanceof Element?$.getAttribute("data-key"):null}function b9($,J){let Z=Array.from($.childNodes),Q=Array.from(J.childNodes),X=new Map;for(let q of Z){let V=E0(q);if(V!==null)X.set(V,q)}let z=0;for(let q of Q){let V=E0(q);if(V!==null&&X.has(V)){let j=X.get(V);X.delete(V);let Y=$.childNodes[z];if(Y!==j)$.insertBefore(j,Y??null);j6(j,q),z=y9($,j)+1;continue}let K=$.childNodes[z]??null;if(K&&E0(K)===null&&v9(K,q))j6(K,q),z++;else $.insertBefore(q.cloneNode(!0),K),z++}while($.childNodes.length>z)$.removeChild($.childNodes[z])}function y9($,J){return Array.prototype.indexOf.call($.childNodes,J)}function v9($,J){if($.nodeType!==J.nodeType)return!1;if($.nodeType===Node.ELEMENT_NODE)return $.tagName===J.tagName;return!0}function j6($,J){if($.nodeType===Node.ELEMENT_NODE&&J.nodeType===Node.ELEMENT_NODE){U6($,J);return}if($.nodeType===Node.TEXT_NODE||$.nodeType===Node.COMMENT_NODE){if($.nodeValue!==J.nodeValue)$.nodeValue=J.nodeValue;return}$.replaceWith(J.cloneNode(!0))}var g9=["Backlog","Todo","In Progress","Done"],f={q:"hb.filter.q",tags:"hb.filter.tags",collapsed:"hb.collapsed",controls:"hb.controls.collapsed"};function h9(){try{return typeof window.matchMedia==="function"?window.matchMedia("(max-width:640px)").matches:!1}catch{return!1}}function o($){try{return window.localStorage.getItem($)}catch{return null}}function n($,J){try{window.localStorage.setItem($,J)}catch{}}function w9(){try{return new Set(JSON.parse(o(f.tags)??"[]"))}catch{return new Set}}function u9(){try{return new Set(JSON.parse(o(f.collapsed)??"[]"))}catch{return new Set}}function p9(){let $=o(f.controls);if($==="collapsed")return!0;if($==="expanded")return!1;return h9()}var B={q:o(f.q)??"",tags:w9(),collapsed:u9(),controlsCollapsed:p9()},y=[];function m9(){let $=document.getElementById("filter-corpus");if(!$||!$.textContent)return y;try{let J=JSON.parse($.textContent);return Array.isArray(J)?J:y}catch{return y}}var S="__untagged__";function c9($){let J=B.tags.has(S),Z=[...B.tags].filter((Q)=>Q!==S);if(J&&$.tags.length>0)return!1;if(!J){for(let Q of Z)if(!$.tags.includes(Q))return!1}else if(Z.length>0)return!1;if(B.q){let Q=B.q.toLowerCase();if(!$.hay.includes(Q))return!1}return!0}function J0(){y=m9();let $=new Map;for(let z of y)$.set(z.id,c9(z));let J=B.q!==""||B.tags.size>0,Z=0,Q=0;for(let z of Array.from(document.querySelectorAll(".card.wi"))){let q=z.getAttribute("data-key")??"",V=q.startsWith("wi:")?q.slice(3):"",K=!J||$.get(V)===!0;if(z.classList.toggle("filter-hidden",!K),J)if(K)Z++;else Q++}for(let z of Array.from(document.querySelectorAll(".card.session-only")))z.classList.toggle("filter-dim",J);let X=document.getElementById("board-root");if(X)X.classList.toggle("filter-empty",J&&y.length>0&&Z===0);l9(J,Z,Q),o9(J,Z),r9()}function d9(){let $=[...B.tags].filter((z)=>z!==S);if($.length<2)return null;if(B.tags.has(S))return null;let J=B.q.toLowerCase(),Z=(z)=>J===""||z.hay.includes(J),Q=$.map((z)=>y.filter((q)=>q.tags.includes(z)&&Z(q)).length);if(Q.some((z)=>z===0))return null;return`no items have all of: ${$.map((z,q)=>`${z} (${Q[q]})`).join(" + ")} — each has matches individually`}function l9($,J,Z){let Q=document.getElementById("filter-count");if(!Q)return;let X=y.length,z=y.filter((q)=>q.tags.length===0).length;if(X===0){Q.textContent="· board is empty",Q.title="no work items on the board at all";return}if(!$){Q.textContent=`· ${X} items · ${z} untagged`,Q.title=`${z} of ${X} items carry no tags — the set a tag filter cannot reach (tap "untagged" to list them)`;return}if(J===0){let q=[...B.tags].filter((K)=>K!==S);if(B.tags.has(S)&&q.length>0){Q.textContent="· nothing can match — untagged + a tag is empty by definition",Q.title=`the untagged filter lists ONLY items with no tags, and ${q.join(" + ")} require${q.length===1?"s":""} a tag. Drop one of them.`;return}let V=d9();if(V){Q.textContent=`· ${V} — ${Z} hidden`,Q.title=`the AND-combination is empty: no single item carries every selected tag. Remove one tag to widen the result. ${z} item${z===1?"":"s"} on the board carry no tags.`;return}Q.textContent=Z>0?`· no items match — ${Z} hidden`:"· no items match",Q.title=`the filter hid all ${Z} item${Z===1?"":"s"}. ${z} item${z===1?"":"s"} on the board carry no tags and can only be reached via the "untagged" filter or free text.`}else Q.textContent=`· showing ${J}/${X} · ${z} untagged`,Q.title=`${Z} hidden by the filter · ${z} of ${X} items carry no tags`}function n9($,J){if(!$)return{text:"no filter active",tags:[],untaggedActive:!1};let Z=[...B.tags].filter((V)=>V!==S).sort(),Q=B.tags.has(S),X=B.q!==""?`“${B.q}”`:"",z=`showing ${J}/${y.length}`,q=[X,...Z,...Q?["untagged"]:[]];return{text:q.length>0?`${q.join(" + ")} · ${z}`:z,tags:Z,untaggedActive:Q}}function o9($,J){let Z=document.getElementById("controls-summary");if(!Z)return;let{text:Q,tags:X,untaggedActive:z}=n9($,J);if(Z.textContent="",Z.classList.toggle("has-filter",$),!$){Z.textContent=Q;return}let q=[...X,...z?[S]:[]],V=q.length,K=()=>{if(Z.textContent="",B.q!==""){let W=document.createElement("span");W.className="summary-q",W.textContent=`“${B.q}”`,Z.appendChild(W)}for(let W of q.slice(0,V)){let M=document.createElement("span");if(M.className="tag-chip active",W===S)M.setAttribute("data-tag",S);if(M.textContent=W===S?"untagged":W,V===1)M.classList.add("summary-chip-shrink");Z.appendChild(M)}let j=q.length-V;if(j>0){let W=document.createElement("span");W.className="summary-more",W.textContent=`+${j} more`,W.title=`${j} more active tag${j===1?"":"s"}: ${q.slice(V).join(", ")} — tap “filters” to expand`,Z.appendChild(W)}let Y=document.createElement("span");Y.className="summary-n",Y.textContent=`${J}/${y.length}`,Z.appendChild(Y)};K();while(V>1&&Z.scrollWidth>Z.clientWidth)V--,K();Z.title=Q}function r9(){let $=document.getElementById("filter-q");if($&&$.value!==B.q)$.value=B.q;let J=document.getElementById("filter-clear");if(J)if(B.q!==""||B.tags.size>0)J.removeAttribute("hidden");else J.setAttribute("hidden","");for(let Z of Array.from(document.querySelectorAll("#filter-tags .tag-chip"))){let Q=Z.getAttribute("data-tag")??"";Z.classList.toggle("active",B.tags.has(Q)),Z.setAttribute("aria-pressed",B.tags.has(Q)?"true":"false")}for(let Z of Array.from(document.querySelectorAll("[data-col-toggle]"))){let Q=Z.getAttribute("data-col-toggle")??"";Z.setAttribute("aria-pressed",B.collapsed.has(Q)?"true":"false")}}function C0(){for(let $ of g9){let J=B.collapsed.has($),Z=document.querySelector(`.col[data-col="${M6($)}"]`);if(Z)Z.classList.toggle("collapsed",J);for(let Q of Array.from(document.querySelectorAll(`[data-col-toggle="${M6($)}"]`)))Q.setAttribute("aria-pressed",J?"true":"false")}}function M6($){return $.replace(/["\\]/g,"\\$&")}function i9($){if(B.collapsed.has($))B.collapsed.delete($);else B.collapsed.add($);n(f.collapsed,JSON.stringify([...B.collapsed])),C0()}function K0(){let $=document.getElementById("board-controls");if(!$)return;let J=B.controlsCollapsed;$.classList.toggle("controls-collapsed",J);let Z=document.getElementById("controls-toggle");if(Z)Z.setAttribute("aria-expanded",J?"false":"true"),Z.textContent=J?"filters ▾":"filters ▴",Z.title=J?"expand the filter/tag controls":"collapse the filter/tag controls"}function a9(){B.controlsCollapsed=!B.controlsCollapsed,n(f.controls,B.controlsCollapsed?"collapsed":"expanded"),K0()}function s9($){let J=$.target;if(!J)return;if(J.closest("#controls-toggle")){$.preventDefault(),a9();return}let Z=J.closest("[data-col-toggle]");if(Z){let X=Z.getAttribute("data-col-toggle");if(X)$.preventDefault(),i9(X);return}let Q=J.closest("#filter-tags .tag-chip");if(Q){let X=Q.getAttribute("data-tag");if(X){if(B.tags.has(X))B.tags.delete(X);else B.tags.add(X);n(f.tags,JSON.stringify([...B.tags])),J0()}return}if(J.closest("#filter-clear"))B.q="",B.tags.clear(),n(f.q,""),n(f.tags,"[]"),J0()}function t9($){let J=$.target;if(!J||J.id!=="filter-q")return;B.q=J.value,n(f.q,B.q),J0()}var k0=!1;function B6(){if(k0)return;if(k0=!0,document.addEventListener("click",s9),document.addEventListener("input",t9),K0(),C0(),J0(),o(f.controls)===null&&typeof window.matchMedia==="function")try{let $=window.matchMedia("(max-width:640px)"),J=(Z)=>{if(o(f.controls)!==null)return;B.controlsCollapsed=Z.matches,K0()};if(typeof $.addEventListener==="function")$.addEventListener("change",J);else if(typeof $.addListener==="function")$.addListener(J)}catch{}}function H6(){if(!k0)return;K0(),C0(),J0()}B0();U0();var M2=30000,g6="hvb-favicon",B2="data-plugin-favicon",H2=34;function g0($){let J=typeof $?.runningAgents==="number"&&isFinite($.runningAgents)&&$.runningAgents>0?Math.floor($.runningAgents):0,Z=typeof $?.hiveRunningAgents==="number"&&isFinite($.hiveRunningAgents)&&$.hiveRunningAgents>0?Math.floor($.hiveRunningAgents):0;if(J<=0)return{tier:"quiet",running:0,hive:0};return Z>0?{tier:"hive",running:J,hive:Z}:{tier:"ambient",running:J,hive:0}}function h0($){let{running:J}=g0($);return J>0?{session:"active",dreaming:!1,count:J}:{session:"quiet",dreaming:!1,count:0}}var F2="#d29922",P2="#866d3c";function h6($){return $.split(F2).join(P2)}var y0=!1,y6="",w6={session:"quiet",dreaming:!1,count:0};function u6(){return w6}function N2($){let J=document.getElementById(g6);if(!J)return;let Z=h0($),{tier:Q}=g0($),X=Q==="ambient"?h6(L0(Z)):L0(Z),z="data:image/svg+xml,"+encodeURIComponent(X);if(z===y6)return;y6=z,J.setAttribute("href",z)}async function v0(){try{let $=await fetch(u0,{headers:{accept:"application/json"}});if(!$.ok)return;let J=await $.json();if(!J||typeof J!=="object"||J.ok!==!0)return;let Q=p0(J).activity;w6=h0(Q),N2(Q),w0(Q)}catch{}}function i(){if(!document.hidden)v0()}var v6="";function w0($){let J=document.getElementById("hvb-panel-mark");if(!J)return;let Z=h0($),{tier:Q,running:X,hive:z}=g0($),q=`${Q}:${Z.count}`;if(q===v6)return;v6=q;let V=typeof $?.sampledAt==="string"?$.sampledAt.slice(0,16).replace("T"," "):"?",K=Q==="hive"?`${X} HIVE agent${X===1?"":"s"} running`:Q==="ambient"?`${X} other agent${X===1?"":"s"} running · no HIVE session active`:"quiet — nothing running";J.innerHTML=h6(A0(Z,{idPrefix:"hvbp",animate:!0,size:H2}));let j=J.querySelector("svg");if(j){let Y=document.createElementNS("http://www.w3.org/2000/svg","title");Y.textContent=`${K} · sampled ${V} UTC (may lag one poll cycle)`,j.insertBefore(Y,j.firstChild)}}function p6($){if(y0)return;if(typeof document>"u")return;y0=!0,$.effect(()=>{let Z=document.querySelector('link[rel="icon"]'),Q=document.createElement("link");return Q.id=g6,Q.rel="icon",Q.type="image/svg+xml",Q.setAttribute(B2,"@hive/dsh-board"),document.head.appendChild(Q),v0(),document.addEventListener("visibilitychange",i),window.addEventListener("pageshow",i),window.addEventListener("focus",i),()=>{if(Q.remove(),Z)Z.setAttribute("href",Z.getAttribute("href")??"");document.removeEventListener("visibilitychange",i),window.removeEventListener("pageshow",i),window.removeEventListener("focus",i),y0=!1}},"board favicon driver");let J=$.interval;if(typeof J==="function")J(()=>{v0()},M2);else console.error("[@hive/dsh-board] favicon driver: no interval service — cadence degraded to refresh-on-visible")}var m6={high:0,medium:1,low:2};function m0($){return[...$].sort((J,Z)=>{let Q=m6[J.priority],X=m6[Z.priority];if(Q!==X)return Q-X;let z=w(J),q=w(Z);if(z!==q)return q.localeCompare(z);return Z.id.localeCompare(J.id)})}function c6($,J){let Z=w($),Q=w(J);if(Z!==Q)return Q.localeCompare(Z);return J.id.localeCompare($.id)}function d6($,J){let Z=new Set;for(let Q of $){if(Q.owner_session)Z.add(Q.owner_session);for(let X of Q.released_sessions)Z.add(X)}return{backlog:m0($.filter((Q)=>Q.status==="backlog")),todo:m0($.filter((Q)=>Q.status==="todo")),inProgress:$.filter((Q)=>Q.status==="in_progress").sort(c6),done:$.filter((Q)=>Q.status==="done").sort(c6),sessionOnly:J.cards.filter((Q)=>!Z.has(Q.id))}}var u0="/api/hive-board/index",D2=15000,H0="c01a28e-dirty";function _2($){if(!$||$==="unknown"||H0==="unknown")return"unknown";return $===H0?"match":"mismatch"}function O2($){let J=document.getElementById("build-badge");if(!J)return;if(_2($)==="mismatch")J.classList.add("stale"),J.textContent=`stale client — reload (bundle ${H0} ≠ host ${$})`,J.setAttribute("title",`this tab is running an old client bundle (built ${H0}) against a newer host build (${$}). Reload the page to get the current bundle.`);else J.classList.remove("stale")}var l6={available:!1,computedAt:"",totalPersisted:0,awakeIds:0,awakeDeleted:0,cards:[],persistedIds:[]},A2={artifactCounts:{insight:0,warning:0,songline:0,shadow:0,total:0},active:[],history:[],recentArtifacts:[]};function L2($){return{...$,tags:Array.isArray($.tags)?$.tags:[],subtasks:Array.isArray($.subtasks)?$.subtasks:[],todo_mirror:Array.isArray($.todo_mirror)?$.todo_mirror:[],transitions:Array.isArray($.transitions)?$.transitions:[],released_sessions:Array.isArray($.released_sessions)?$.released_sessions:[],artifacts:Array.isArray($.artifacts)?$.artifacts:[],problems:Array.isArray($.problems)?$.problems:[],status:$.status,priority:$.priority,origin:$.origin}}function p0($){let J=(Array.isArray($.items)?$.items:[]).map(L2);return{generatedAt:typeof $.generated==="string"?$.generated:"",workspaceRoot:typeof $.workspaceRoot==="string"?$.workspaceRoot:"(unknown workspace)",buildSha:typeof $.boardBuild==="string"&&$.boardBuild!==""?$.boardBuild:"unknown",activity:$.activity,guiBaseUrl:"",capabilities:[],dreams:A2,messages:[],items:J,board:d6(J,{...l6}),writesEnabled:!1,sessionBackend:"unconfigured",promoteDecisions:{},sessions:{...l6},todoSubStates:{},actionRequired:{},sessionStatus:{}}}var E2=null,r6="";function k2($){let J=document.createElement("main");return J.id="board-root",J.innerHTML=W6($),J}function C2($){let J=document.getElementById("board-root");if(!J)return;G6(J,k2($)),O2($.buildSha),H6()}async function c0(){try{let $=await fetch(u0,{headers:{accept:"application/json"}});if(!$.ok)return;let J=await $.json();if(!J||typeof J!=="object"||J.ok!==!0)return;if(!Array.isArray(J.items))return;let Z=p0(J);E2=Z,r6=Z.buildSha,w0(Z.activity),x2(Z),C2(Z)}catch{}}var n6=!1;function x2($){if(n6)return;let J=document.getElementById("board-controls-host");if(!J)return;J.innerHTML=Y6($),n6=!0}function d0(){if(document.hidden)return;c0()}document.addEventListener("visibilitychange",d0);window.addEventListener("pageshow",d0);window.addEventListener("focus",d0);var o6=!1;function i6($){if(B6(),S0(),L6($),!o6){o6=!0;let J=$.interval;if(typeof J==="function")J(()=>{c0()},D2);else console.error("[@hive/dsh-board] no interval service — poll cadence degraded to refresh-on-visible")}c0()}B0();var a6="/api/hive-state/session";function s6($,J){let Z=[];for(let Q of Object.values($?.byId??{}))if(Q&&Q.parentId===J&&Q.running===!0)Z.push(Q);return Z}function t6($,J){let Z=[];for(let Q of Object.values($?.byId??{}))if(Q&&Q.parentId===J)Z.push(Q);return Z}function e6($){if(!$)return[];let J=[],Z=$.hive;if(Z?.isCoordinator){let Q=Z.lastAwakenInput?` — "${Z.lastAwakenInput}"`:"";J.push({ts:Z.awakenedAt??null,kind:"awaken",text:`awakened as ${Z.agent??"unknown"}${Q}`})}for(let Q of $.usageMarks??[])J.push({ts:Q.timestamp,kind:"registered",text:`registered — dispatched as ${Q.capability}`});for(let Q of $.dreamEvents??[])J.push({ts:Q.ts,kind:"dream",text:`dream archive ${Q.tool}`});for(let Q of $.dreams?.history??[])J.push({ts:Q.entryTime,kind:"dream",text:`dreaming · ${Q.dreamId} started${Q.exitTime?" · completed":""}`});for(let Q of $.dreams?.active??[])J.push({ts:Q.entryTime,kind:"dreaming",text:`dreaming · ${Q.dreamId} (active)`});for(let Q of $.children??[]){let X=Q.capability?` as ${Q.capability}`:"",z=Q.label?` — "${Q.label}"`:"";J.push({ts:Q.createdAtMs?new Date(Q.createdAtMs).toISOString():null,kind:"dispatched",text:`child dispatched${X}${z} (${Q.mode})`})}if($.goal?.createdAt){let Q=typeof $.goal.roundsStarted==="number"?`, round ${$.goal.roundsStarted}`:"";J.push({ts:$.goal.createdAt,kind:"goal",text:`goal set · ${String($.goal.status??"")}${Q}`})}return J.sort((Q,X)=>new Date(X.ts||0).getTime()-new Date(Q.ts||0).getTime())}function l0($){let{payload:J,routeReachable:Z,pageRunning:Q}=$,X=J?.hive?.isCoordinator===!0;if(Q===!0||Z&&R2(J))return{stage:"working",tone:"live"};if(J===void 0)return{stage:"dormant",tone:"unknown"};if((J.dreams?.active?.length??0)>0)return{stage:"dreaming",tone:"dream"};if(X)return{stage:"awakened",tone:"hive"};if((J.usageMarks?.length??0)>0)return{stage:"registered",tone:"ambient"};if(J.live===!0)return{stage:"idle",tone:"ambient"};return{stage:"dormant",tone:"ambient"}}function R2($){if(!$)return!1;let J=$.idBare;for(let Z of $.agents??[])if(Z.id===$.id||T2(Z.id)===J)return Z.status==="running";return!1}function T2($){return $.startsWith("session-")?$.slice(8):$}function n0($,J){if(!$)return"";let Z=J-new Date($).getTime();if(!isFinite(Z)||Z<0)return"";if(Z<45000)return"seconds";if(Z<3600000)return`${Math.max(1,Math.round(Z/60000))}m`;if(Z<86400000)return`${Math.round(Z/3600000)}h`;return`${Math.round(Z/86400000)}d`}function $9($){if(!$||!Array.isArray($.history))return[];return $.history.map((J)=>({ts:J.at,kind:"transition",text:`${J.from===null||J.from===void 0?"∅":J.from} → ${J.to} (by ${J.by}${J.session?`, ${J.session.slice(0,12)}`:""})`}))}function X0($){if(!$)return"—";let J=new Date($);if(isNaN(J.getTime()))return String($);return J.toISOString().slice(0,16).replace("T"," ")}function F0($){if(!$)return"";let J=Date.now()-new Date($).getTime();if(!isFinite(J))return"";if(J<45000)return"now";if(J<3600000)return`${Math.round(J/60000)}m ago`;if(J<86400000)return`${Math.round(J/3600000)}h ago`;return`${Math.round(J/86400000)}d ago`}async function J9($){let J=await fetch(`/api/hive-board/session-item?id=${encodeURIComponent($)}`,{cache:"no-store"});if(!J.ok)throw Error(`route ${J.status}`);let Z=await J.json();if(Z?.ok===!1)throw Error("bad request");return{item:Z.item??null,history:Array.isArray(Z.history)?Z.history:[],historyTotal:typeof Z.historyTotal==="number"?Z.historyTotal:0}}async function I2($){let J=await fetch(`${a6}?id=${encodeURIComponent($)}`,{cache:"no-store"});if(!J.ok)throw Error(`route ${J.status}`);return await J.json()}var Q9=`
/* ── WI-083 HIVE-state overlay (token-only styling; light+dark by tokens) ── */
.hvs-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-tooltip-bg);
  color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.4;cursor:pointer;
  user-select:none;max-width:240px;white-space:nowrap;overflow:hidden}
.hvs-pill:hover{border-color:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary)}
.hvs-pill .hvs-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;
  background:var(--dsw-alias-state-idle-primary)}
.hvs-pill[data-tone="hive"] .hvs-dot{background:var(--dsw-alias-state-business-primary)}
.hvs-pill[data-tone="live"] .hvs-dot{background:var(--dsw-alias-state-success-primary);
  animation:hvs-pulse 1.6s ease-in-out infinite}
.hvs-pill[data-tone="dream"] .hvs-dot{background:var(--dsw-alias-state-warn-primary)}
.hvs-pill[data-tone="unknown"] .hvs-dot{background:var(--dsw-alias-label-dimmed)}
.hvs-pill .hvs-word{overflow:hidden;text-overflow:ellipsis}
.hvs-pill .hvs-badge{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-label-tertiary)}
@keyframes hvs-pulse{0%,100%{opacity:1}50%{opacity:.35}}
@media (prefers-reduced-motion: reduce){.hvs-pill[data-tone="live"] .hvs-dot{animation:none}}
.hvs-panel{position:fixed;z-index:10000;width:440px;max-width:calc(100vw - 24px);
  max-height:60vh;display:flex;flex-direction:column;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l2);border-radius:10px;
  background:var(--dsw-alias-tooltip-bg);color:var(--dsw-alias-label-primary);
  box-shadow:0 8px 28px rgba(0,0,0,.25);font-size:11.5px;line-height:1.45}
.hvs-panel .hvs-head{display:flex;align-items:center;gap:8px;padding:8px 10px 6px;
  border-bottom:1px solid var(--dsw-alias-border-l1)}
.hvs-panel .hvs-title{font-weight:600;color:var(--dsw-alias-label-primary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto}
.hvs-panel .hvs-close{flex:0 0 auto;border:0;background:transparent;cursor:pointer;
  color:var(--dsw-alias-label-tertiary);font-size:13px;padding:2px 6px;border-radius:6px}
.hvs-panel .hvs-close:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.hvs-panel .hvs-stage{padding:7px 10px;display:flex;align-items:baseline;gap:8px;
  border-bottom:1px solid var(--dsw-alias-border-l1);font-size:12px}
.hvs-panel .hvs-stage .hvs-now{font-weight:600;color:var(--dsw-alias-label-primary)}
.hvs-panel[data-live="1"] .hvs-stage .hvs-now{color:var(--dsw-alias-state-success-primary)}
.hvs-panel .hvs-stage .hvs-dur{color:var(--dsw-alias-state-business-primary);font-variant-numeric:tabular-nums}
.hvs-panel .hvs-stage .hvs-sig{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:10.5px}
.hvs-panel .hvs-card-wrap{padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.hvs-panel .hvs-card{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:6px 8px;cursor:pointer;
  background:var(--dsw-alias-tooltip-key-bg)}
.hvs-panel .hvs-card:hover{border-color:var(--dsw-alias-border-l3);background:var(--dsw-alias-interactive-bg-hover)}
.hvs-panel .hvs-card-top{display:flex;gap:8px;align-items:baseline}
.hvs-panel .hvs-card-id{font-weight:600;color:var(--dsw-alias-state-business-primary);font-variant-numeric:tabular-nums}
.hvs-panel .hvs-card-status{color:var(--dsw-alias-label-secondary);font-size:10px}
.hvs-panel .hvs-card-prio{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:10px}
.hvs-panel .hvs-card-title{color:var(--dsw-alias-label-primary);font-size:11.5px;margin-top:2px;overflow:hidden;
  text-overflow:ellipsis;white-space:nowrap}
.hvs-panel .hvs-card-empty{color:var(--dsw-alias-label-dimmed);font-size:11px}
.hvs-panel .hvs-meta{padding:6px 10px;display:flex;flex-direction:column;gap:4px;
  border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.hvs-panel .hvs-meta b{color:var(--dsw-alias-label-primary);font-weight:600}
.hvs-panel .hvs-hive{color:var(--dsw-alias-state-business-primary)}
.hvs-panel .hvs-rows{overflow-y:auto;overscroll-behavior:contain;padding:6px 10px 8px}
.hvs-panel .hvs-row{display:flex;gap:8px;padding:3px 0;align-items:baseline}
.hvs-panel .hvs-t{flex:0 0 auto;min-width:104px;color:var(--dsw-alias-label-tertiary);font-size:10.5px;
  font-variant-numeric:tabular-nums}
.hvs-panel .hvs-g{flex:0 0 auto;width:12px;text-align:center;color:var(--dsw-alias-state-business-tertiary)}
.hvs-panel .hvs-g[data-kind="dream"]{color:var(--dsw-alias-state-warn-primary)}
.hvs-panel .hvs-g[data-kind="returned"]{color:var(--dsw-alias-state-success-secondary)}
.hvs-panel .hvs-g[data-kind="dispatched"]{color:var(--dsw-alias-state-business-primary)}
.hvs-panel .hvs-g[data-kind="goal"]{color:var(--dsw-alias-label-primary)}
.hvs-panel .hvs-g[data-kind="idle"]{color:var(--dsw-alias-label-dimmed)}
.hvs-panel .hvs-text{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.hvs-panel .hvs-row.hvs-current .hvs-text{color:var(--dsw-alias-label-primary);font-weight:600}
.hvs-panel .hvs-dur{flex:0 0 auto;font-size:10px;color:var(--dsw-alias-state-business-primary);
  font-variant-numeric:tabular-nums}
.hvs-panel .hvs-observed .hvs-text{color:var(--dsw-alias-state-success-secondary)}
.hvs-panel .hvs-empty{color:var(--dsw-alias-label-tertiary);padding:6px 0}
.hvs-panel .hvs-foot{padding:5px 10px 7px;border-top:1px solid var(--dsw-alias-border-l1);
  color:var(--dsw-alias-label-dimmed);font-size:10px}
.hvs-panel .hvs-flag{color:var(--dsw-alias-state-warn-label)}
`;function F($,J,Z){let Q=document.createElement($);if(J)Q.className=J;if(Z!==void 0)Q.textContent=Z;return Q}var S2="hvs-timeline-panel";async function f2($,J){let Z=$&&$.layout;if(Z&&typeof Z.selectPanel==="function"){try{Z.selectPanel("hive-board")}catch{}for(let X=0;X<40;X++){if(document.querySelector(".hvb-root"))break;await new Promise((z)=>setTimeout(z,60))}}let{openDrawer:Q}=await Promise.resolve().then(() => (B0(),b6));return await Q(J),"drawer"}var b2={awaken:"◈",registered:"◇",working:"▶",idle:"⏸",done:"■",dispatched:"⇗",returned:"⇙",goal:"◎",dream:"☾",dreaming:"☾",transition:"⇄"};function z9($,J){let Z=J;return function(X){let z=typeof X.sessionId==="string"?X.sessionId:"",q=typeof X.useSessions==="function"?X.useSessions:void 0,[V,K]=Z.useState(void 0),[j,Y]=Z.useState(!1),[W,M]=Z.useState(!1),[P,H]=Z.useState({pairing:void 0,pending:!0}),U=Z.useRef(!1);U.current=W;let[A,D]=Z.useState([]),[x,I]=Z.useState(Date.now()),u=Z.useRef(void 0),p=Z.useRef(""),a=Z.useRef(new Map),s=Z.useRef(!1),_=Z.useRef(null),C=q?q((O)=>O):void 0,b=C?.byId??{},h=z?b[z]:void 0,d=h?h.running===!0:void 0,P0=s6(C,z),N0=t6(C,z);if(Z.useEffect(()=>{let O=u.current;if(O!==void 0&&O!==d){let L={ts:new Date().toISOString(),kind:d?"working":"idle",text:d?"working — turn started (observed)":"idle — turn ended (observed)",observed:!0};D((v)=>[L,...v].slice(0,40))}u.current=d;for(let L of N0){if(a.current.get(L.id)===!0&&L.running!==!0){let k={ts:new Date().toISOString(),kind:"returned",text:`child returned — ${String(L.displayTitle??L.title??L.id).slice(0,40)} (observed)`,observed:!0};D((_0)=>[k,..._0].slice(0,40))}a.current.set(L.id,L.running===!0)}let T=V?.goal;if(T){let L=`${T.roundsStarted??"?"}/${T.status??"?"}`;if(p.current!==""&&p.current!==L){let v={ts:T.updatedAt??new Date().toISOString(),kind:"goal",text:`goal → round ${T.roundsStarted??"—"} · ${T.status??""} (observed)`,observed:!0};D((k)=>[v,...k].slice(0,40))}p.current=L}if(z){let L=b[z]!==void 0;if(s.current&&!L){let v={ts:new Date().toISOString(),kind:"done",text:"done — session removed from the live session list (observed)",observed:!0};D((k)=>[v,...k].slice(0,40))}s.current=L}},[d,N0,z,b,V?.goal]),Z.useEffect(()=>{if(!z)return;let O=!1,T,L=()=>{if(I2(z).then((k)=>{if(O)return;Y(k?.ok===!1),K(k.ok===!1?void 0:k)}).catch(()=>{if(O)return;Y(!0)}).finally(()=>{if(!O)T=setTimeout(L,6000)}),!U.current)return;J9(z).then((k)=>{if(O)return;H({pairing:k,pending:!1})}).catch(()=>{if(O)return;H((k)=>({...k,pending:!1,error:!0}))})};return L(),(()=>{J9(z).then((k)=>{if(!O)H({pairing:k,pending:!1})}).catch(()=>{if(!O)H((k)=>({...k,pending:!1,error:!0}))})})(),()=>{if(O=!0,T)clearTimeout(T)}},[z,W]),Z.useEffect(()=>{if(!W||!z)return;let O=document.body.appendChild(F("div","hvs-panel"));O.id=S2;let T=()=>{if(!O.isConnected)return;O.innerHTML="",v2(O,{sessionId:z,data:V,fetchFailed:j,row:h,kids:P0,kidsAll:N0,eventNotes:A,nowTick:x,itemCard:P,pluginCtx:$,onClose:()=>M(!1)});let m=_.current?.getBoundingClientRect();if(m){let V0=Math.max(8,m.top-O.offsetHeight-10);O.style.top=`${V0}px`,O.style.left=`${Math.min(Math.max(8,m.right-O.offsetWidth),window.innerWidth-O.offsetWidth-8)}px`}};T();let L=()=>T();window.addEventListener("resize",L),window.addEventListener("scroll",L,!0);let v=(m)=>{let V0=m.target;if(!O.contains(V0)&&_.current&&!_.current.contains(V0))M(!1)},k=(m)=>{if(m.key==="Escape")M(!1)};document.addEventListener("click",v,!0),document.addEventListener("keydown",k);let _0=setInterval(()=>I(Date.now()),1000);return()=>{window.removeEventListener("resize",L),window.removeEventListener("scroll",L,!0),document.removeEventListener("click",v,!0),document.removeEventListener("keydown",k),clearInterval(_0),O.remove()}},[W,z,V,j,h,A,x]),!z)return null;let D0=l0({payload:j?void 0:V,routeReachable:!j,pageRunning:d}),o0=j?null:V?.goal?.roundsStarted,r0=j?"":V?.hive?.isCoordinator===!0?"hive":"ambient";return Z.createElement("span",{className:"hvs-pill","data-tone":D0.tone,"data-slot-hive-state":z,role:"button","aria-expanded":W?"true":"false",ref:(O)=>{_.current=O},onClick:()=>M((O)=>!O),title:"HELM state of this session (WI-083, read-only)"},Z.createElement("span",{className:"hvs-dot","data-dot":D0.tone}),Z.createElement("span",{className:"hvs-word"},`hive · ${j?"route pending":D0.stage}`),o0?Z.createElement("span",{className:"hvs-badge"},`r${o0}`):null,P0.length>0?Z.createElement("span",{className:"hvs-badge"},`+${P0.length}`):null,r0?Z.createElement("span",{className:"hvs-badge"},r0):null)}}function Z9($,J){for(let Z of $)if(Z.kind===J&&Z.ts)return Z.ts;return null}function y2($,J){let Z=null,Q=(X)=>{if(!X)return;let z=new Date(X).getTime();if(isFinite(z)&&(Z===null||z>Z))Z=z};Q(J?.updatedAt?new Date(J.updatedAt).toISOString():void 0),Q($?.goal?.updatedAt),Q($?.hive?.awakenedAt),Q($?.generated);for(let X of $?.usageMarks??[])Q(X.timestamp);for(let X of $?.dreamEvents??[])Q(X.ts);for(let X of $?.children??[])Q(X.createdAtMs?new Date(X.createdAtMs).toISOString():null);if(J?.updatedAt&&(Z===null||J.updatedAt>Z))Z=J.updatedAt;return Z===null?null:new Date(Z).toISOString()}function v2($,J){let Z=String(J.row?.displayTitle??J.row?.title??J.sessionId.slice(0,12)),Q=F("div","hvs-head"),X=F("div","hvs-title");X.textContent=`HELM state — ${Z}`,Q.appendChild(X);let z=F("button","hvs-close","✕");z.addEventListener("click",()=>J.onClose()),Q.appendChild(z),$.appendChild(Q);let q=l0({payload:J.fetchFailed?void 0:J.data,routeReachable:!J.fetchFailed,pageRunning:J.row?J.row.running===!0:void 0}),V=F("div","hvs-stage");if(J.fetchFailed)V.setAttribute("data-live","0");else V.setAttribute("data-live",q.tone==="live"?"1":"0");let K=F("span","hvs-now",J.fetchFailed?"stage unknown":`now: ${q.stage}`);V.appendChild(K);let j=Z9(J.eventNotes,"working");if(q.stage==="working"){let _=j?n0(j,J.nowTick):"";V.appendChild(F("span","hvs-dur",_?`${_} so far`:"in progress — enter time not observed"))}let Y=y2(J.fetchFailed?void 0:J.data,J.row);V.appendChild(F("span","hvs-sig",`latest signal ${X0(Y)} · ${F0(Y)}`)),$.appendChild(V);let W=F("div","hvs-card-wrap");if(J.itemCard.pending)W.appendChild(F("div","hvs-card-empty","attached board item — loading…"));else if(J.itemCard.error)W.appendChild(F("span","hvs-flag","board pairing unavailable — is the board route live yet?"));else if(J.itemCard.pairing?.item){let _=J.itemCard.pairing.item,C=F("div","hvs-card");C.setAttribute("role","button"),C.setAttribute("title",`Open ${_.id} in the HELM Chart tab`);let b=F("div","hvs-card-top");b.appendChild(F("span","hvs-card-id",_.id)),b.appendChild(F("span","hvs-card-status",_.status)),b.appendChild(F("span","hvs-card-prio",_.priority)),C.appendChild(b);let h=F("div","hvs-card-title",_.title);C.appendChild(h),C.addEventListener("click",()=>{f2(J.pluginCtx,_.id)}),W.appendChild(C)}else W.appendChild(F("div","hvs-card-empty","no owned board item — the session has not owned one (owner/bind/history found none)"));$.appendChild(W);let M=F("div","hvs-meta"),P=J.data?.hive,H=F("div");if(J.fetchFailed)H.appendChild(F("span","hvs-flag","host route not live yet — the timeline needs the next dsh-web bounce (route shipped in @hive/dsh-evolution, read-only)"));else if(P?.isCoordinator)H.appendChild(F("span","hvs-hive","the Helmsman")),H.appendChild(document.createTextNode(` — ${P.agent??"unknown"} · awakened ${X0(P.awakenedAt)} (${F0(P.awakenedAt)})`));else H.appendChild(F("span","","not an awakened coordinator"));M.appendChild(H);let U=J.data?.live,A=F("div");A.appendChild(document.createTextNode(J.fetchFailed?"host truth: unknown (route pending)":`host truth: ${U===!0?"live on this host":"not live on this host"} · ${J.data?.runningAgents??0} agents running`)),M.appendChild(A);let D=J.data?.goal,x=F("div");if(D){let _=D.objective&&D.objective.length>90?`${D.objective.slice(0,90)}…`:D.objective;if(x.appendChild(F("b","",`goal · round ${D.roundsStarted??"—"} · ${D.status??""}`)),_)x.appendChild(document.createTextNode(` — ${_}`))}else if(!J.fetchFailed&&J.data?.goalReason==="no-live-agent")x.appendChild(F("span","hvs-flag","goal not observable (session not live on this host)"));else x.appendChild(F("span","","no active goal"));M.appendChild(x);let I=F("div"),u=J.data?.childrenTotal??J.kidsAll.length;I.appendChild(document.createTextNode(`children: ${J.kids.length} in flight · ${u} known`));for(let _ of J.kids.slice(0,3))I.appendChild(F("span","",` · ${String(_.displayTitle??_.id).slice(0,24)}`));M.appendChild(I),$.appendChild(M);let p=F("div","hvs-rows"),a=[...J.eventNotes,...e6(J.fetchFailed?void 0:J.data),...$9(J.fetchFailed?void 0:J.itemCard?.pairing)].sort((_,C)=>new Date(C.ts||0).getTime()-new Date(_.ts||0).getTime());if(a.length===0)p.appendChild(F("div","hvs-empty","no HIVE records for this session yet — stage transitions land here as they happen"));else for(let _ of a.slice(0,80)){let C=F("div",`hvs-row${_.observed?" hvs-observed":""}`);C.appendChild(F("span","hvs-t",`${X0(_.ts)}${_.ts?` · ${F0(_.ts)}`:""}`));let b=F("span","hvs-g",b2[_.kind]??"•");if(b.setAttribute("data-kind",_.kind),C.appendChild(b),C.appendChild(F("span","hvs-text",_.text)),_.kind==="working"&&q.stage==="working"&&_.ts===Z9(J.eventNotes,"working")){let h=j?n0(j,J.nowTick):"";C.classList.add("hvs-current"),C.appendChild(F("span","hvs-dur",h?`${h} so far`:""))}p.appendChild(C)}$.appendChild(p);let s=F("div","hvs-foot");s.textContent=`read-only WI-083 overlay · session-scoped · sources: hive-sessions.json · hive-state.json · dream telemetry · subagent catalog · snapshot ${X0(J.data?.generated)}`,$.appendChild(s)}var g2=`
/* ── DSH shell-adaptation overrides (WI-062 slice 3; authored — see banner) ── */
.hvb-root{height:100%;overflow-y:auto;box-sizing:border-box;padding:16px 20px 32px;font-size:12.5px;line-height:1.45}
.hvb-root h2{font-size:13.5px;margin:0 0 8px}
.hvb-root .kanban{display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap}
.hvb-root .col{flex:1 1 200px;min-width:200px;max-width:360px}
.hvb-sub{color:rgba(128,128,128,.9);font-size:11.5px;margin:0 0 10px}
.hvb-controls-note{color:rgba(128,128,128,.75);font-size:11px;margin:0 0 8px}
/* sidebar slot glyph (the ICON_SVG wrapper span): inline default aligns the
   svg by text baseline → vertical mis-center in the shell's flex row. The
   shell row already align-items:center — the wrapper only needs to be a
   flex box itself and the svg a block child. */
.hvb-icon{display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;line-height:0}
.hvb-icon svg{display:block}
/* head row (slice 3C): the animated full mark, top-left of the title row —
   shell-safe sizing on purpose (the 4400 header's 40px sat on a full-page h1;
   a side-panel row holds 34px without crowding the controls below). The
   breathe ANIMATION itself comes from the ported keyframes (reduced-motion
   gated there). The holder is OUTSIDE the morph root — survives polls. */
.hvb-head-row{display:flex;gap:10px;align-items:center;margin:0 0 8px}
.hvb-head-row .hb-mark{display:block;flex:0 0 auto;max-width:34px}
.hvb-head-row .hb-mark svg{width:100%;height:auto;display:block}
`,h2='<div class="empty">Fetching the board…</div>',w2='<div class="hvb-head-row"><span id="hvb-panel-mark" class="hb-mark" title="board activity"></span></div>'+'<div class="hvb-sub">read-only view of the workspace board (WI-*) — the write path stays sealed behind the hive_board_* tools (WI-062)</div>'+`<div id="board-controls-host"></div><main id="board-root">${h2}</main>`;function u2($){return Z6(u6(),{size:typeof $?.size==="number"&&isFinite($.size)?$.size:20,active:$?.active===!0})}globalThis.__BOARD_ENGINE={CSS:q6,CSS_OVERRIDES:g2+b0+Q9,SHELL_MARKUP:w2,ICON_SVG:u2,attachEngine:i6,startFaviconDriver:p6,makeHiveStateDock:z9};})();
;window.__ModuleLoader__.load({
  id: '@hive/dsh-board',
  factory: (require) => {
    const React = require('react');
    const E = (typeof __BOARD_ENGINE !== 'undefined') ? __BOARD_ENGINE : window.__BOARD_ENGINE;
    let applied_once = false;
    return {
      name: '@hive/dsh-board',
      // The load-bearing client services gate (I-128): registration goes
      // through 'slots'; the 15 s poll cadence rides ctx.interval ('timer');
      // the WI-083 open flow reads ctx.layout (cross-plugin panel-transition
      // face — selectPanel deep-links the board tab without touching :4400).
      inject: ['slots', 'timer', 'layout'],
      apply(ctx) {
        if (applied_once) return; // idempotent: duplicate slot registration throws
        applied_once = true;
        ctx.effect(() => {
          const style = document.createElement('style');
          style.setAttribute('data-plugin-css', '@hive/dsh-board');
          style.textContent = E.CSS + E.CSS_OVERRIDES;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'board tab styles');
        const slots = ctx.get('slots');
        if (slots === undefined) {
          console.error('[@hive/dsh-board] no slots service — board panel not registered');
          return;
        }
        // Standalone sidebar entry ("HIVE Board"): keyed main panel + panellist
        // id of the same key (the berget-usage standalone pattern; slot kinds
        // verified live 2026-09-18).
        slots.inject('main', () => {
          slots.register(
            { name: 'main', key: 'hive-board' },
            () => React.createElement('div', {
              className: 'hvb-root',
              dangerouslySetInnerHTML: { __html: E.SHELL_MARKUP },
              ref: (el) => {
                if (el && !el.dataset.hvbBooted) {
                  el.dataset.hvbBooted = '1';
                  E.attachEngine(ctx);
                }
              },
            }),
          );
        });
        slots.inject('sidebar.panellist', () => {
          slots.register(
            { name: 'sidebar.panellist', id: 'hive-board', order: 110, label: 'HELM Chart' },
            // The slot props ({id, size: 16|18, active}) pass through WHOLE:
            // the rose adapter reads size + active (E.ICON_SVG in
            // websrc/client-main.ts). The retired kanban glyph's number-only
            // call (size ?? 20) died with the 2026-11-30 rose migration.
            (props) => React.createElement('span', {
              className: 'hvb-icon',
              dangerouslySetInnerHTML: { __html: E.ICON_SVG(props) },
            }),
          );
        });
        // Favicon driver (slice 3b) — APPLY-LEVEL on purpose: it must run at
        // plugin boot, BEFORE and INDEPENDENT of any board-panel mount, so the
        // browser tab's icon reflects board truth while a different panel is
        // active. Panel-level wiring (slots) above stays untouched.
        E.startFaviconDriver(ctx);
        // WI-083 — HIVE-state overlay: a SESSION-scope occupant of the
        // conversation composer dock (the chat package's StatsPills pattern).
        // The framework hands the component sessionId + the global
        // useSessions standard hooks (ui-session's root provision); the
        // component polls the READ-ONLY /api/hive-state/session route
        // (@hive/dsh-evolution host half). No board state is touched.
        if (typeof E.makeHiveStateDock === 'function') {
          slots.inject('conversation.composer.dock', () => {
            slots.register(
              { name: 'conversation.composer.dock', id: 'hive-state-timeline', order: 60 },
              E.makeHiveStateDock(ctx, React),
            );
          });
        } else {
          console.warn('[@hive/dsh-board] __BOARD_ENGINE.makeHiveStateDock missing — WI-083 overlay skipped (stale bundle?)');
        }
        console.log('[@hive/dsh-board] client plugin applied (viewer-parity read-only board + favicon driver + item drawer + hive-state dock)');
      },
    };
  },
});
