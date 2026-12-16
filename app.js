// USU A Day of Giving Partner Portal: static site on GitHub Pages, sign-in and data in Firebase.
// Access is enforced by firestore.rules; this file only decides what to show.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, onAuthStateChanged, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink, signOut, signInWithEmailAndPassword, updatePassword, reauthenticateWithCredential, EmailAuthProvider } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, getDocs, query, where, writeBatch, arrayUnion, arrayRemove, addDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const FOUNDERS = ['alana.haupert@usu.edu', 'jonathan.young@usu.edu'];
const PHASES = ['Planning', 'Story & content', 'Promotion', 'Day of giving', 'Follow-up'];
const CATS = ['Colleges', 'Statewide campuses', 'Campus Wide'];
const PORTAL = location.origin + location.pathname;
// Cloudflare Worker that creates accounts and sets temporary passwords for supervisors (admin-worker/ in the day-of-giving-portal repo).
const ADMIN_API = 'https://dog-portal-admin.aday-partner-portal.workers.dev';

const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const okUrl = u => /^https:\/\/\S+$/.test(String(u || '').trim());
const okEmail = e => /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(e || '');
const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const pd = s => { if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmt = s => { const d = pd(s); return d ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== today().getFullYear() ? 'numeric' : undefined }) : ''; };
const daysTo = s => { const d = pd(s); return d ? Math.round((d - today()) / 864e5) : null; };
const when = t => t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = t => { if (!t) return ''; const d = Math.floor((today() - new Date(new Date(t).setHours(0, 0, 0, 0))) / 864e5); return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : d + ' days ago'; };
const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 4000); };

const S = { dates: [], forms: {}, openForm: null, tasks: [], partners: [], prog: {}, notes: {}, admins: {}, act: {}, cfg: {}, contacts: [], roles: { supervisors: [] },
  email: null, uid: null, sup: false, myPids: [], pid: null, filter: 'all', view: 'home', loaded: new Set(), reqs: [], draft: {}, reqSent: false, posts: [], socTab: 'cal', calMonth: null, calDay: null, calMine: false, editPost: null,
  editTask: null, invite: null, confirm: null, openNote: null, linkSent: null, needEmail: false, scope: '', logged: false };

// ---------- setup ----------
if (!firebaseConfig || !firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith('REPLACE')) {
  $('#main').innerHTML = '<div class="empty"><h2>Portal not configured yet</h2><p>Add the Firebase settings to firebase-config.js.</p></div>';
  throw new Error('firebase-config.js is not filled in');
}
const app = initializeApp(firebaseConfig);
// Keep people signed in across browser restarts; fall back to localStorage if IndexedDB is unavailable.
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
const db = getFirestore(app);

// ---------- derived ----------
const ph = t => PHASES.includes(t.phase) ? t.phase : 'Other';
const catOf = p => CATS.includes(p.category) ? p.category : 'Other';
const byName = (a, b) => String(a.name).localeCompare(String(b.name));
const catGroups = list => [...CATS, 'Other'].map(c => ({ c, ps: list.filter(p => catOf(p) === c).sort(byName) })).filter(g => g.ps.length);
const ord = t => typeof t.order === 'number' ? t.order : 1e9; // tasks without a set order keep the old due-date/title order, after ordered ones
const sorted = () => [...S.tasks].sort((a, b) => (PHASES.indexOf(ph(a)) + 1 || 9) - (PHASES.indexOf(ph(b)) + 1 || 9) || ord(a) - ord(b) || (a.due || '9').localeCompare(b.due || '9') || String(a.title).localeCompare(b.title));
const rec = (pid, tid) => (S.prog[pid] || {})[tid] || {};
function stats(pid, list = S.tasks) {
  let done = 0, late = 0, last = 0;
  for (const t of list) { const r = rec(pid, t.id); if (r.done) { done++; last = Math.max(last, r.at || 0); } else if (daysTo(t.due) < 0) late++; }
  return { total: list.length, done, late, pct: list.length ? Math.round(done / list.length * 100) : 0, last };
}
const sum = ps => { const ss = ps.map(p => stats(p.id)), t = ss.reduce((a, s) => a + s.total, 0), d = ss.reduce((a, s) => a + s.done, 0); return t ? Math.round(d / t * 100) : 0; };
const canCheck = pid => !!S.email && (S.sup || S.myPids.includes(pid));
const myPartners = () => S.partners.filter(p => S.myPids.includes(p.id));
const roleName = () => S.sup ? 'Supervisor' : S.myPids.length ? 'Admin' : 'Signed in, view only';
// Extra buttons for specific tasks: a partner's Box folder, or another page of the portal.
const TASK_LINKS = { t05: { box: true, label: 'Upload document to Box' }, t08: { href: '#social', label: 'Plan your posts on the Social page' } };
const linkFor = (p, t) => { const o = (p.links || {})[t.id]; return okUrl(o) ? o.trim() : okUrl(t.link) ? t.link.trim() : (TASK_LINKS[t.id] || {}).box ? boxFor(p) : ''; };
const pageLink = t => { const L = TASK_LINKS[t.id]; return L && L.href ? `<a class="upl" href="${esc(L.href)}">${esc(L.label)} →</a>` : ''; };
const lateBadge = n => n ? `<span class="lateb" title="${n} task${n === 1 ? '' : 's'} past due"><svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="currentColor"/><path d="M12 6.5v7" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/><circle cx="12" cy="17.3" r="1.5" fill="#fff"/></svg>${n} past due</span>` : '';
const supList = () => [...new Set([...FOUNDERS, ...((S.roles.supervisors) || [])])];

// ---------- render ----------
function render() {
  const views = S.sup ? ['home', 'checklist', 'social', 'overview', 'activity', 'requests', 'responses', 'manage'] : ['home', 'checklist', 'overview', 'social'];
  const guides = S.sup ? ['guide-sup', 'guide-admin'] : S.email && S.myPids.length ? ['guide-admin'] : [];
  if (S.want && S.want !== S.view && (views.includes(S.want) || guides.includes(S.want))) S.view = S.want; // a page opened by link before sign-in finished loading
  if (S.view === 'signin' && S.email) S.view = 'home';
  if (S.view !== 'signin' && !views.includes(S.view) && !guides.includes(S.view)) S.view = 'home';
  const newReqs = S.reqs.filter(r => r.status === 'new').length;
  const labels = { social: 'Social', requests: 'Requests' + (newReqs ? ` (${newReqs})` : ''), home: 'Home', checklist: S.myPids.length && !S.sup ? 'My checklist' : 'Partner pages', overview: 'All partners', activity: 'Activity', manage: 'Manage', responses: 'Responses', guide: 'Guide' };
  $('#nav').innerHTML = views.map(v => `<a href="#${v}"${v === S.view ? ' aria-current="page"' : ''}>${labels[v]}</a>`).join('');
  $('#who').innerHTML = S.email ? '<b>' + esc(S.email) + '</b>' + esc(roleName()) : '';
  $('#authBtns').innerHTML = S.email ? '<button data-act="signout">Sign out</button>' : '<button data-act="signin">Sign in</button>';
  const home = S.view === 'home';
  $('#hero').className = home ? 'uhero' : 'band wrap';
  $('#main').className = home ? 'uhome' : 'band wrap';
  const fs = $('#footSignin'); if (fs) fs.hidden = !!S.email;
  const gs = $('#footGuideSup'), ga = $('#footGuideAdmin'); if (gs) gs.hidden = !guides.includes('guide-sup'); if (ga) ga.hidden = !guides.includes('guide-admin');
  renderHero();
  if (S.mustChange && S.email) return renderNewPw();
  if (S.view === 'signin') return renderSignin();
  if (!['tasks', 'partners', 'progress'].every(k => S.loaded.has(k))) { $('#main').innerHTML = '<p class="empty">Loading…</p>'; return; }
  const ae = document.activeElement;
  if (S.view === S.shownView && ae && $('#main').contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && !ae.readOnly) { S.dirty = true; return; } // don't wipe what someone is typing, unless they changed pages
  S.shownView = S.view;
  S.dirty = false;
  ({ home: renderHome, checklist: renderList, overview: renderOverview, activity: renderActivity, manage: renderManage, requests: renderRequests, social: renderSocial, responses: renderResponses, 'guide-sup': () => renderGuide(GUIDE_SUP), 'guide-admin': () => renderGuide(GUIDE_ADMIN) })[S.view]();
}
function countdown() {
  const d = daysTo(S.cfg.date), name = `<span class="nw">${esc(S.cfg.name || 'A Day of Giving')}</span>`;
  if (d === null) return `<div class="count"><b>Date to be set</b>${name}</div>`;
  const txt = d > 1 ? d + ' days to go' : d === 1 ? 'Tomorrow' : d === 0 ? 'Today is the day' : 'Thank you';
  return `<div class="count"><b>${txt}</b>${name} · ${esc(fmt(S.cfg.date))}</div>`;
}
function renderHero() {
  const h = $('#hero');
  if (S.view === 'home') {
    const pct = sum(S.partners), fin = S.partners.filter(p => { const s = stats(p.id); return s.total && s.done === s.total; }).length;
    h.innerHTML = `<div class="hgrid"><div class="hleft"><img src="images/aday-white.png" width="950" height="656" alt="A Day of Giving logo"><div class="tag">#24hrs2give</div></div>
    <div class="hright"><div class="kicker">Campus-wide readiness</div><div class="bigpct">${pct}%<small>of all partner tasks complete</small></div><div class="meter"><i style="width:${pct}%"></i></div>
    <div class="countrow"><div><b>${S.partners.length}</b>campus partners</div><div><b>${S.tasks.length}</b>tasks each</div><div><b>${fin}</b>partner${fin === 1 ? '' : 's'} finished</div></div>
    <div class="hcount">${countdown()}</div></div></div>`;
    return;
  }
  if (S.view === 'manage') { h.innerHTML = `<div class="hero slim"><div><h1>Manage the portal</h1><p>${S.partners.length} partners · ${S.tasks.length} tasks · ${supList().length} supervisors</p></div></div>`; return; }
  if (S.view === 'social') { h.innerHTML = `<div class="hero"><div><h1>Social media</h1><p>Plan your posts together, and grab official A Day of Giving graphics and sample posts.</p></div><div>${countdown()}</div></div>`; return; }
  if (S.view !== 'checklist') {
    const pct = sum(S.partners);
    const title = { manage: 'Manage the portal', activity: 'Admin activity', overview: 'Campus readiness', signin: 'Sign in', requests: 'Contact requests', social: 'Social media', responses: 'Responses', 'guide-sup': 'Supervisor guide', 'guide-admin': 'Admin guide' }[S.view] || 'USU <span class="nw">A Day of Giving:</span> Partner Portal';
    const logo = S.view === 'home' ? '<img class="hlogo" src="images/aday-white.png" width="950" height="656" alt="A Day of Giving logo">' : '';
    h.innerHTML = `<div class="hero${S.view === 'home' ? ' home' : ''}"><div class="titlerow">${logo}<div><h1>${title}</h1><p>${S.partners.length} campus partner${S.partners.length === 1 ? '' : 's'} · ${S.tasks.length} task${S.tasks.length === 1 ? '' : 's'} each${S.view === 'home' ? ' · <a href="#contact" style="color:#fff">Contact the team</a>' : ''}</p></div></div><div>${countdown()}</div></div>
    <div class="overall"><div class="big">${pct}%<small>of all partner tasks complete</small></div><div class="meter"><i style="width:${pct}%"></i></div></div>
    <div class="phases cats">${catGroups(S.partners).map(g => { const cp = sum(g.ps); return `<div class="ph"><b>${esc(g.c)}</b>${g.ps.length} partners · ${cp}%<div class="meter"><i style="width:${cp}%"></i></div></div>`; }).join('')}</div>`;
    return;
  }
  const p = S.partners.find(x => x.id === S.pid);
  const pick = S.partners.length > 1 ? `<select id="pick" aria-label="Choose partner">${catGroups(S.partners).map(g => `<optgroup label="${esc(g.c)}">${g.ps.map(x => `<option value="${esc(x.id)}"${x.id === S.pid ? ' selected' : ''}>${esc(x.name)}${stats(x.id).late ? ' (' + stats(x.id).late + ' past due)' : ''}</option>`).join('')}</optgroup>`).join('')}</select>` : '';
  if (!p) { h.innerHTML = `<div class="hero"><div><h1>Partner pages</h1><p>${pick ? 'Choose a partner to view.' : ''}</p>${pick}</div><div>${countdown()}</div></div>`; return; }
  const s = stats(p.id), groups = PHASES.map(n => ({ n, s: stats(p.id, S.tasks.filter(t => ph(t) === n)) })).filter(g => g.s.total);
  h.innerHTML = `<div class="hero"><div>${pick ? `<div style="margin-bottom:14px">${pick}</div>` : ''}<h1>${esc(p.name)}</h1><p>${esc(p.contact || '')}</p>
  <div class="big" style="margin-top:18px">${s.pct}%<small>ready</small></div><div class="meter"><i style="width:${s.pct}%"></i></div>
  <div style="color:#CED4DA">${s.done} of ${s.total} tasks done${s.late ? ` · <b style="color:#FFFFFF;text-decoration:underline">${s.late} past due</b>` : ''}</div></div>
  <div>${countdown()}</div></div>
  <div class="phases">${groups.map(g => `<div class="ph"><b>${esc(g.n)}</b>${g.s.done}/${g.s.total}<div class="meter"><i style="width:${g.s.pct}%"></i></div></div>`).join('')}</div>`;
}
function renderNewPw() {
  $('#main').innerHTML = `<section class="card panel"><h2>Create your password</h2><p>You signed in with a temporary password. Choose your own password to finish. You'll use it with <b>${esc(S.email)}</b> from now on.</p>
  <form id="fNewPw" class="form" style="grid-template-columns:minmax(0,1fr)"><input type="email" autocomplete="username" value="${esc(S.email)}" hidden><label>New password<input id="np1" type="password" required minlength="10" autocomplete="new-password" aria-describedby="npHelp"></label><label>Type it again<input id="np2" type="password" required minlength="10" autocomplete="new-password"></label>
  <p class="small" id="npHelp" style="margin:0">At least 10 characters. A short phrase you'll remember works well, like "Aggies give back 2027".</p><div><button class="pri">Save my password</button></div></form></section>`;
}
function renderSignin() {
  const m = $('#main');
  if (S.needEmail) {
    m.innerHTML = `<section class="card panel"><h2>Confirm your email</h2><p>Please enter the email address the sign-in link was sent to.</p><form id="fConfirm" class="form" style="grid-template-columns:minmax(0,1fr)"><label>Email<input id="cfEmail" type="email" required autocomplete="email"></label><div><button class="pri">Finish signing in</button></div></form></section>`;
    return;
  }
  m.innerHTML = S.linkSent
    ? `<section class="card panel"><h2>Check your email</h2><p>We sent a sign-in link to <b>${esc(S.linkSent)}</b>. Open it on this device to finish signing in. It can take a minute to arrive and often lands in <b>Junk Email</b>, from noreply@usu-day-of-giving-portal.firebaseapp.com. If it does, mark it "Not junk."</p><button data-act="resend">Use a different email</button></section>`
    : `<section class="card panel"><h2>Sign in</h2><p>Supervisors and partner admins sign in with their USU email and password. Everyone else can view campus progress without signing in.</p>
      <form id="fPw" class="form" style="grid-template-columns:minmax(0,1fr)"><label>USU email<input id="pwEmail" type="email" required autocomplete="username" placeholder="name@usu.edu"></label><label>Password<input id="pwPass" type="password" required autocomplete="current-password"></label><div><button class="pri">Sign in</button></div></form>
      <p class="small">First time? Use the temporary password the Annual Giving team sent you. You'll choose your own password right after. Forgot your password? Ask the team for a new temporary one.</p>
      <details class="altsign"><summary>Or get a one-time sign-in link by email</summary><p class="small">The email can take a minute and often lands in Junk.</p><form id="fSignin" class="form" style="grid-template-columns:minmax(0,1fr)"><label>USU email<input id="siEmail" type="email" required autocomplete="email" placeholder="name@usu.edu"></label><div><button class="pri">Email me a sign-in link</button></div></form></details></section>`;
}
function renderList() {
  const m = $('#main'), p = S.partners.find(x => x.id === S.pid);
  if (!p) { m.innerHTML = '<div class="empty"><h2>No partners yet</h2></div>'; return; }
  if (!S.tasks.length) { m.innerHTML = '<div class="empty"><h2>No tasks yet</h2><p>The Day of Giving team hasn\'t posted the checklist yet.</p></div>'; return; }
  const ed = canCheck(p.id), f = S.filter, ts = sorted().filter(t => { const d = !!rec(p.id, t.id).done; return f === 'all' || (f === 'done' ? d : !d); });
  const groups = [...PHASES, 'Other'].map(n => ({ n, ts: ts.filter(t => ph(t) === n) })).filter(g => g.ts.length);
  const msg = ed ? `You can check off tasks for ${esc(p.name)}. Checks and notes are shared with its admins and the supervisors, who can also see when you last visited.`
    : S.email ? `View only. Admins assigned to ${esc(p.name)} check off these tasks.` : `View only. Partner admins <button class="link" data-act="signin">sign in</button> to check off tasks.`;
  m.innerHTML = `<div class="bar"><div class="chips">${[['all', 'All'], ['todo', 'To do'], ['done', 'Done']].map(([v, l]) => `<button data-act="filter" data-v="${v}" aria-pressed="${f === v}">${l}</button>`).join('')}</div><span class="small">${msg}</span></div>
  ${groups.length ? groups.map(g => { const s = stats(p.id, S.tasks.filter(t => ph(t) === g.n)); return `<section class="group"><h2>${esc(g.n)}<span>${s.done} of ${s.total} done</span></h2>${g.ts.map(t => taskRow(p, t, ed)).join('')}</section>`; }).join('') : `<p class="empty">${f === 'done' ? 'Nothing checked off yet.' : 'Everything is done. Nicely handled.'}</p>`}`;
}
function taskRow(p, t, ed) {
  const r = rec(p.id, t.id), n = (S.notes[p.id] || {})[t.id] || {}, d = !!r.done, dd = daysTo(t.due), late = !d && dd !== null && dd < 0, k = p.id + '|' + t.id;
  const dueTxt = t.due ? (late ? 'Past due · ' : 'Due ') + fmt(t.due) : '';
  const tick = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
  const head = `<div class="tt">${esc(t.title)}</div>${dueTxt ? `<span class="due${late ? ' late' : ''}">${esc(dueTxt)}</span>` : '<span></span>'}${t.detail ? `<div class="dt">${esc(t.detail)}</div>` : ''}`;
  if (!ed) return `<div class="task${d ? ' done' : ''}"><span class="chk ro" role="img" aria-label="${d ? 'Done' : 'Not done yet'}">${tick}</span>${head}${d || pageLink(t) ? `<div class="meta">${pageLink(t)}${d ? `<span>Completed ${esc(when(r.at))}</span>` : ''}</div>` : ''}</div>`;
  const url = linkFor(p, t), up = url ? `<a class="upl" href="${esc(url)}" target="_blank" rel="noopener">${esc(t.linkLabel || (TASK_LINKS[t.id] || {}).label || 'Open upload folder')} ↗</a>` : '';
  return `<div class="task${d ? ' done' : ''}"><button class="chk" data-act="toggle" data-t="${esc(t.id)}" aria-pressed="${d}" aria-label="${d ? 'Mark not done' : 'Mark done'}: ${esc(t.title)}">${tick}</button>${head}
  <div class="meta">${pageLink(t)}${up}${d ? `<span>Done by ${esc(n.by || 'a partner admin')}, ${esc(when(r.at))}</span>` : ''}${n.note && S.openNote !== k ? `<span>Note: ${esc(n.note)}</span>` : ''}<button data-act="note" data-t="${esc(t.id)}">${S.openNote === k ? 'Close note' : n.note ? 'Edit note' : 'Add note'}</button></div>
  ${S.openNote === k ? `<div class="note"><textarea id="note-box" data-t="${esc(t.id)}" aria-label="Note for ${esc(t.title)}" placeholder="Who's on it, links, what's left…">${esc(n.note || '')}</textarea></div>` : ''}${FORMS[t.id] ? taskForm(p, t) : ''}</div>`;
}
function renderHome() {
  const mine = myPartners(), ev = esc(S.cfg.name || 'A Day of Giving'), yr = pd(S.cfg.date) ? ' ' + pd(S.cfg.date).getFullYear() : '';
  const phase = PHASES.map(n => { const ts = S.tasks.filter(t => ph(t) === n); let d = 0; for (const p of S.partners) for (const t of ts) if (rec(p.id, t.id).done) d++; const tot = ts.length * S.partners.length; return tot ? `<span>${esc(n)}<b>${Math.round(d / tot * 100)}%</b></span>` : ''; }).join('');
  const ctaBtn = mine.length ? `<a class="btn round" href="#checklist" data-act="openMine">Open my checklist</a>` : !S.email ? `<button class="btn round" data-act="signin">Partner admins: sign in</button>` : `<a class="btn round" href="#checklist">See partner pages</a>`;
  const ico = { check: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>', up: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/>', help: '<circle cx="12" cy="12" r="10"/><path d="M9.2 9.4a2.9 2.9 0 1 1 4.1 2.6c-.8.4-1.3 1.1-1.3 2v.7"/><circle cx="12" cy="17.6" r="1.15" fill="currentColor" stroke="none"/>' };
  const feat = (i, h, p, btn) => `<div class="feat"><div class="art"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ico[i]}</svg></div><h3>${h}</h3><p>${p}</p><div class="act">${btn}</div></div>`;
  const myBtn = mine.length ? '<a class="btn dark" href="#checklist" data-act="openMine">Open my checklist</a>' : S.email ? '<a class="btn dark" href="#checklist">Partner pages</a>' : '<button class="btn dark" data-act="signin">Sign in</button>';
  const groups = catGroups(S.partners).map(g => `<div class="pgroup"><h3>${esc(g.c)} <small>${g.ps.length} partner${g.ps.length === 1 ? '' : 's'} · ${sum(g.ps)}% complete</small></h3><div class="plist">${g.ps.map(p => { const s = stats(p.id); return `<button class="ptile" data-act="open" data-p="${esc(p.id)}"><span class="pn"><span>${esc(p.name)}</span><span class="pp">${s.pct}%</span></span>${lateBadge(s.late)}<span class="mini"><i style="width:${s.pct}%"></i></span></button>`; }).join('')}</div></div>`).join('');
  const cs = (S.contacts || []).filter(c => c && c.name);
  $('#main').innerHTML = `
  <div class="utitle"><h1>Get Ready for ${ev}${yr}</h1><div class="rule"></div></div>
  <section class="darkband"><div class="uwrap">
    <h2>Every partner, every task, one place.</h2>
    <p class="lead">Colleges, statewide campuses and campus-wide programs track their preparation here. Anyone can see progress; assigned partner admins check off their own list.</p>
    <div class="ucats">${catGroups(S.partners).map(g => { const cp = sum(g.ps); return `<div class="ucat"><b>${esc(g.c)} <span>${cp}%</span></b><div class="meter"><i style="width:${cp}%"></i></div><small>${g.ps.length} partner${g.ps.length === 1 ? '' : 's'}</small></div>`; }).join('')}</div>
    ${phase ? `<h3>Where everyone is in the timeline</h3><div class="uphases">${phase}</div>` : ''}
    ${ctaBtn}
  </div></section>
  <div class="uwrap"><div class="feats">
    ${feat('check', mine.length ? esc(mine[0].name) : 'Your checklist', mine.length ? `Your checklist is ${stats(mine[0].id).pct}% complete. Pick up where you left off.` : `Partner admins sign in with their USU email to check off their partner's ${S.tasks.length} tasks.`, myBtn)}
    ${feat('up', 'Submit photos', 'Every partner has its own Box folder for high-resolution photos and video for your giving page and social posts. Find yours in your checklist.', '<a class="btn dark" href="#checklist">Find your folder</a>')}
    ${feat('help', 'Need help?', 'Questions about funds, matches or the timeline? The Annual Giving team is here to help you get ready.', '<a class="btn dark" href="#contact">Contact us</a>')}
  </div></div>
  <section class="upartners"><div class="uwrap"><h2>Partner Progress</h2><p class="sub">Choose any partner to see its full checklist.</p>${groups || '<p class="sub">No campus partners yet.</p>'}</div></section>
  <section class="ucontacts" id="contact"><div class="uwrap"><h2>Questions? Contact Annual Giving</h2><div class="people">${cs.map(c => `<div class="person"><b>${esc(c.name)}</b>${c.role ? `<small>${esc(c.role)}</small>` : ''}${okEmail(c.email) ? `<div class="row"><a href="mailto:${esc(c.email)}">${esc(c.email)}</a><button class="cp" data-act="copy" data-v="${esc(c.email)}">Copy</button></div>` : ''}${c.phone ? `<div>${esc(c.phone)}</div>` : ''}</div>`).join('') || '<p class="sub">Contact details coming soon.</p>'}</div>${requestForm()}</div></section>`;
}
const tms = t => t && t.toMillis ? t.toMillis() : (typeof t === 'number' ? t : 0);
const TOPICS = ['General question', 'Checklist help', 'Photo and video uploads (Box)', 'Admin access or sign-in', 'Funds, matches or goals', 'Something else'];
function requestForm() {
  if (S.reqSent) return `<div class="reqform" id="reqForm" tabindex="-1" role="status"><h3>Thank you, your message was sent</h3><p>The Annual Giving team will reply by email, usually within two business days.</p><button class="btn dark" data-act="reqAgain">Send another message</button></div>`;
  const v = k => esc(S.draft[k] ?? (k === 'email' ? S.email || '' : k === 'partner' ? ((myPartners()[0] || {}).name || '') : ''));
  const sel = (k, cur) => cur === (S.draft[k] ?? (k === 'partner' ? ((myPartners()[0] || {}).name || '') : '')) ? ' selected' : '';
  return `<form class="reqform" id="fRequest" novalidate><h3>Send us a message</h3><p>Ask a question or request help. Fields marked * are required.</p>
  <div class="form">
    <label>Your name *<input name="name" data-draft maxlength="100" required autocomplete="name" value="${v('name')}"></label>
    <label>Email *<input name="email" data-draft type="email" maxlength="120" required autocomplete="email" value="${v('email')}"></label>
    <label>Your area or partner<select name="partner" data-draft><option value="">Choose one (optional)</option>${catGroups(S.partners).map(g => `<optgroup label="${esc(g.c)}">${g.ps.map(p => `<option${sel('partner', p.name)}>${esc(p.name)}</option>`).join('')}</optgroup>`).join('')}<option${sel('partner', 'Not listed')}>Not listed</option></select></label>
    <label>Topic<select name="topic" data-draft>${TOPICS.map(t => `<option${sel('topic', t) || (!S.draft.topic && t === TOPICS[0] ? ' selected' : '')}>${t}</option>`).join('')}</select></label>
    <label class="full">Message *<textarea name="message" data-draft maxlength="2000" required rows="5">${v('message')}</textarea></label>
    <label class="hp" aria-hidden="true">Website<input name="website" tabindex="-1" autocomplete="off"></label>
    <div class="full"><button class="btn">Send message</button></div>
  </div></form>`;
}
function renderRequests() {
  const rs = S.reqs, n = rs.filter(r => r.status === 'new').length;
  const dt = t => { const m = tms(t); return m ? new Date(m).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Just now'; };
  $('#main').innerHTML = `<section class="card"><h2 class="gh">Contact requests<span>${n} new · ${rs.length} total</span></h2><p class="small">Messages sent from the contact form on the home page. Only supervisors can see them. Reply by email, then mark the request handled.</p></section>
  ${rs.map(r => { const mail = `mailto:${r.email}?subject=${encodeURIComponent('Re: ' + (r.topic || 'Your A Day of Giving question'))}&body=${encodeURIComponent('Hi ' + r.name + ',\n\n\n\n---\nYou wrote:\n' + r.message)}`;
    return `<section class="card req${r.status === 'new' ? ' new' : ''}"><div class="row" style="justify-content:space-between;align-items:start"><div><h3>${esc(r.topic || 'Message')}${r.status === 'new' ? ' <span class="badge">New</span>' : ''}</h3><div class="small">${esc(r.name)} · <a href="mailto:${esc(r.email)}">${esc(r.email)}</a>${r.partner ? ' · ' + esc(r.partner) : ''} · ${esc(dt(r.at))}</div></div>
    <div class="row">${okEmail(r.email) ? `<a class="upl" href="${esc(mail)}">Reply by email</a>` : ''}<button data-act="reqDone" data-v="${esc(r.id)}">${r.status === 'new' ? 'Mark handled' : 'Mark new'}</button><button class="dang" data-act="reqDel" data-v="${esc(r.id)}">${S.confirm === 'r' + r.id ? 'Confirm delete' : 'Delete'}</button></div></div>
    <p class="reqmsg">${esc(r.message)}</p></section>`; }).join('') || '<p class="empty">No requests yet.</p>'}`;
}
// ---------- social: shared posting calendar + campaign toolkit ----------
const PLATFORMS = ['Instagram', 'Facebook', 'LinkedIn', 'X (Twitter)', 'TikTok', 'Threads', 'YouTube', 'Email', 'Other'];
const PSTAT = ['Idea', 'Drafted', 'Scheduled', 'Posted'];
const calOK = () => S.sup || /@usu\.edu$/.test(S.email || '');
const canPost = pid => !!S.email && (S.sup || S.myPids.includes(pid));
const postable = () => S.sup ? [...S.partners].sort(byName) : myPartners();
const longDate = d => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const pName = pid => (S.partners.find(p => p.id === pid) || {}).name || 'Unknown partner';
const catIdx = pid => Math.max(0, CATS.indexOf(catOf(S.partners.find(p => p.id === pid) || {})));
const ADOG = 'https://www.usu.edu/adayofgiving/';
function renderSocial() {
  const tab = S.socTab === 'kit' ? 'kit' : 'cal';
  const tabs = `<div class="soctabs" role="tablist"><button role="tab" aria-selected="${tab === 'cal'}" data-act="socTab" data-v="cal">Posting calendar</button><button role="tab" aria-selected="${tab === 'kit'}" data-act="socTab" data-v="kit">Graphics &amp; sample posts</button></div>`;
  $('#main').innerHTML = tabs + (tab === 'cal' ? calendarHtml() : kitHtml());
}
// Important dates: set by supervisors, shown to everyone above the calendar (config/dates)
function importantDates() {
  const list = [...S.dates].sort((a, b) => a.date.localeCompare(b.date)), e = S.editDate ? S.dates.find(x => x.id === S.editDate) || {} : {};
  const rows = list.map(x => { const d = pd(x.date), n = daysTo(x.date), past = n < 0;
    return `<li class="impd${past ? ' past' : ''}"><div class="impcal" aria-hidden="true"><b>${d ? d.toLocaleDateString(undefined, { month: 'short' }) : ''}</b><span>${d ? d.getDate() : ''}</span></div>
    <div class="impbody"><b>${esc(x.title)}</b><div class="small">${esc(d ? longDate(d) : '')}${n === 0 ? ' · Today' : n > 0 ? ` · in ${n} day${n === 1 ? '' : 's'}` : ' · Passed'}</div>${x.note ? `<p>${esc(x.note)}</p>` : ''}</div>
    ${S.sup ? `<div class="row"><button data-act="dateEdit" data-v="${esc(x.id)}">Edit</button><button class="dang" data-act="dateDel" data-v="${esc(x.id)}">${S.confirm === 'd' + x.id ? 'Confirm delete' : 'Delete'}</button></div>` : ''}</li>`; }).join('');
  const form = S.sup ? `<form id="fDate" class="form" style="margin-top:16px"><label>Date<input name="date" type="date" required value="${esc(e.date || '')}"></label><label>What's happening<input name="title" required maxlength="80" placeholder="Example: Giving pages go live" value="${esc(e.title || '')}"></label>
    <label class="full">Details (optional)<input name="note" maxlength="240" value="${esc(e.note || '')}"></label><div class="full row"><button class="pri">${S.editDate ? 'Save changes' : 'Add date'}</button>${S.editDate ? '<button type="button" data-act="dateCancel">Cancel</button>' : ''}</div></form>` : '';
  return `<section class="card impdates"><h2>Important dates</h2>${rows ? `<ul class="implist">${rows}</ul>` : '<p class="small" style="margin:6px 0 0">Dates coming soon. Check back here for deadlines and key campaign dates.</p>'}${form}</section>`;
}
async function saveDate(f) {
  const g = k => f.elements[k].value.trim(), d = { id: S.editDate || nid('d'), date: g('date'), title: g('title'), note: g('note') };
  if (!pd(d.date) || !d.title) { toast('Please add a date and what is happening'); return; }
  const list = [...S.dates.filter(x => x.id !== d.id), d];
  if (await run(() => setDoc(doc(db, 'config', 'dates'), { list }), S.editDate ? 'Date updated' : 'Date added')) { S.editDate = null; f.reset(); render(); }
}
function calendarHtml() {
  const ev = pd(S.cfg.date), evName = esc(S.cfg.name || 'A Day of Giving');
  const start = ev ? new Date(ev.getFullYear(), ev.getMonth(), ev.getDate() - 60) : null;
  const inWin = ds => ev && ds >= ymd(start) && ds <= ymd(ev);
  const posts = S.calMine && S.myPids.length ? S.posts.filter(p => S.myPids.includes(p.pid)) : S.posts;
  const planned = new Set(S.posts.map(p => p.pid)).size;
  const intro = `<section class="calintro"><h2>Plan your posts 60 days out</h2>
  <p>The partners with the strongest Day of Giving results start early. Build your social media plan beginning <b>60 days before ${evName}</b>${ev ? `, on <b>${esc(longDate(start))}</b>` : ''}, and add every post to this shared calendar: save-the-dates, student and faculty stories, matching-gift announcements, day-of reminders and thank-yous.</p>
  <p>Everyone can see when other partners are posting, so you can share each other's posts and keep the whole campus visible. More than one partner can post on the same day: just add yours to that date.</p>
  ${ev ? `<p class="calkey"><span class="k win"></span>60-day planning window · <span class="k ev"></span>${evName}, ${esc(fmt(S.cfg.date))}</p>` : '<p class="calkey">The event date has not been set yet. Supervisors can set it under Manage.</p>'}
  ${calOK() ? `<div class="calstats"><div><b>${S.posts.length}</b>posts planned</div><div><b>${planned}</b>of ${S.partners.length} partners have a plan</div>${ev ? `<div><b>${Math.max(0, daysTo(ymd(start)))}</b>days until the 60-day window opens</div>` : ''}</div>` : ''}</section>`;
  if (!calOK()) return intro + importantDates() + `<section class="card row" style="justify-content:space-between"><div><h2>See the shared calendar</h2><p class="small" style="margin:4px 0 0">Sign in with your USU email to see every partner's planned posts and add your own.</p></div>${S.email ? '' : '<button class="pri" data-act="signin">Sign in</button>'}</section>`;
  const cur = S.calMonth || (start && daysTo(ymd(start)) > 0 ? ymd(start).slice(0, 7) : ymd(new Date()).slice(0, 7));
  S.calMonthShown = cur;
  const [y, m] = cur.split('-').map(Number), first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate(), lead = first.getDay();
  const byDate = {}; for (const p of posts) (byDate[p.date] = byDate[p.date] || []).push(p);
  for (const k in byDate) byDate[k].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  const todayS = ymd(new Date());
  let cells = '';
  for (let i = 0; i < lead; i++) cells += '<div class="cday out" aria-hidden="true"></div>';
  for (let d = 1; d <= days; d++) {
    const ds = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`, ps = byDate[ds] || [];
    const cls = ['cday', inWin(ds) ? 'win' : '', ev && ds === ymd(ev) ? 'ev' : '', ds === todayS ? 'today' : '', ds === S.calDay ? 'sel' : ''].join(' ');
    cells += `<button class="${cls}" data-act="calDay" data-v="${ds}" aria-label="${esc(longDate(pd(ds)))}: ${ps.length} post${ps.length === 1 ? '' : 's'}${ev && ds === ymd(ev) ? ', ' + evName : ''}" aria-pressed="${ds === S.calDay}"><span class="dn">${d}</span>${ev && ds === ymd(ev) ? '<span class="evtag">Day of Giving</span>' : ''}${S.dates.filter(x => x.date === ds).map(x => `<span class="imptag">${esc(x.title)}</span>`).join('')}${ps.slice(0, 3).map(p => `<span class="chip c${catIdx(p.pid)}">${esc(pName(p.pid))}</span>`).join('')}${ps.length > 3 ? `<span class="more">+${ps.length - 3} more</span>` : ''}${ps.length ? `<span class="cnt">${ps.length}</span>` : ''}</button>`;
  }
  const mName = first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const head = `<div class="calbar"><div class="row"><button data-act="calMove" data-v="-1" aria-label="Previous month">‹</button><h2 aria-live="polite">${esc(mName)}</h2><button data-act="calMove" data-v="1" aria-label="Next month">›</button></div>
  <div class="row"><button data-act="calJump" data-v="today">This month</button>${ev ? '<button data-act="calJump" data-v="window">60 days out</button><button data-act="calJump" data-v="event">Day of Giving</button>' : ''}${S.myPids.length ? `<button data-act="calMine" aria-pressed="${!!S.calMine}">${S.calMine ? 'Showing my partner' : 'Showing all partners'}</button>` : ''}</div></div>`;
  const legend = `<p class="legend">${CATS.map((c, i) => `<span><span class="chip c${i}">${esc(c)}</span></span>`).join('')}</p>`;
  const grid = `<div class="calgrid" role="grid">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(w => `<div class="wd" role="columnheader">${w}</div>`).join('')}${cells}</div>`;
  return intro + importantDates() + `<section class="card">${head}${legend}${grid}</section>` + dayPanel(byDate) + upcoming(posts);
}
function dayPanel(byDate) {
  const ds = S.calDay; if (!ds) return `<section class="card"><p class="small" style="margin:0">Choose a day on the calendar to see its posts${postable().length ? ' or add one' : ''}.</p></section>`;
  const ps = byDate[ds] || [], e = S.editPost ? S.posts.find(p => p.id === S.editPost) : null, mine = postable();
  const list = ps.map(postRow).join('') || '<p class="small">No posts planned for this day yet.</p>';
  const form = mine.length ? `<form id="fPost" class="form postform"><h3 class="full">${e ? 'Edit post' : 'Add a post on this day'}</h3>
    <label>Partner<select id="poPid">${mine.map(p => `<option value="${esc(p.id)}"${(e ? e.pid : (S.calMine || !S.sup ? S.myPids[0] : S.myPids[0])) === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label>Date<input id="poDate" type="date" required value="${esc(e ? e.date : ds)}"></label>
    <label>Platform<select id="poPlat">${PLATFORMS.map(x => `<option${(e ? e.platform : 'Instagram') === x ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
    <label>Time (optional)<input id="poTime" type="time" value="${esc(e ? e.time || '' : '')}"></label>
    <label>Status<select id="poStat">${PSTAT.map(x => `<option${(e ? e.status : 'Idea') === x ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
    <label class="full">What's the post about?<textarea id="poText" required maxlength="500" placeholder="Example: Student spotlight video for the scholarship fund, with a link to our giving page">${esc(e ? e.text : '')}</textarea></label>
    <div class="full row"><button class="pri">${e ? 'Save changes' : 'Add to calendar'}</button>${e ? '<button type="button" data-act="postCancel">Cancel</button>' : ''}</div></form>`
    : `<p class="small">Only assigned partner admins can add posts. Contact the Annual Giving team if you need access.</p>`;
  return `<section class="card" id="dayPanel" tabindex="-1"><h2 class="gh">${esc(longDate(pd(ds)))}<span>${ps.length} post${ps.length === 1 ? '' : 's'} planned</span></h2>${list}${form}</section>`;
}
function postRow(p) {
  const ed = canPost(p.pid);
  return `<div class="post c${catIdx(p.pid)}"><div class="row" style="justify-content:space-between;align-items:start"><div><b>${esc(pName(p.pid))}</b><div class="small">${esc(p.platform)}${p.time ? ' · ' + esc(new Date('1970-01-01T' + p.time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })) : ''} · <span class="pstat s-${esc(p.status.toLowerCase())}">${esc(p.status)}</span></div></div>
  ${ed ? `<div class="row"><button data-act="postEdit" data-v="${esc(p.id)}">Edit</button><button class="dang" data-act="postDel" data-v="${esc(p.id)}">${S.confirm === 'q' + p.id ? 'Confirm delete' : 'Delete'}</button></div>` : ''}</div><p>${esc(p.text)}</p></div>`;
}
function upcoming(posts) {
  const t = ymd(new Date()), up = posts.filter(p => p.date >= t).sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99').localeCompare(b.time || '99')).slice(0, 40);
  if (!up.length) return '';
  let last = '', out = '';
  for (const p of up) { if (p.date !== last) { out += `<h3 class="update">${esc(longDate(pd(p.date)))}</h3>`; last = p.date; } out += postRow(p); }
  return `<section class="card"><h2 class="gh">Coming up<span>Next ${up.length} planned post${up.length === 1 ? '' : 's'}</span></h2>${out}</section>`;
}
function kitHtml() {
  const evd = pd(S.cfg.date), dShort = evd ? evd.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) : '[date]';
  const dOrd = evd ? dShort + (n => n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th')(evd.getDate()) : '[date]';
  const img = (dir, files, w, h, label) => `<div class="kitgrid">${files.map(([f, alt]) => `<figure><a href="${ADOG}images/${dir}/${f}" target="_blank" rel="noopener"><img src="${ADOG}images/${dir}/${f}" alt="${esc(alt)}" loading="lazy"${w ? ` width="${w}" height="${h}"` : ''}></a><figcaption><a href="${ADOG}images/${dir}/${f}" target="_blank" rel="noopener">Open full size${label ? ' · ' + label : ''}</a></figcaption></figure>`).join('')}</div>`;
  const save = '<p class="kithint">Open an image full size, then right-click (or press and hold on a phone) and choose "Save image as."</p>';
  const socials = [['Instagram', 'https://www.instagram.com/utahstatealumni/', 'Instagram-Logo.jpg'], ['Facebook', 'https://www.facebook.com/UtahStateAlumni', 'Facebook-Logo.jpg'], ['Twitter', 'https://twitter.com/UtahStateAlumni', 'Twitter-Logo.jpg'], ['LinkedIn', 'https://www.linkedin.com/company/usualumni/', 'LinkedIn-Logo.jpg']];
  const sample = [
    ['The journey starts TODAY! 🚗💙', `Join me on ${dOrd} for A Day of Giving and help fuel the road to student success. Visit adayofgiving.usu.edu #adayofgiving #24hrs2give`],
    ['One road. One destination. One Aggie family.', 'Every mile we travel together makes a difference. Give today at adayofgiving.usu.edu #adayofgiving #24hrs2give'],
    ['24 hours. One unforgettable road trip.', 'Let’s see how far Aggies can go together. Give now at adayofgiving.usu.edu #adayofgiving #24hrs2give'],
    [`Today's the day—${dShort}!`, 'Buckle up and help us drive student success forward. I’m in. Are you? 🚗 adayofgiving.usu.edu #adayofgiving #24hrs2give'],
    ['', "I gave because [insert reason]. There's still time to hop in and help fuel the next generation of Aggies! adayofgiving.usu.edu #adayofgiving #24hrs2give"],
    ["We've got 24 hours to hit the road together.", 'Every gift helps move students one mile closer to success. Give today at adayofgiving.usu.edu #adayofgiving #24hrs2give'],
    ["Don't miss the departure!", `${dOrd} is your chance to help drive the future of Utah State. Every gift keeps us moving forward. adayofgiving.usu.edu #adayofgiving #24hrs2give`]];
  const trio = [['oldmain_pres', 'Old Main with the A Day of Giving campaign graphic'], ['pres_point', 'USU president pointing, A Day of Giving campaign graphic'], ['scooter_original', 'Scooter graphic for A Day of Giving']];
  return `<section class="kitsec"><h2>Get involved</h2><p>Use the resources below to help demonstrate your Aggie pride and spread the word about A Day of Giving — 24 Hours of USU Giving. Every <b>#adayofgiving #24hrs2give</b> post and email you share leading up to and on A Day of Giving will contribute to the success of the day.</p>
  <div class="socials">${socials.map(([n, u, f]) => `<a href="${u}" target="_blank" rel="noopener"><img src="${ADOG}images/${f}" alt="" loading="lazy"><b>${n}</b></a>`).join('')}</div></section>
  <section class="kitsec"><h2>Official campaign graphic</h2>${save}${img('2026', [['ADOG2026.png', 'A Day of Giving 2026 campaign graphic']], 0, 0, '')}${img('2023', [['aday_blue_no_year.png', 'A Day of Giving logo, blue'], ['aday_lightblue_no_year.png', 'A Day of Giving logo, light blue'], ['aday_fullcolor_no_year.png', 'A Day of Giving logo, full color'], ['aday_white_no_year.png', 'A Day of Giving logo, white']], 0, 0, '').replace('class="kitgrid"', 'class="kitgrid logos"')}</section>
  <section class="kitsec"><h2>Instagram, Facebook and Twitter</h2>${save}${img('2026', trio.map(([f, a]) => [f + '_1080x1080.jpg', a + ', square']), 1080, 1080, '1080 × 1080')}</section>
  <section class="kitsec"><h2>Instagram posts</h2>${save}${img('2026', trio.map(([f, a]) => [f + '_1080x1440.jpg', a + ', portrait']), 1080, 1440, '1080 × 1440')}</section>
  <section class="kitsec"><h2>Instagram story</h2>${save}${img('2026', trio.map(([f, a]) => [f + '_1080x1920.jpg', a + ', story']), 1080, 1920, '1080 × 1920').replace('class="kitgrid"', 'class="kitgrid story"')}</section>
  <section class="kitsec"><h2>Profile banner image</h2><p class="kithint">Show your Aggie pride on A Day of Giving by changing your cover photo on Facebook and Twitter.</p>${img('2026', [['Profile_banner_1.png', 'A Day of Giving profile banner 1'], ['Profile_banner_2.png', 'A Day of Giving profile banner 2']], 0, 0, '').replace('class="kitgrid"', 'class="kitgrid wide"')}</section>
  <section class="kitsec"><h2>Donor badge</h2>${save}${img('2026', [['ADOG_Social_Badge_26.png', 'A Day of Giving donor badge']], 0, 0, '').replace('class="kitgrid"', 'class="kitgrid one"')}</section>
  <section class="kitsec"><h2>Printables</h2><p class="kithint">Open full size, save, and print these.</p>${img('2026', [['ADOG_Color_Page_26.png', 'A Day of Giving coloring page'], ['adog_poster_26_md.jpg', 'A Day of Giving poster']], 0, 0, '')}${img('2025', [['I-Made-A-Gift-ADOG-25.png', 'I made a gift sign for A Day of Giving']], 0, 0, '')}</section>
  <section class="kitsec"><h2>Sample social media posts</h2><p class="kithint">Copy a post, then add your own photo and giving page link.${evd ? '' : ' Dates show as [date] until the event date is set.'}</p>
  <div class="samples">${sample.map(([h, b], i) => { const t = (h ? h + ' ' : '') + b; return `<div class="sample"><p>${h ? `<b>${esc(h)}</b> ` : ''}${esc(b)}</p><button class="cp" data-act="copy" data-v="${esc(t)}" aria-label="Copy sample post ${i + 1}">Copy</button></div>`; }).join('')}</div></section>
  <section class="kitsec"><h2>Toolkit for USU staff</h2><p><a class="btn" href="${ADOG}files/Staff_A_Day_of_Giving_Toolkit_2026.pdf" target="_blank" rel="noopener">Download Social Media Toolkit (PDF)</a></p></section>`;
}
function renderOverview() {
  if (!S.partners.length) { $('#main').innerHTML = '<div class="empty"><h2>No partners yet</h2><a href="#manage">Add partners under Manage</a></div>'; return; }
  const behind = S.partners.filter(p => stats(p.id).late && (S.admins[p.id] || []).length), noAdmin = S.partners.filter(p => stats(p.id).late && !(S.admins[p.id] || []).length);
  const top = S.sup ? `<section class="card row" style="justify-content:space-between"><div><h2 style="margin:0">Reminders</h2><p class="small" style="margin:4px 0 0">${behind.length ? `${behind.length} partner${behind.length === 1 ? ' has' : 's have'} tasks past their deadline.` : 'No partners with admins are behind right now.'}${noAdmin.length ? ` ${noAdmin.length} more ${noAdmin.length === 1 ? 'is' : 'are'} behind but ${noAdmin.length === 1 ? 'has' : 'have'} no admin yet.` : ''} <b>Remind</b> opens an email in Outlook for you to send.</p></div>${behind.length ? '<button class="pri" data-act="remindAll">Remind everyone who is behind</button>' : ''}</section>` : '';
  $('#main').innerHTML = top + catGroups(S.partners).map(g => {
    const rows = g.ps.map(p => ({ p, s: stats(p.id) })).sort((a, b) => b.s.pct - a.s.pct || byName(a.p, b.p));
    return `<section class="card scroll"><h2 class="gh">${esc(g.c)}<span>${g.ps.length} partner${g.ps.length === 1 ? '' : 's'} · ${sum(g.ps)}% complete</span></h2><table class="stack"><thead><tr><th>Partner</th><th>Progress</th><th style="text-align:right">Done</th><th style="text-align:right">Past due</th>${S.sup ? '<th>Admins</th>' : ''}<th>Last check-off</th>${S.sup ? '<th>Reminder</th>' : ''}</tr></thead><tbody>${rows.map(({ p, s }) => `<tr><td><button class="link" data-act="open" data-p="${esc(p.id)}">${esc(p.name)}</button> ${lateBadge(s.late)}<div class="small">${esc(p.contact || '')}</div></td><td><div class="mini"><i style="width:${s.pct}%"></i></div></td><td class="n">${s.pct}% · ${s.done}/${s.total}</td><td class="n" style="${s.late ? 'color:var(--red);font-weight:600' : ''}">${s.late}</td>${S.sup ? `<td>${(S.admins[p.id] || []).length}</td>` : ''}<td>${s.last ? esc(when(s.last)) : '—'}</td>${S.sup ? `<td data-l="Reminder">${s.late ? ((S.admins[p.id] || []).length ? `<button class="cp" data-act="remind" data-p="${esc(p.id)}">Remind</button>` : '<span class="small">No admin</span>') : ''}${p.remindedAt ? `<div class="small">Reminded ${esc(when(p.remindedAt))}</div>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table></section>`;
  }).join('');
}
// Reminder emails for partners with tasks past their deadline (opens the supervisor's email app)
const lateTasks = pid => sorted().filter(t => !rec(pid, t.id).done && daysTo(t.due) < 0);
const mailto = (to, subject, body, bcc) => `mailto:${to || ''}?${bcc ? 'bcc=' + encodeURIComponent(bcc) + '&' : ''}subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
const signoff = () => { const cs = (S.contacts || []).filter(c => c && c.name); return (cs.length ? 'Need help or more time? Reply to this email or contact ' + cs.map(c => c.name + (okEmail(c.email) ? ' (' + c.email + ')' : '')).join(' or ') + '.' : 'Need help or more time? Just reply to this email.') + '\n\nThank you,\nThe Day of Giving team'; };
function remindMail(p) {
  const ts = lateTasks(p.id);
  return mailto((S.admins[p.id] || []).join(','), `Reminder: ${ts.length} A Day of Giving task${ts.length === 1 ? '' : 's'} past due for ${p.name}`,
    `Hi,\n\nThis is a friendly reminder that ${p.name} has ${ts.length} task${ts.length === 1 ? '' : 's'} on the A Day of Giving Partner Portal past ${ts.length === 1 ? 'its' : 'their'} deadline:\n\n${ts.map(t => '- ' + t.title + ' (due ' + fmt(t.due) + ')').join('\n')}\n\nPlease sign in and check them off as you finish them:\n${PORTAL}#checklist\n\n${signoff()}`);
}
async function markReminded(ids) { const b = writeBatch(db), at = Date.now(); ids.forEach(id => b.update(doc(db, 'partners', id), { remindedAt: at })); try { await b.commit(); } catch (e) { console.error(e); } }
function renderActivity() {
  const who = {}; for (const p of S.partners) for (const e of (S.admins[p.id] || [])) (who[e] = who[e] || []).push(p);
  const actBy = {}; for (const a of Object.values(S.act)) if (a && a.email) actBy[a.email] = a;
  const since = ymd(new Date(Date.now() - 29 * 864e5));
  const rows = Object.entries(who).map(([e, ps]) => {
    const a = actBy[e] || {}; let checked = 0, lastAct = 0;
    for (const p of ps) for (const n of Object.values(S.notes[p.id] || {})) { if (!n) continue; if (n.by === e && n.done) checked++; if (n.by === e) lastAct = Math.max(lastAct, n.at || 0); if (n.noteBy === e) lastAct = Math.max(lastAct, n.noteAt || 0); }
    const last = Math.max(a.last || 0, lastAct), idle = last ? Math.floor((Date.now() - last) / 864e5) : null;
    const st = !last ? ['Not visited yet', 2] : idle >= 14 ? ['Inactive ' + idle + ' days', 1] : ['Active', 0];
    return { e, ps, a, checked, lastAct, days30: (a.days || []).filter(d => d >= since).length, st };
  }).sort((x, y) => y.st[1] - x.st[1] || x.e.localeCompare(y.e));
  const n = k => rows.filter(r => r.st[1] === k).length;
  $('#main').innerHTML = `<section class="card"><div class="grid">
    <div class="pc"><span class="pct">${rows.length}</span><div class="small">Admins assigned</div></div>
    <div class="pc"><span class="pct">${n(0)}</span><div class="small">Active in the last 14 days</div></div>
    <div class="pc"><span class="pct" style="${n(1) ? 'color:var(--red)' : ''}">${n(1)}</span><div class="small">Inactive 14+ days</div></div>
    <div class="pc"><span class="pct" style="${n(2) ? 'color:var(--red)' : ''}">${n(2)}</span><div class="small">Not visited yet</div></div></div>
    <p class="small" style="margin-bottom:0">A visit is counted when an assigned admin signs in or opens the portal, at most once every 30 minutes.</p></section>
  <section class="card scroll"><h2 class="gh">Assigned admins<span>Not visited and inactive admins are listed first</span></h2>${rows.length ? `<table class="stack"><thead><tr><th>Admin</th><th>Partner</th><th>Status</th><th>Last visit</th><th style="text-align:right">Visits</th><th style="text-align:right">Active days (30 d)</th><th style="text-align:right">Tasks checked</th><th>Last check-off or note</th></tr></thead><tbody>${rows.map(r => `<tr><td><b>${esc(r.e)}</b></td><td>${r.ps.map(p => esc(p.name)).join(', ')}</td><td style="font-weight:600;color:${r.st[1] ? 'var(--red)' : 'var(--ok)'}">${esc(r.st[0])}</td><td>${r.a.last ? esc(ago(r.a.last)) : '—'}</td><td class="n">${r.a.visits || 0}</td><td class="n">${r.days30}</td><td class="n">${r.checked}</td><td>${r.lastAct ? esc(ago(r.lastAct)) : '—'}</td></tr>`).join('')}</tbody></table>` : '<p class="small">No admins assigned yet. Assign them under Manage.</p>'}</section>`;
}
function renderManage() {
  const e = S.editTask ? S.tasks.find(t => t.id === S.editTask) || {} : {};
  const empty = !S.tasks.length && !S.partners.length;
  const importH = `
  ${empty ? `<section class="card notice"><h2>Start with the existing data</h2><p>Import the 12 starter tasks, 38 campus partners, contacts and pending admin invite from the original portal.</p><button class="pri" data-act="import">Import starter data</button></section>` : ''}
`;
  const supH = `<section class="card"><h2>Supervisors</h2><p class="small">Supervisors can change everything here. Use <b>Temporary password</b> to set up someone's sign-in, or to reset a forgotten password. ${FOUNDERS.map(esc).join(' and ')} are always supervisors.</p>
    <div class="people-list">${supList().map(em => `<div class="prow"><span class="pill">${esc(em)}${FOUNDERS.includes(em) ? '' : `<button data-act="rmSup" data-v="${esc(em)}" aria-label="Remove supervisor ${esc(em)}">×</button>`}</span><button class="cp pwbtn" data-act="tempPw" data-v="${esc(em)}" aria-label="Temporary password for ${esc(em)}">${S.confirm === 'w' + em ? 'Click again to confirm' : 'Temporary password'}</button></div>`).join('')}</div>${pwPanel('sup')}
    <form id="fSup" class="row"><input type="email" id="supEmail" required placeholder="Add a supervisor by email" aria-label="Add a supervisor by email" style="flex:1 1 220px;width:auto"><button class="pri">Add supervisor</button></form></section>
`;
  const setH = `<section class="card"><h2>Event</h2><form id="fEvent" class="form" style="margin-top:14px"><label>Event name<input id="evName" value="${esc(S.cfg.name || 'A Day of Giving')}"></label><label>Event date<input id="evDate" type="date" value="${esc(S.cfg.date || '')}"></label><div class="full"><button class="pri">Save event</button></div></form></section>
  <section class="card"><h2>Email alerts</h2><p class="small">When someone sends the contact form, a short alert (topic and area only, not the message) goes to this address through the free FormSubmit service. The very first alert asks you to click <b>Activate</b> in an email from FormSubmit; check junk and quarantine if you don't see it.</p>
  <form id="fAlerts" class="row"><input type="email" id="alertTo" maxlength="120" placeholder="Email for contact request alerts" aria-label="Email for contact request alerts" value="${esc((S.alerts || {}).to || '')}" style="flex:1 1 260px;width:auto"><button class="pri">Save</button></form></section>
  <section class="card"><h2>Contacts on the home page</h2><p class="small">Leave a row blank to hide it.</p><form id="fContacts">${[0, 1, 2].map(i => { const c = (S.contacts || [])[i] || {}; return `<div class="form" style="margin-bottom:14px"><label>Name<input id="cn${i}" maxlength="80" value="${esc(c.name || '')}"></label><label>Role<input id="cr${i}" maxlength="80" value="${esc(c.role || '')}"></label><label>Email<input id="ce${i}" type="email" maxlength="120" value="${esc(c.email || '')}"></label><label>Phone<input id="cp${i}" type="tel" maxlength="40" value="${esc(c.phone || '')}"></label></div>`; }).join('')}<button class="pri">Save contacts</button></form></section>
`;
  const taskH = `<section class="card"><h2>${S.editTask ? 'Edit task' : 'Add a task'}</h2><p class="small">Every partner gets the same checklist.</p><form id="fTask" class="form">
  <label class="full">Task<input id="tTitle" required maxlength="140" value="${esc(e.title || '')}"></label>
  <label class="full">Details<textarea id="tDetail" maxlength="600">${esc(e.detail || '')}</textarea></label>
  <label>Phase<select id="tPhase">${PHASES.map(n => `<option${(e.phase || PHASES[0]) === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
  <label>Deadline<input id="tDue" type="date" value="${esc(e.due || '')}"></label>
  <label>Upload link (optional)<input id="tLink" type="url" placeholder="https://usu.app.box.com/f/…" value="${esc(e.link || '')}"></label>
  <label>Button text<input id="tLabel" maxlength="40" placeholder="Upload photos to Box" value="${esc(e.linkLabel || '')}"></label>
  <div class="full row"><button class="pri">${S.editTask ? 'Save changes' : 'Add task'}</button>${S.editTask ? '<button type="button" data-act="cancelTask">Cancel</button>' : ''}</div></form>
  <p class="small" style="margin-top:16px">Set each task's deadline right in the list; partners who miss one get a red "past due" alert. Use the arrows to change the order tasks appear in on every partner's checklist. To move a task to a different phase, edit it and change its phase.</p>
  <div>${[...PHASES, 'Other'].map(n => { const g = sorted().filter(t => ph(t) === n); return g.length ? `<h3 style="margin:20px 0 4px">${esc(n)}</h3>` + g.map((t, i) => `<div class="li"><div class="row" style="flex-wrap:nowrap;gap:12px"><div class="mv"><button data-act="moveTask" data-t="${esc(t.id)}" data-v="-1" aria-label="Move ${esc(t.title)} up"${i ? '' : ' disabled'}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button><button data-act="moveTask" data-t="${esc(t.id)}" data-v="1" aria-label="Move ${esc(t.title)} down"${i < g.length - 1 ? '' : ' disabled'}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button></div><div><b>${esc(t.title)}</b><label class="small tdl">Deadline <input type="date" class="tdue" data-t="${esc(t.id)}" value="${esc(t.due || '')}" aria-label="Deadline for ${esc(t.title)}"></label></div></div><div class="row"><button data-act="editTask" data-t="${esc(t.id)}">Edit</button><button class="dang" data-act="delTask" data-t="${esc(t.id)}">${S.confirm === 't' + t.id ? 'Confirm delete' : 'Delete'}</button></div></div>`).join('') : ''; }).join('') || '<p class="small">No tasks yet.</p>'}</div></section>
`;
  const partH = `<section class="card" id="addPartner"><h2>Add or remove a partner</h2>
  <h3 style="margin-top:14px">Add a new partner</h3><p class="small">They get the full checklist right away. Then click <b>Edit</b> next to them in the list below to assign an admin and Box folder.</p>
  <form id="fPartner" class="form"><label>Partner name<input id="pName" required maxlength="100" placeholder="College of Science"></label><label>Contact or note<input id="pContact" maxlength="140"></label><label>Category<select id="pCat">${CATS.map(c => `<option>${c}</option>`).join('')}</select></label><div class="full"><button class="pri">Add partner</button></div></form>
  <h3 style="margin-top:26px">Delete a partner</h3><p class="small">Removes the partner, their checklist progress, notes, form answers and admin list. It can't be undone, so download an Excel backup from Responses first if you might need their answers.</p>
  <div class="row"><select id="delPick" aria-label="Partner to delete" style="flex:1 1 260px;width:auto"><option value="">Choose a partner</option>${catGroups(S.partners).map(g => `<optgroup label="${esc(g.c)}">${g.ps.map(p => `<option value="${esc(p.id)}"${S.delPick === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</optgroup>`).join('')}</select><button class="dang" data-act="delPicked">${S.delPick && S.confirm === 'p' + S.delPick ? 'Click again to delete ' + esc(pName(S.delPick)) : 'Delete partner'}</button></div></section>
  <section class="card"><h2>Campus partners</h2><p class="small">Assign admins by their email. Only assigned admins (and supervisors) can check off a partner's tasks. Admin emails are visible only to supervisors.</p>
  <div class="row" style="margin-top:12px"><input type="search" id="pSearch" placeholder="Find a partner" aria-label="Find a partner" value="${esc(S.pSearch || '')}" style="flex:1 1 260px;width:auto"></div>
  <div style="margin-top:8px">${catGroups(S.partners).map(g => `<div class="mpg" style="--gc:${['var(--aggie)', 'var(--ag)', 'var(--success)'][CATS.indexOf(g.c)] || 'var(--gray-dark)'}"><h3>${esc(g.c)}<span>${g.ps.length} partner${g.ps.length === 1 ? '' : 's'}</span></h3>` + g.ps.map(p => { const ad = S.admins[p.id] || [], open = S.openP === p.id || (S.tempPw && S.tempPw.where === p.id) || (S.invite && S.invite.pid === p.id), hide = S.pSearch && !p.name.toLowerCase().includes(S.pSearch.toLowerCase());
    return `<div class="li mp${open ? ' open' : ''}" data-name="${esc(p.name.toLowerCase())}" style="display:block"${hide ? ' hidden' : ''}><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><div style="min-width:0"><b>${esc(p.name)}</b><div class="small">${ad.length ? ad.map(esc).join(', ') : 'No admin yet'}</div></div><button data-act="openP" data-p="${esc(p.id)}" aria-expanded="${!!open}">${open ? 'Close' : 'Edit'}</button></div>
    ${open ? `<div class="mpbody">${p.contact ? `<p class="small">${esc(p.contact)}</p>` : ''}<label style="max-width:320px">Category<select class="pcat" data-p="${esc(p.id)}" aria-label="Category for ${esc(p.name)}">${CATS.map(c => `<option${catOf(p) === c ? ' selected' : ''}>${c}</option>`).join('')}${catOf(p) === 'Other' ? '<option selected>Other</option>' : ''}</select></label>
    <h4>Admins</h4><div class="people-list">${ad.map(em => `<div class="prow"><span class="pill">${esc(em)}<button data-act="rmAdmin" data-p="${esc(p.id)}" data-v="${esc(em)}" aria-label="Remove admin ${esc(em)}">×</button></span><button class="cp pwbtn" data-act="tempPw" data-v="${esc(em)}" data-p="${esc(p.id)}" aria-label="Temporary password for ${esc(em)}">${S.confirm === 'w' + em ? 'Click again to confirm' : 'Temporary password'}</button></div>`).join('') || '<span class="small">No admins assigned yet.</span>'}</div>${pwPanel(p.id)}
    <form class="inv row" data-p="${esc(p.id)}" style="margin-top:8px"><input type="email" required maxlength="120" placeholder="New admin's email: name@usu.edu" aria-label="Assign an admin to ${esc(p.name)} by email" style="flex:1 1 220px;width:auto"><button class="pri">Add admin &amp; create password</button></form>
    ${S.invite && S.invite.pid === p.id ? invitePanel() : ''}
    ${S.tasks.filter(t => okUrl(t.link)).map(t => `<label style="margin:12px 0 0">${esc(t.title)}: this partner's folder (optional)<input class="plink" type="url" data-p="${esc(p.id)}" data-t="${esc(t.id)}" placeholder="Uses the task's shared link" value="${esc((p.links || {})[t.id] || '')}"></label>`).join('')}
    <div class="row" style="margin-top:14px"><button class="dang" data-act="delPartner" data-p="${esc(p.id)}">${S.confirm === 'p' + p.id ? 'Click again to delete ' + esc(p.name) : 'Delete this partner'}</button></div></div>` : ''}</div>`; }).join('') + '</div>').join('') || '<p class="small">No partners yet.</p>'}</div></section>
`;
  const tabs = [['partners', 'Partners & admins'], ['tasks', 'Checklist tasks'], ['sups', 'Supervisors'], ['settings', 'Settings'], ['restart', 'Restart']];
  const cur = tabs.some(t => t[0] === S.mTab) ? S.mTab : 'partners';
  $('#main').innerHTML = importH + `<div class="soctabs" role="tablist" aria-label="Manage sections">${tabs.map(([k, l]) => `<button role="tab" data-act="mTab" data-v="${k}" aria-selected="${k === cur}">${l}</button>`).join('')}</div>`
    + ({ partners: partH, tasks: taskH, sups: supH, settings: setH, restart: restartCard() })[cur];
}
async function makeTempPw(email, where, invite) {
  try {
    const r = await fetch(ADMIN_API + '/temp-password', { method: 'POST', headers: { authorization: 'Bearer ' + await auth.currentUser.getIdToken(), 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'Could not set a temporary password. Please try again.'); return false; }
    S.tempPw = { email: j.email, password: j.password, where, created: j.created, invite: !!invite }; render(); return true;
  } catch (e) { console.error(e); toast('Could not reach the password service. Please try again.'); return false; }
}
function pwMail(t) {
  const cs = (S.contacts || []).filter(c => c && c.name), help = cs.length ? 'Questions? Contact ' + cs.map(c => c.name + (okEmail(c.email) ? ' (' + c.email + ')' : '')).join(' or ') + '.\n\n' : '';
  if (t.invite) { const p = S.partners.find(x => x.id === t.where) || {};
    return { subject: `You're an admin for ${p.name} – USU A Day of Giving Partner Portal`,
      body: `Hi,\n\nYou've been added as an admin for ${p.name} on the USU A Day of Giving Partner Portal, where you'll check off your preparation tasks and upload photos and materials.\n\nTo sign in:\n1. Go to ${PORTAL}\n2. Click "Sign in" and enter\n   Email: ${t.email}\n   Temporary password: ${t.password}\n3. Choose your own password when asked. Your list is under "My checklist."\n\n${help}Thank you,\nThe Day of Giving team` }; }
  return { subject: 'Your temporary password – USU A Day of Giving Partner Portal', body: pwMessage(t) };
}
function pwMessage(t) { return `Hi,\n\nHere is your temporary password for the USU A Day of Giving Partner Portal:\n\n${t.password}\n\n1. Go to ${PORTAL}\n2. Click "Sign in" and enter ${t.email} and the temporary password.\n3. Choose your own password when asked. The temporary one stops working after that.\n\nThank you,\nThe Day of Giving team`; }
function pwPanel(where) {
  const t = S.tempPw; if (!t || t.where !== where) return '';
  const m = pwMail(t), q = (to, subj, body) => `mailto:${to}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
  const toThem = q(t.email, m.subject, m.body), toMe = q(S.email, 'To send to ' + t.email + ': ' + m.subject, 'Forward this to: ' + t.email + '\n\n' + m.body);
  return `<div class="card" style="margin:12px 0 0;background:var(--accbg)" role="status"><h3>${t.invite ? 'Admin added: ' : 'New temporary password for '}${esc(t.email)}</h3>
  <p class="pwshow"><code>${esc(t.password)}</code><button class="cp" data-act="copyPw" data-v="${esc(t.password)}">Copy password</button></p>
  <p class="small">${t.invite ? 'Their account and temporary password are ready. Send them the message below.' : t.created ? 'Their account is ready.' : 'Their old password no longer works.'} The password works until they choose their own. It won't be shown here again, but you can always make a new one.</p>
  <div class="row" style="margin:10px 0"><a class="btn upl" href="${esc(toThem)}">Email it to ${esc(t.email)}</a><a class="upl" href="${esc(toMe)}">Email it to me</a><button data-act="copyPw" data-v="${esc('Subject: ' + m.subject + '\n\n' + m.body)}">Copy message</button><button data-act="closePw">Done</button></div>
  <details><summary class="small">See the message</summary><textarea readonly rows="12" style="font-size:15px;margin-top:6px" aria-label="Message">${esc('Subject: ' + m.subject + '\n\n' + m.body)}</textarea></details></div>`;
}
function inviteText(inv) {
  const p = S.partners.find(x => x.id === inv.pid) || {}, cs = (S.contacts || []).filter(c => c && c.name);
  const subject = `You're an admin for ${p.name} – USU A Day of Giving Partner Portal`;
  const body = `Hi,\n\nYou've been assigned as an admin for ${p.name} on the USU A Day of Giving Partner Portal. There you can check off your preparation tasks and upload photos and materials.\n\nTo get started:\n1. Open the portal: ${PORTAL}\n2. Click "Sign in" and enter this email address (${inv.email}) and the temporary password I'll send you in a separate message.\n3. Choose your own password when asked. Your list is under "My checklist."\n\n${cs.length ? 'Questions? Contact ' + cs.map(c => c.name + (okEmail(c.email) ? ' (' + c.email + ')' : '')).join(' or ') + '.\n\n' : ''}Thank you,\nThe Day of Giving team`;
  return { subject, body };
}
function invitePanel() {
  const inv = S.invite, { subject, body } = inviteText(inv), mail = `mailto:${inv.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return `<div class="card" style="margin:12px 0 0;background:var(--accbg)" role="status"><h3>Invite ready for ${esc(inv.email)}</h3><p class="small">They're assigned to this partner, and the invite opened in your email app. If it didn't, use the buttons below. Next, click <b>Temporary password</b> next to their email above and send them the password in a separate message.</p>
  <label>Message<textarea readonly rows="10" style="font-size:15px">${esc('Subject: ' + subject + '\n\n' + body)}</textarea></label>
  <div class="row" style="margin-top:8px"><a class="upl" href="${esc(mail)}">Open in email app</a><button data-act="copyInvite">Copy message</button><button data-act="closeInvite">Done</button></div></div>`;
}

// ---------- responses: every partner's form answers in one place, plus a full Excel export ----------
const XLSX_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';
const BACKUP_BOX = 'https://app.box.com/folder/447721055823';
const partnersSorted = () => catGroups(S.partners).flatMap(g => g.ps);
function renderResponses() {
  const ids = Object.keys(FORMS), cur = FORMS[S.respForm] ? S.respForm : ids[0], F = FORMS[cur];
  const task = S.tasks.find(t => t.id === cur), ps = partnersSorted();
  const done = ps.filter(p => ((S.forms[p.id] || {})[cur] || {}).savedAt), missing = ps.filter(p => !done.includes(p));
  const cell = (v, l) => `<td data-l="${esc(l)}">${esc(v || '').replace(/\n/g, '<br>')}</td>`;
  $('#main').innerHTML = `<section class="card"><h2 class="gh">Responses<span>Only supervisors can see this page</span></h2>
  <p class="small">Answers partners saved in their checklist forms. <b>Download Excel</b> saves everything in the portal (progress, notes, form answers, requests and social posts) as one spreadsheet. Save a copy in the Box backup folder about once a month.</p>
  <div class="row"><button class="pri" data-act="exportXlsx">Download Excel</button><a class="upl" href="${BACKUP_BOX}" target="_blank" rel="noopener">Open Box backup folder ↗</a></div></section>
  <section class="card"><div class="row" role="group" aria-label="Choose a form">${ids.map(id => `<button data-act="respForm" data-v="${id}"${id === cur ? ' class="pri" aria-pressed="true"' : ' aria-pressed="false"'}>${esc(FORMS[id].name)}</button>`).join('')}</div>
  <h2 class="gh" style="margin-top:18px">${esc(F.name)}<span>${done.length} of ${ps.length} partners answered</span></h2>${task ? `<p class="small">From the task "${esc(task.title)}".</p>` : ''}</section>
  <section class="card scroll">${done.length ? `<table class="stack"><thead><tr><th>Partner</th>${F.fields.map(f => `<th>${esc(f.label)}</th>`).join('')}<th>Saved</th></tr></thead><tbody>${done.map(p => { const a = S.forms[p.id][cur];
    return `<tr><td data-l="Partner"><b>${esc(p.name)}</b></td>${F.fields.map(f => cell(a[f.k], f.label)).join('')}${cell(when(a.savedAt) + (a.savedBy ? ' · ' + a.savedBy : ''), 'Saved')}</tr>`; }).join('')}</tbody></table>` : '<p class="empty">No answers yet.</p>'}</section>
  ${missing.length ? `<section class="card"><h3>Not answered yet (${missing.length})</h3><p class="small">${missing.map(p => esc(p.name)).join(' · ')}</p></section>` : ''}`;
}
async function exportXlsx() {
  try {
    const X = await import(XLSX_URL), wb = X.utils.book_new(), ps = partnersSorted(), ts = sorted();
    const dt = ms => ms ? new Date(ms) : '';
    const add = (name, rows, widths) => { const ws = X.utils.aoa_to_sheet(rows, { cellDates: true }); ws['!cols'] = widths.map(w => ({ wch: w })); X.utils.book_append_sheet(wb, ws, name.slice(0, 31)); };
    add('Summary', [['Partner', 'Category', 'Admins', 'Tasks done', 'Total tasks', 'Percent done', 'Overdue', 'Last check-off'],
      ...ps.map(p => { const st = stats(p.id); return [p.name, catOf(p), (S.admins[p.id] || []).join(', '), st.done, st.total, st.pct / 100, st.late, dt(st.last)]; })], [34, 18, 40, 11, 11, 12, 9, 16]);
    add('Checklist', [['Partner', ...ts.map(t => t.title)], ...ps.map(p => [p.name, ...ts.map(t => { const r = rec(p.id, t.id); return r.done ? 'Done ' + (r.at ? new Date(r.at).toLocaleDateString() : '') : (daysTo(t.due) < 0 ? 'Overdue' : ''); })])], [34, ...ts.map(() => 18)]);
    for (const [id, F] of Object.entries(FORMS)) add(F.name, [['Partner', ...F.fields.map(f => f.label), 'Saved', 'Saved by'],
      ...ps.map(p => { const a = (S.forms[p.id] || {})[id] || {}; return [p.name, ...F.fields.map(f => a[f.k] || ''), dt(a.savedAt), a.savedBy || '']; })], [34, ...F.fields.map(f => f.area ? 40 : 22), 16, 28]);
    const notes = []; for (const p of ps) for (const t of ts) { const n = ((S.notes[p.id] || {})[t.id] || {}); if (n.note) notes.push([p.name, t.title, n.note, n.noteBy || '', dt(n.noteAt)]); }
    add('Task notes', [['Partner', 'Task', 'Note', 'By', 'Date'], ...notes], [34, 36, 60, 28, 16]);
    add('Contact requests', [['Received', 'Name', 'Email', 'Area', 'Topic', 'Message', 'Status'], ...S.reqs.map(r => [dt(tms(r.at)), r.name, r.email, r.partner || '', r.topic || '', r.message, r.status === 'new' ? 'New' : 'Handled'])], [16, 22, 28, 28, 24, 60, 10]);
    add('Social posts', [['Date', 'Time', 'Partner', 'Platform', 'Status', 'Post', 'Added by'], ...[...S.posts].sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || ''))).map(p => [p.date, p.time || '', pName(p.pid), p.platform, p.status, p.text, p.by || ''])], [12, 8, 32, 14, 11, 60, 28]);
    X.writeFile(wb, `Day of Giving portal export ${ymd(new Date())}.xlsx`, { compression: true });
    toast('Excel file downloaded'); return true;
  } catch (e) { console.error(e); toast('Could not create the Excel file. Please try again.'); return false; }
}

// ---------- guides ----------
const GUIDE_SUP = `<h2>Supervisor guide</h2><p class="small">How to run the portal. Supervisors: Alana Haupert and Jonathan Young, plus anyone added under Manage.</p>
<h3>Give a partner admin access</h3><ol>
<li>Open <b>Manage → Partners &amp; admins</b> and click <b>Edit</b> next to the partner (or search for it).</li>
<li>Type the admin's email and click <b>Add admin &amp; create password</b>.</li>
<li>Click the <b>Email it to</b> button with their address to open a ready-to-send email with the sign-in steps and temporary password, or <b>Email it to me</b> to forward it later.</li>
<li>When they first sign in, the portal asks them to choose their own password.</li></ol>
<p>Forgotten password? Click <b>Temporary password</b> again. Their old password stops working right away. To remove an admin, click the × next to their email.</p>
<h3>Keep the checklist up to date</h3><ul>
<li><b>Manage → Checklist tasks</b> adds a task to every partner's checklist. <b>Edit</b> changes the wording, phase, due date or upload link.</li>
<li>Use the arrows to change the order. Deleting a task removes it for everyone.</li>
<li><b>Manage → Settings</b> sets the event date, which drives the countdown, the 60-day planning window and the sample posts.</li>
<li>Each partner can have its own Box folder link: click <b>Edit</b> next to it under <b>Partners &amp; admins</b>.</li><li>Add deadlines and key campaign dates under <b>Social → Important dates</b>. Everyone sees them above the posting calendar.</li><li><b>Manage → Partners &amp; admins</b> adds a new partner or deletes one (with its progress and answers).</li></ul>
<h3>Follow up with partners</h3><ul>
<li><b>All partners</b> shows each partner's percent done and overdue tasks.</li>
<li><b>Activity</b> shows which admins haven't visited in 14+ days or never signed in. Reach out to them first.</li>
<li>On <b>All partners</b>, click <b>Remind</b> next to a partner with past-due tasks to open an email to their admins listing what is overdue, or <b>Remind everyone who is behind</b> for one email to all of them.</li><li><b>Responses</b> shows the funds, goals and matches partners entered.</li></ul>
<h3>Contact requests</h3><p>You get an email when someone sends the contact form (set the address under <b>Manage → Settings</b>). Open <b>Requests</b>, click <b>Reply by email</b>, then <b>Mark handled</b>.</p>
<h3>Back up once a month</h3><p>Open <b>Responses</b>, click <b>Download Excel</b>, then drag the file into the Box folder "Day of Giving Portal - Excel Backups".</p>
<h3>Each new year</h3><ol><li>Update the event date under <b>Manage → Settings</b>.</li><li>Review the tasks and due dates.</li><li>Use <b>Manage → Restart</b> to clear last year's check-offs, notes, answers and posts. It asks for your password and downloads an Excel backup first.</li><li>Check the Social toolkit graphics still load (they come from usu.edu/adayofgiving).</li></ol>
<h3>Good to know</h3><ul><li>Anyone can view progress without signing in. Only admins can check off their own partner's tasks.</li><li>Never send a temporary password to a shared mailbox someone else reads.</li></ul>`;
const GUIDE_ADMIN = `<h2>Partner admin guide</h2><p class="small">For campus partner admins.</p>
<h3>Sign in</h3><p>Click <b>Sign in</b> and enter your USU email and password. The first time, use the temporary password the Day of Giving team sent you, then choose your own. Forgot it? Ask the team for a new temporary one.</p>
<h3>Your checklist</h3><ul>
<li>Open <b>My checklist</b>. Tasks are grouped by phase, with due dates. Overdue tasks are marked in red.</li>
<li>Check the box when a task is done. Use <b>Add note</b> to record who's on it or what's left.</li>
<li>Some tasks have a form, like funds, goal and matches. Click <b>Fill in</b>, then <b>Save answers</b>. The team sees your answers automatically.</li>
<li>Upload buttons open your Box folder for photos, videos and documents.</li></ul>
<h3>Social media</h3><p>On <b>Social</b>, add your planned posts to the shared calendar, ideally 60 days before the event, and download official graphics and sample posts.</p>
<h3>Need help?</h3><p>Use the contact form on the <a href="#contact">Home page</a>.</p>`;
function renderGuide(html) {
  const other = S.sup ? (html === GUIDE_SUP ? '<a href="#guide-admin">See the partner admin guide</a>' : '<i>This is the guide your partner admins see.</i> <a href="#guide-sup">See the supervisor guide</a>') : '';
  $('#main').innerHTML = `<section class="card guide">${html}${other ? `<p class="small" style="margin-top:18px">${other}</p>` : ''}</section>
  <p class="small" style="text-align:center"><button data-act="printGuide">Print this guide</button></p>`;
}

// Email alert for a new contact request, sent from the visitor's browser via FormSubmit (no message text).
function alertNewRequest(d) {
  const to = (S.alerts || {}).to; if (!okEmail(to)) return;
  fetch('https://formsubmit.co/ajax/' + encodeURIComponent(to), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ _subject: 'New Partner Portal contact request: ' + (d.topic || 'Message'), _template: 'box', _captcha: 'false', Topic: d.topic || 'Message', Area: d.partner || 'Not given', Next: 'Open the Requests tab to read and reply: ' + PORTAL + '#requests' }) }).catch(() => {});
}
// ---------- restart: clear everyone's work for a new year (supervisors only, re-enter your password) ----------
const RESTART = [
  { k: 'work', cols: ['progress', 'notes'], label: 'Checklist check-offs, task notes and form answers (funds, goals, matches)', on: true },
  { k: 'posts', cols: ['posts'], label: 'Social calendar posts', on: true },
  { k: 'activity', cols: ['activity'], label: 'Admin activity history', on: true },
  { k: 'requests', cols: ['requests'], label: 'Contact requests', on: false }];
function restartCard() {
  return `<section class="card danger-zone" id="restart"><h2>Restart the portal</h2>
  <p class="small">Use this before a new Day of Giving to bring every partner back to the beginning. An Excel backup of everything downloads first; save it in the Box backup folder.</p>
  <p class="small"><b>Kept:</b> tasks, partners, admins, supervisors, the event, contacts and email alerts. Update the event date afterward.</p>
  <form id="fRestart" class="form"><fieldset class="full" style="border:0;padding:0;margin:0"><legend class="small" style="font-weight:600">Clear these</legend>
  ${RESTART.map(r => `<label class="rchk"><input type="checkbox" name="r_${r.k}"${r.on ? ' checked' : ''}> ${esc(r.label)}</label>`).join('')}</fieldset>
  <label>Type RESTART to confirm<input name="confirm" autocomplete="off" maxlength="10" required></label>
  <label>Your password<input name="pw" type="password" autocomplete="current-password" required></label>
  <div class="full"><button class="dang">Restart the portal</button></div>
  <p class="full small" style="margin:0">Only supervisors can do this, and it can't be undone except from the Excel backup. No password yet? Click <b>Temporary password</b> next to your own email on the <b>Supervisors</b> tab.</p></form></section>`;
}
async function restartPortal(f) {
  if (!S.sup) return;
  const pick = RESTART.filter(r => f.elements['r_' + r.k].checked);
  if (!pick.length) { toast('Choose at least one thing to clear'); return; }
  if (f.elements.confirm.value.trim() !== 'RESTART') { toast('Type RESTART in capital letters to confirm'); return; }
  try { await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(S.email, f.elements.pw.value)); }
  catch (e) { console.error(e); toast(e && e.code === 'auth/too-many-requests' ? 'Too many tries. Please wait a few minutes.' : 'That password is not right.'); return; }
  f.elements.pw.value = '';
  if (!(await exportXlsx())) { toast('Restart stopped: the backup could not be downloaded.'); return; }
  let n = 0;
  try {
    for (const c of pick.flatMap(r => r.cols)) {
      const snap = await getDocs(collection(db, c));
      for (let i = 0; i < snap.docs.length; i += 400) { const b = writeBatch(db); snap.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
      n += snap.size;
    }
    f.reset(); toast(`Portal restarted. ${n} item${n === 1 ? '' : 's'} cleared.`);
  } catch (e) { console.error(e); toast('Restart stopped partway. Your backup downloaded; please try again.'); }
}
async function deletePartner(pid) {
  const name = pName(pid), b = writeBatch(db);
  for (const c of ['partners', 'progress', 'notes', 'partnerAdmins']) b.delete(doc(db, c, pid));
  for (const p of S.posts.filter(x => x.pid === pid)) b.delete(doc(db, 'posts', p.id));
  if (await run(() => b.commit(), name + ' deleted') && S.pid === pid) S.pid = null;
}
// ---------- writes ----------
async function run(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg); return true; }
  catch (e) { console.error(e); toast(e && e.code === 'permission-denied' ? "You don't have permission to do that." : 'Could not save. Please try again.'); return false; }
}
async function toggle(tid) {
  const pid = S.pid; if (!canCheck(pid)) return;
  const done = !rec(pid, tid).done, at = Date.now(), b = writeBatch(db);
  b.set(doc(db, 'progress', pid), { items: { [tid]: { done, at } } }, { merge: true });
  b.set(doc(db, 'notes', pid), { items: { [tid]: { done, at, by: S.email } } }, { merge: true });
  await run(() => b.commit());
}
async function moveTask(tid, dir) {
  const t = S.tasks.find(x => x.id === tid); if (!t || !S.sup) return;
  const g = sorted().filter(x => ph(x) === ph(t)), i = g.findIndex(x => x.id === tid), j = i + dir;
  if (j < 0 || j >= g.length) return;
  [g[i], g[j]] = [g[j], g[i]];
  const b = writeBatch(db); g.forEach((x, k) => b.update(doc(db, 'tasks', x.id), { order: (k + 1) * 10 }));
  if (await run(() => b.commit())) requestAnimationFrame(() => { const sel = (d) => document.querySelector(`[data-act="moveTask"][data-t="${tid}"][data-v="${d}"]`); const el = sel(dir); (el && !el.disabled ? el : sel(-dir))?.focus(); });
}

// ---------- task forms: text boxes saved in the portal, exported as a Word document for Box ----------
const DOCX = 'https://cdn.jsdelivr.net/npm/docx@9.5.1/+esm';
const FORMS = {
  t13: {
    name: 'Admin request', request: true,
    intro: "Need someone else to help with your checklist? Tell us who, and the Day of Giving team will add them as an admin and send them a temporary password.",
    fields: [
      { k: 'name', label: 'Their name', req: true },
      { k: 'email', label: 'Their USU email', req: true, ph: 'name@usu.edu' },
      { k: 'role', label: 'Their role or title' },
      { k: 'notes', label: 'Anything else we should know', area: true }]
  },
  t02: {
    name: 'Funds to promote',
    intro: "List the one to three funds you'll promote. Include each fund's exact name and number so we can build your giving page.",
    fields: [1, 2, 3].flatMap(i => [
      { k: 'fund' + i, label: `Fund ${i} name`, req: i === 1 },
      { k: 'num' + i, label: `Fund ${i} number` },
      { k: 'why' + i, label: `Fund ${i}: what a gift does`, area: true, ph: 'Example: Every $50 helps a first-generation student buy textbooks.' }]).concat([{ k: 'notes', label: 'Anything else we should know', area: true }])
  },
  t03: {
    name: 'Giving goal',
    intro: 'Choose a donor goal (how many people give) or a dollar goal (how much is raised), agreed with your leadership.',
    fields: [
      { k: 'type', label: 'Goal type', req: true, opts: ['Donor goal (number of donors)', 'Dollar goal (amount raised)'] },
      { k: 'amount', label: 'Goal', req: true, ph: 'Example: 150 donors or $25,000' },
      { k: 'notes', label: 'How you chose this goal, or who approved it', area: true }]
  },
  t04: {
    name: 'Matches and challenge gifts',
    intro: 'Tell us about any donor match or challenge gift for your area. A match doubles gifts up to an amount; a challenge unlocks a gift when a goal is reached.',
    fields: [
      { k: 'kind', label: 'Do you have one?', req: true, opts: ['Yes, a match', 'Yes, a challenge', 'Yes, both', 'Still working on it', 'No'] },
      { k: 'donor', label: 'Donor or source', ph: 'Example: The Smith Family' },
      { k: 'amount', label: 'Amount', ph: 'Example: $10,000' },
      { k: 'fund', label: 'Fund it supports', ph: 'Fund name or number' },
      { k: 'terms', label: 'How it works', area: true, ph: 'Example: Doubles every gift up to $10,000, or unlocks $5,000 when 50 donors give' },
      { k: 'timing', label: 'When it runs', ph: 'Example: All day, or 6 to 9 p.m. only' },
      { k: 'wording', label: 'Approved wording and how the donor wants to be recognized', area: true },
      { k: 'more', label: 'Additional matches or challenges', area: true }]
  }
};
const fkey = (pid, tid, k) => pid + '|' + tid + '|' + k;
const fval = (pid, tid, k) => S.draft[fkey(pid, tid, k)] ?? ((S.forms[pid] || {})[tid] || {})[k] ?? '';
const boxFor = p => { const t6 = S.tasks.find(t => t.id === 't06'); return okUrl((p.links || {}).t06) ? p.links.t06.trim() : t6 && okUrl(t6.link) ? t6.link.trim() : ''; };
function taskForm(p, t) {
  const F = FORMS[t.id], saved = (S.forms[p.id] || {})[t.id] || {}, box = boxFor(p), open = S.openForm === p.id + '|' + t.id;
  const field = f => { const n = fkey(p.id, t.id, f.k), v = esc(fval(p.id, t.id, f.k)), lab = esc(f.label) + (f.req ? ' *' : '');
    if (f.opts) return `<label>${lab}<select name="${esc(n)}" data-draft><option value="">Choose one</option>${f.opts.map(o => `<option${fval(p.id, t.id, f.k) === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    return f.area ? `<label class="full">${lab}<textarea name="${esc(n)}" data-draft maxlength="1000" rows="2"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}>${v}</textarea></label>`
      : `<label>${lab}<input name="${esc(n)}" data-draft maxlength="200" value="${v}"${f.ph ? ` placeholder="${esc(f.ph)}"` : ''}></label>`; };
  return `<div class="tform"><button type="button" class="tftoggle" data-act="formToggle" data-t="${esc(t.id)}" aria-expanded="${open}">${F.request ? (open ? 'Hide the request form' : 'Request another admin') : (open ? 'Hide ' : 'Fill in ') + esc(F.name.toLowerCase())}${saved.savedAt ? ` <span class="small">· ${F.request ? 'last request sent' : 'saved'} ${esc(when(saved.savedAt))}</span>` : ''}</button>
  ${open ? `<form class="form tfform" data-t="${esc(t.id)}"><p class="full small" style="margin:0">${esc(F.intro)}</p>${F.fields.map(field).join('')}
  ${F.request ? `<div class="full row"><button class="pri">Send request</button></div><p class="full small" style="margin:0">This goes to the Day of Giving team, who will set them up and send them sign-in instructions.</p></form>` : ''}${F.request ? '' : `<div class="full row"><button class="pri">Save answers</button><button type="button" data-act="formDocx" data-t="${esc(t.id)}">Download as Word document</button>${box ? `<a class="upl" href="${esc(box)}" target="_blank" rel="noopener">Open our Box folder ↗</a>` : ''}</div>
  <p class="full small" style="margin:0">Save keeps your answers in the portal. To send them to the Day of Giving team, download the Word document and drag it into your Box folder.</p></form>`}` : ''}</div>`;
}
async function saveForm(pid, tid) {
  const F = FORMS[tid], o = {}; for (const f of F.fields) o[f.k] = String(fval(pid, tid, f.k)).trim();
  const miss = F.fields.find(f => f.req && !o[f.k]); if (miss) { toast('Please fill in ' + miss.label); return false; }
  if (F.request) return sendAdminRequest(pid, tid, o);
  const ok = await run(() => setDoc(doc(db, 'notes', pid), { forms: { [tid]: { ...o, savedAt: Date.now(), savedBy: S.email } } }, { merge: true }), 'Answers saved');
  if (ok) for (const f of F.fields) delete S.draft[fkey(pid, tid, f.k)];
  return ok;
}
// An admin asks for another admin: saved on their checklist and sent to the Requests tab (with the email alert).
async function sendAdminRequest(pid, tid, o) {
  if (!okEmail(o.email)) { toast('Please enter a valid email address'); return false; }
  const p = S.partners.find(x => x.id === pid) || {}, F = FORMS[tid];
  const d = { name: S.email.slice(0, 100), email: S.email, partner: String(p.name || '').slice(0, 120), topic: 'Admin access or sign-in',
    message: (`Please add ${o.name} (${o.email.toLowerCase()})${o.role ? ', ' + o.role + ',' : ''} as an admin for ${p.name}.` + (o.notes ? '\n\n' + o.notes : '')).slice(0, 2000) };
  const ok = await run(() => addDoc(collection(db, 'requests'), { ...d, at: serverTimestamp(), status: 'new' }), 'Request sent to the Day of Giving team');
  if (!ok) return false;
  alertNewRequest(d);
  try { await setDoc(doc(db, 'notes', pid), { forms: { [tid]: { ...o, savedAt: Date.now(), savedBy: S.email } } }, { merge: true }); } catch (e) { console.error(e); } // keeps a copy on their checklist
  for (const f of F.fields) delete S.draft[fkey(pid, tid, f.k)];
  return true;
}
async function downloadDocx(pid, tid) {
  const F = FORMS[tid], p = S.partners.find(x => x.id === pid) || {};
  try {
    const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } = await import(DOCX);
    const cell = (text, bold) => new TableCell({ width: { size: bold ? 35 : 65, type: WidthType.PERCENTAGE }, children: String(text || '').split('\n').map(l => new Paragraph({ children: [new TextRun({ text: l || ' ', bold })] })) });
    const rows = F.fields.map(f => new TableRow({ children: [cell(f.label, true), cell(fval(pid, tid, f.k) || '—')] }));
    const d = new Document({ creator: 'USU A Day of Giving Partner Portal', title: `${p.name} – ${F.name}`, sections: [{ children: [
      new Paragraph({ text: `${p.name}: ${F.name}`, heading: HeadingLevel.HEADING_1 }),
      new Paragraph({ children: [new TextRun({ text: `USU A Day of Giving · Prepared ${new Date().toLocaleDateString()}${S.email ? ' by ' + S.email : ''}`, italics: true })] }),
      new Paragraph({ text: '' }), new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows })] }] });
    const blob = await Packer.toBlob(d), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${String(p.name || 'Partner').replace(/[\\/:*?"<>|]/g, '')} - ${F.name}.docx`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Word document downloaded. Drag it into your Box folder.');
  } catch (e) { console.error(e); toast('Could not create the Word document. Please try again.'); }
}
async function logVisit() {
  if (S.logged || !S.uid || S.sup || !S.myPids.length) return; S.logged = true;
  try {
    const ref = doc(db, 'activity', S.uid), s = await getDoc(ref), cur = s.exists() ? s.data() : {}, now = Date.now();
    if (cur.last && now - cur.last < 30 * 60e3) return;
    await setDoc(ref, { email: S.email, first: cur.first || now, last: now, visits: (cur.visits || 0) + 1, days: [...new Set([...(cur.days || []), ymd(new Date())])].slice(-120) });
  } catch (e) { console.error(e); }
}
async function importSeed() {
  const seed = await (await fetch('seed.json', { cache: 'no-store' })).json(), b = writeBatch(db);
  for (const t of seed.tasks) { const { id, ...d } = t; b.set(doc(db, 'tasks', id), d); }
  for (const p of seed.partners) { const { id, ...d } = p; b.set(doc(db, 'partners', id), d); }
  for (const [pid, emails] of Object.entries(seed.partnerAdmins || {})) b.set(doc(db, 'partnerAdmins', pid), { emails });
  for (const [k, v] of Object.entries(seed.config || {})) b.set(doc(db, 'config', k), v);
  await run(() => b.commit(), 'Starter data imported');
}
const nid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- events ----------
document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act, t = b.dataset.t, pid = b.dataset.p, v = b.dataset.v;
  if (a !== 'delPicked') S.delPick = null;
  if (a !== 'tempPw' && a !== 'delTask' && a !== 'delPartner' && a !== 'delPicked' && a !== 'reqDel' && a !== 'postDel' && a !== 'dateDel') S.confirm = null;
  if (a === 'skip') { $('#main').focus(); $('#main').scrollIntoView(); }
  else if (a === 'signin') { S.linkSent = null; location.hash = 'signin'; }
  else if (a === 'resend') { S.linkSent = null; render(); }
  else if (a === 'signout') { await signOut(auth); toast('Signed out'); location.hash = 'home'; }
  else if (a === 'copy') { try { await navigator.clipboard.writeText(v); toast('Email address copied'); } catch (e) { toast('Copy not available; select the address instead'); } }
  else if (a === 'filter') { S.filter = v; render(); }
  else if (a === 'toggle') await toggle(t);
  else if (a === 'note') { const k = S.pid + '|' + t; S.openNote = S.openNote === k ? null : k; render(); if (S.openNote) $('#note-box')?.focus(); }
  else if (a === 'open') { S.pid = pid; S.openNote = null; location.hash = 'checklist'; render(); }
  else if (a === 'openMine') { S.pid = S.myPids[0]; }
  else if (a === 'import') { b.disabled = true; await importSeed(); }
  else if (a === 'moveTask') await moveTask(t, Number(v));
  else if (a === 'formToggle') { const k = S.pid + '|' + t; S.openForm = S.openForm === k ? null : k; render(); }
  else if (a === 'formDocx') await downloadDocx(S.pid, t);
  else if (a === 'exportXlsx') { b.disabled = true; await exportXlsx(); b.disabled = false; }
  else if (a === 'printGuide') window.print();
  else if (a === 'respForm') { S.respForm = v; render(); }
  else if (a === 'tempPw') { if (S.confirm !== 'w' + v) { S.confirm = 'w' + v; render(); return; } S.confirm = null; await makeTempPw(v, b.dataset.p || 'sup'); }
  else if (a === 'copyPw') { try { await navigator.clipboard.writeText(v); toast('Copied'); } catch (e) { toast('Copy not available; select the text instead'); } }
  else if (a === 'closePw') { S.tempPw = null; render(); }
  else if (a === 'editTask') { S.editTask = t; render(); $('#tTitle').focus(); }
  else if (a === 'cancelTask') { S.editTask = null; render(); }
  else if (a === 'delTask') { if (S.confirm !== 't' + t) { S.confirm = 't' + t; render(); return; } S.confirm = null; await run(() => deleteDoc(doc(db, 'tasks', t)), 'Task deleted'); }
  else if (a === 'delPartner') { if (S.confirm !== 'p' + pid) { S.confirm = 'p' + pid; render(); return; } S.confirm = null; await deletePartner(pid); }
  else if (a === 'delPicked') { const id = $('#delPick').value; S.delPick = id; if (!id) { toast('Choose a partner to delete'); return; } if (S.confirm !== 'p' + id) { S.confirm = 'p' + id; render(); return; } S.confirm = null; S.delPick = null; await deletePartner(id); }
  else if (a === 'rmAdmin') await run(() => setDoc(doc(db, 'partnerAdmins', pid), { emails: arrayRemove(v) }, { merge: true }), 'Admin removed');
  else if (a === 'rmSup') await run(() => setDoc(doc(db, 'config', 'roles'), { supervisors: arrayRemove(v) }, { merge: true }), 'Supervisor removed');
  else if (a === 'copyInvite') { const { subject, body } = inviteText(S.invite); try { await navigator.clipboard.writeText('Subject: ' + subject + '\n\n' + body); toast('Invite copied'); } catch (e) { toast('Copy not available; select the message text instead'); } }
  else if (a === 'closeInvite') { S.invite = null; render(); }
  else if (a === 'mTab') { S.mTab = v; S.openP = null; render(); }
  else if (a === 'openP') { S.openP = S.openP === pid ? null : pid; if (S.openP !== pid && S.invite && S.invite.pid === pid) S.invite = null; if (S.openP !== pid && S.tempPw && S.tempPw.where === pid) S.tempPw = null; render(); }
  else if (a === 'dateEdit') { S.editDate = v; render(); document.querySelector('#fDate [name=title]')?.focus(); }
  else if (a === 'dateCancel') { S.editDate = null; render(); }
  else if (a === 'dateDel') { if (S.confirm !== 'd' + v) { S.confirm = 'd' + v; render(); return; } S.confirm = null; await run(() => setDoc(doc(db, 'config', 'dates'), { list: S.dates.filter(x => x.id !== v) }), 'Date deleted'); }
  else if (a === 'remind') { const p = S.partners.find(x => x.id === pid); if (p) { location.href = remindMail(p); await markReminded([p.id]); } }
  else if (a === 'remindAll') { const ps = S.partners.filter(p => stats(p.id).late && (S.admins[p.id] || []).length); if (!ps.length) return;
    const bcc = [...new Set(ps.flatMap(p => S.admins[p.id]))].join(',');
    location.href = mailto(S.email, 'Reminder: A Day of Giving tasks past due', `Hi,\n\nThis is a friendly reminder that your area has tasks on the A Day of Giving Partner Portal that are past their deadline. Please sign in, open "My checklist" and check off what's done:\n${PORTAL}#checklist\n\nTasks marked "Past due" in red are the ones to catch up on first.\n\n${signoff()}`, bcc);
    await markReminded(ps.map(p => p.id)); }
  else if (a === 'socTab') { S.socTab = v; render(); }
  else if (a === 'calMove') { const [y, m] = (S.calMonthShown || ymd(new Date()).slice(0, 7)).split('-').map(Number), d = new Date(y, m - 1 + Number(v), 1); S.calMonth = ymd(d).slice(0, 7); render(); }
  else if (a === 'calJump') { const ev = pd(S.cfg.date); S.calMonth = v === 'today' || !ev ? ymd(new Date()).slice(0, 7) : v === 'event' ? ymd(ev).slice(0, 7) : ymd(new Date(ev.getFullYear(), ev.getMonth(), ev.getDate() - 60)).slice(0, 7); render(); }
  else if (a === 'calMine') { S.calMine = !S.calMine; render(); }
  else if (a === 'calDay') { S.calDay = v; S.editPost = null; render(); document.getElementById('dayPanel')?.focus(); document.getElementById('dayPanel')?.scrollIntoView({ block: 'start' }); }
  else if (a === 'postEdit') { const p = S.posts.find(x => x.id === v); if (p) { S.editPost = v; S.calDay = p.date; render(); document.getElementById('poText')?.focus(); } }
  else if (a === 'postCancel') { S.editPost = null; render(); }
  else if (a === 'postDel') { if (S.confirm !== 'q' + v) { S.confirm = 'q' + v; render(); return; } S.confirm = null; await run(() => deleteDoc(doc(db, 'posts', v)), 'Post deleted'); }
  else if (a === 'reqAgain') { S.reqSent = false; render(); }
  else if (a === 'reqDone') { const r = S.reqs.find(x => x.id === v); if (r) await run(() => updateDoc(doc(db, 'requests', v), { status: r.status === 'new' ? 'done' : 'new' }), r.status === 'new' ? 'Marked handled' : 'Marked new'); }
  else if (a === 'reqDel') { if (S.confirm !== 'r' + v) { S.confirm = 'r' + v; render(); return; } S.confirm = null; await run(() => deleteDoc(doc(db, 'requests', v)), 'Request deleted'); }
});
document.addEventListener('input', ev => { const el = ev.target;
  if (el.id === 'pSearch') { const q = S.pSearch = el.value.trim().toLowerCase(); document.querySelectorAll('.mp').forEach(r => { r.hidden = !!q && !r.dataset.name.includes(q); }); document.querySelectorAll('.mpg').forEach(g => { g.hidden = !g.querySelector('.mp:not([hidden])'); }); return; } if (el.hasAttribute && el.hasAttribute('data-draft')) S.draft[el.name] = el.value; });
document.addEventListener('focusout', async ev => {
  if (S.dirty) setTimeout(() => { if (S.dirty) render(); }, 300);
  const el = ev.target; if (el.id !== 'note-box') return;
  const tid = el.dataset.t, pid = S.pid, cur = ((S.notes[pid] || {})[tid] || {}).note || '', v = el.value.trim();
  if (v === cur || !canCheck(pid)) return;
  await run(() => setDoc(doc(db, 'notes', pid), { items: { [tid]: { note: v, noteAt: Date.now(), noteBy: S.email } } }, { merge: true }), 'Note saved');
});
document.addEventListener('change', async ev => {
  const el = ev.target;
  if (el.id === 'pick') { S.pid = el.value; try { localStorage.setItem('dog-pid', S.pid); } catch (e) { } S.openNote = null; render(); return; }
  if (el.classList.contains('tdue')) { const v = el.value; if (v && !pd(v)) return; await run(() => updateDoc(doc(db, 'tasks', el.dataset.t), { due: v }), v ? 'Deadline set: ' + fmt(v) : 'Deadline removed'); return; }
  if (el.classList.contains('pcat')) { await run(() => updateDoc(doc(db, 'partners', el.dataset.p), { category: el.value }), 'Moved to ' + el.value); return; }
  if (el.classList.contains('plink')) { const v = el.value.trim(); if (v && !okUrl(v)) { toast('Folder link must start with https://'); return; } await run(() => updateDoc(doc(db, 'partners', el.dataset.p), { ['links.' + el.dataset.t]: v }), 'Folder link saved'); }
});
document.addEventListener('submit', async ev => {
  ev.preventDefault(); const f = ev.target;
  if (f.id === 'fSignin') {
    const em = $('#siEmail').value.trim().toLowerCase(); if (!okEmail(em)) { toast('Please enter a valid email address'); return; }
    try { await sendSignInLinkToEmail(auth, em, { url: PORTAL, handleCodeInApp: true }); try { localStorage.setItem('dog-signin-email', em); } catch (e) { } S.linkSent = em; render(); }
    catch (e) { console.error(e); toast('Could not send the sign-in link. Please try again in a minute.'); }
    return;
  }
  if (f.id === 'fPw') {
    const em = $('#pwEmail').value.trim().toLowerCase(), pw = $('#pwPass').value; if (!okEmail(em) || !pw) { toast('Please enter your email and password'); return; }
    const btn = f.querySelector('button'); btn.disabled = true;
    try { await signInWithEmailAndPassword(auth, em, pw); toast('Signed in'); location.hash = 'home'; }
    catch (e) { console.error(e); btn.disabled = false; toast(e.code === 'auth/too-many-requests' ? 'Too many tries. Please wait a few minutes and try again.' : "That email and password don't match. If you've forgotten your password, ask the Annual Giving team for a new temporary one."); }
    return;
  }
  if (f.id === 'fNewPw') {
    const a = $('#np1').value, b = $('#np2').value;
    if (a.length < 10) { toast('Please use at least 10 characters'); return; } if (a !== b) { toast("The two passwords don't match"); return; } if (/^Aggie-[A-Z0-9]{4}-/.test(a)) { toast('Please choose a new password, not the temporary one'); return; }
    const btn = f.querySelector('button.pri'); btn.disabled = true;
    try { await updatePassword(auth.currentUser, a); await deleteDoc(doc(db, 'tempPw', S.email)); S.mustChange = false; toast('Password saved. You are all set.'); location.hash = 'home'; render(); }
    catch (e) { console.error(e); btn.disabled = false; toast(e.code === 'auth/requires-recent-login' ? 'Please sign out, sign in again with your temporary password, and then choose your password.' : e.code === 'auth/weak-password' ? 'Please choose a longer password.' : 'Could not save your password. Please try again.'); }
    return;
  }
  if (f.id === 'fConfirm') { await finishSignIn($('#cfEmail').value.trim().toLowerCase()); return; }
  if (f.classList.contains('inv')) {
    const pid = f.dataset.p, em = f.querySelector('input').value.trim().toLowerCase(); if (!okEmail(em)) { toast('Please enter a valid email address'); return; }
    const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Adding…';
    if (await run(() => setDoc(doc(db, 'partnerAdmins', pid), { emails: arrayUnion(em) }, { merge: true }))) { f.reset(); S.openP = pid; S.invite = null; if (!(await makeTempPw(em, pid, true))) { toast('Admin added, but the password could not be made. Click Temporary password next to them.'); render(); } }
    btn.disabled = false; btn.textContent = 'Add admin & create password';
    return;
  }
  if (f.id === 'fPost') {
    const d = { pid: $('#poPid').value, date: $('#poDate').value, time: $('#poTime').value, platform: $('#poPlat').value, status: $('#poStat').value, text: $('#poText').value.trim(), by: S.email, at: serverTimestamp() };
    if (!pd(d.date)) { toast('Please choose a date'); return; } if (!d.text) { toast("Please describe what the post is about"); return; } if (!canPost(d.pid)) { toast("You can only add posts for your own partner"); return; }
    const id = S.editPost || nid('s');
    if (await run(() => setDoc(doc(db, 'posts', id), d), S.editPost ? 'Post updated' : 'Added to the calendar')) { S.editPost = null; S.calDay = d.date; S.calMonth = d.date.slice(0, 7); render(); }
    return;
  }
  if (f.id === 'fRequest') {
    const g = k => (f.elements[k]?.value || '').trim();
    if (g('website')) { S.reqSent = true; S.draft = {}; render(); return; } // bot trap
    const d = { name: g('name'), email: g('email').toLowerCase(), partner: g('partner'), topic: g('topic'), message: g('message') };
    if (!d.name || !d.message) { toast('Please fill in your name and message'); return; }
    if (!okEmail(d.email)) { toast('Please enter a valid email address'); return; }
    const btn = f.querySelector('button'); btn.disabled = true;
    let ref; if (await run(async () => { ref = await addDoc(collection(db, 'requests'), { ...d, at: serverTimestamp(), status: 'new' }); })) { alertNewRequest(d); S.reqSent = true; S.draft = {}; render(); document.getElementById('reqForm')?.focus(); }
    else btn.disabled = false;
    return;
  }
  if (f.classList.contains('tfform')) { const btn = f.querySelector('button.pri'); btn.disabled = true; await saveForm(S.pid, f.dataset.t); btn.disabled = false; return; }
  if (f.id === 'fSup') { const em = $('#supEmail').value.trim().toLowerCase(); if (!okEmail(em)) { toast('Please enter a valid email address'); return; } if (await run(() => setDoc(doc(db, 'config', 'roles'), { supervisors: arrayUnion(em) }, { merge: true }), 'Supervisor added')) f.reset(); }
  if (f.id === 'fRestart') { const btn = f.querySelector('button'); btn.disabled = true; await restartPortal(f); btn.disabled = false; return; }
  if (f.id === 'fDate') { await saveDate(f); return; }
  if (f.id === 'fAlerts') { const to = $('#alertTo').value.trim().toLowerCase(); if (to && !okEmail(to)) { toast('Please enter a valid email address'); return; } await run(() => setDoc(doc(db, 'config', 'alerts'), { to }), to ? 'Alerts will go to ' + to : 'Alerts turned off'); return; }
  if (f.id === 'fContacts') {
    const list = [0, 1, 2].map(i => ({ name: $('#cn' + i).value.trim(), role: $('#cr' + i).value.trim(), email: $('#ce' + i).value.trim(), phone: $('#cp' + i).value.trim() })).filter(c => c.name);
    if (list.some(c => c.email && !okEmail(c.email))) { toast('Please check the email addresses'); return; }
    await run(() => setDoc(doc(db, 'config', 'contacts'), { list }), 'Contacts saved');
  }
  if (f.id === 'fEvent') await run(() => setDoc(doc(db, 'config', 'event'), { name: $('#evName').value.trim() || 'A Day of Giving', date: $('#evDate').value }), 'Event saved');
  if (f.id === 'fTask') {
    const id = S.editTask || nid('t'), d = { title: $('#tTitle').value.trim(), detail: $('#tDetail').value.trim(), phase: $('#tPhase').value, due: $('#tDue').value, link: $('#tLink').value.trim(), linkLabel: $('#tLabel').value.trim() };
    const prev = S.tasks.find(t => t.id === S.editTask), peers = S.tasks.filter(t => ph(t) === ph(d) && t.id !== id);
    d.order = prev && ph(prev) === ph(d) && typeof prev.order === 'number' ? prev.order : Math.max(0, ...peers.map(ord)) + 10;
    if (!d.title) return; if (d.link && !okUrl(d.link)) { toast('Upload link must start with https://'); return; }
    if (await run(() => setDoc(doc(db, 'tasks', id), d), S.editTask ? 'Task updated' : 'Task added')) { S.editTask = null; render(); }
  }
  if (f.id === 'fPartner') { const d = { name: $('#pName').value.trim(), contact: $('#pContact').value.trim(), category: $('#pCat').value, links: {} }; if (!d.name) return; if (await run(() => setDoc(doc(db, 'partners', nid('p')), d), 'Partner added')) f.reset(); }
});

// ---------- data subscriptions ----------
const docsOf = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
const loaded = k => { S.loaded.add(k); pickPartner(); render(); };
const failed = e => { console.error(e); toast('Lost connection to the portal data. Please reload.'); };
onSnapshot(collection(db, 'tasks'), s => { S.tasks = docsOf(s); if (S.editTask && !S.tasks.some(t => t.id === S.editTask)) S.editTask = null; loaded('tasks'); }, failed);
onSnapshot(collection(db, 'partners'), s => { S.partners = docsOf(s); loaded('partners'); }, failed);
onSnapshot(collection(db, 'progress'), s => { const o = {}; s.docs.forEach(d => { o[d.id] = d.data().items || {}; }); S.prog = o; loaded('progress'); }, failed);
onSnapshot(doc(db, 'config', 'event'), s => { S.cfg = s.exists() ? s.data() : {}; render(); }, failed);
onSnapshot(doc(db, 'config', 'dates'), s => { S.dates = s.exists() ? (s.data().list || []).filter(x => x && x.id && x.date) : []; render(); }, failed);
onSnapshot(doc(db, 'config', 'alerts'), s => { S.alerts = s.exists() ? s.data() : {}; render(); }, failed);
onSnapshot(doc(db, 'config', 'contacts'), s => { S.contacts = s.exists() ? (s.data().list || []) : []; render(); }, failed);
onSnapshot(doc(db, 'config', 'roles'), s => { S.roles = s.exists() ? s.data() : { supervisors: [] }; S.rolesLoaded = true; setupScoped(); }, failed);

// Subscriptions that depend on who is signed in.
let scoped = [];
function setupScoped() {
  if (!S.rolesLoaded || S.authKnown !== true) return;
  S.sup = !!S.email && supList().includes(S.email);
  const scope = !S.email ? 'public' : S.sup ? 'sup:' + S.email : 'user:' + S.email;
  if (scope === S.scope) { render(); return; }
  S.scope = scope; scoped.forEach(u => u()); scoped = []; S.admins = {}; S.notes = {}; S.forms = {}; S.act = {}; S.myPids = []; S.logged = false; S.posts = [];
  if (S.sup) {
    scoped.push(onSnapshot(collection(db, 'partnerAdmins'), s => { const o = {}; s.docs.forEach(d => { o[d.id] = (d.data().emails || []).map(x => String(x).toLowerCase()); }); S.admins = o; render(); }, failed));
    scoped.push(onSnapshot(collection(db, 'notes'), s => { const o = {}, f = {}; s.docs.forEach(d => { o[d.id] = d.data().items || {}; f[d.id] = d.data().forms || {}; }); S.notes = o; S.forms = f; render(); }, failed));
    scoped.push(onSnapshot(collection(db, 'posts'), s => { S.posts = docsOf(s); render(); }, failed));
    scoped.push(onSnapshot(collection(db, 'requests'), s => { S.reqs = docsOf(s).sort((a, b) => tms(b.at) - tms(a.at)); render(); }, failed));
    scoped.push(onSnapshot(collection(db, 'activity'), s => { const o = {}; s.docs.forEach(d => { o[d.id] = d.data(); }); S.act = o; render(); }, failed));
  } else if (S.email) {
    if (calOK()) scoped.push(onSnapshot(collection(db, 'posts'), s => { S.posts = docsOf(s); render(); }, failed));
    const noteSubs = {};
    scoped.push(onSnapshot(query(collection(db, 'partnerAdmins'), where('emails', 'array-contains', S.email)), s => {
      S.myPids = s.docs.map(d => d.id);
      for (const pid of S.myPids) if (!noteSubs[pid]) { noteSubs[pid] = onSnapshot(doc(db, 'notes', pid), n => { S.notes[pid] = n.exists() ? (n.data().items || {}) : {}; S.forms[pid] = n.exists() ? (n.data().forms || {}) : {}; render(); }, failed); scoped.push(noteSubs[pid]); }
      S.pid = S.myPids.includes(S.pid) ? S.pid : (S.myPids[0] || S.pid); render(); logVisit();
    }, failed));
  }
  render();
}
function pickPartner() {
  if (S.pid && S.partners.some(p => p.id === S.pid)) return;
  let saved = null; try { saved = localStorage.getItem('dog-pid'); } catch (e) { }
  S.pid = (S.partners.find(p => p.id === S.myPids[0]) || S.partners.find(p => p.id === saved) || [...S.partners].sort(byName)[0] || {}).id || null;
}

// ---------- auth ----------
async function finishSignIn(email) {
  try { await signInWithEmailLink(auth, email, location.href); try { localStorage.removeItem('dog-signin-email'); } catch (e) { } S.needEmail = false; history.replaceState(null, '', PORTAL + '#home'); route(); toast('Signed in'); }
  catch (e) { console.error(e); S.needEmail = false; history.replaceState(null, '', PORTAL + '#signin'); route(); toast('That sign-in link has expired or was already used. Please request a new one.'); }
}
if (isSignInWithEmailLink(auth, location.href)) {
  let em = null; try { em = localStorage.getItem('dog-signin-email'); } catch (e) { }
  if (em) finishSignIn(em); else { S.needEmail = true; S.view = 'signin'; }
}
onAuthStateChanged(auth, u => {
  S.email = u && u.emailVerified ? String(u.email).toLowerCase() : null; S.uid = u ? u.uid : null; S.authKnown = true; S.mustChange = false;
  if (S.email) getDoc(doc(db, 'tempPw', S.email)).then(d => { S.mustChange = d.exists(); render(); }).catch(() => { });
  setupScoped();
});

function route() {
  if (S.needEmail) { S.view = 'signin'; render(); return; }
  const h = (location.hash || '#home').slice(1), toC = h === 'contact';
  S.view = toC ? 'home' : h; S.want = S.view; S.confirm = null; render(); if (toC) document.getElementById('contact')?.scrollIntoView();
}
window.addEventListener('hashchange', route);
route();
