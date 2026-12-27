'use strict';
/* ---------- helpers ---------- */
const LS_KEY = 'babytagebuch.v1';
const QUIET_FROM = 6, QUIET_TO = 21;           // Hinweise nur 06:00–21:00
const DAY = 864e5;
const MARKS = Object.assign(Object.create(null), { highlight: 'Highlight', important: 'Wichtig' });   // Markierung einer Bemerkung
const VIEWS = ['erfassen', 'uebersicht', 'verlauf', 'tagebuch', 'tools', 'daten'];
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WDL = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const $ = id => document.getElementById(id);
const p2 = n => String(n).padStart(2, '0');

function h(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const k in props || {}) {
    const v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(c));
  return n;
}
function s(tag, attrs, ...kids) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs || {}) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
  for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(c));
  return n;
}
const startOfDay = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (ts, n) => { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); };
const dayKey = ts => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const fmtTime = ts => { const d = new Date(ts); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const fmtDM = ts => { const d = new Date(ts); return `${p2(d.getDate())}.${p2(d.getMonth() + 1)}.`; };
const fmtDay = ts => `${WD[new Date(ts).getDay()]} ${fmtDM(ts)}`;
const fmtDayLong = ts => { const d = new Date(ts); return `${WDL[d.getDay()]}, ${d.getDate()}. ${MON[d.getMonth()]}`; };
const nf0 = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('de-CH', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtNum = (v, dec) => (dec ? nf1 : nf0).format(v);
const fmtCm = v => (Number.isInteger(v) ? nf0 : nf1).format(v);
function dur(ms) {
  const m = Math.max(0, Math.round(ms / 6e4));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ${p2(m % 60)} min`;
  return `${Math.floor(m / 1440)} Tagen`;
}
function relDay(ts) {
  const diff = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / DAY);
  return diff === 0 ? 'Heute' : diff === 1 ? 'Gestern' : fmtDay(ts);
}
const numOrNull = v => (typeof v === 'number' && isFinite(v) ? v : null);
const newId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

/* ---------- state ---------- */
const S = {
  entries: new Map(),      // id -> entry, gelöschte bleiben als Markierung (deleted: true)
  pending: new Set(),      // ids, die noch nicht im Sync-Speicher bestätigt sind
  baby: { name: '', birth: '', updated: 0 },
  babyPending: false,
  prefs: { onEntry: true, remind: 3, sound: false, range: 14 },
  tog: { left: false, right: false, urine: false, stool: false },
  sleep: null,             // 'start' = eingeschlafen, 'end' = aufgewacht
  editId: null,
  timeEdited: false,       // true: gewählte Zeit bleibt stehen, bis «Jetzt» gedrückt oder die Seite neu geladen wird
  prevTime: null,          // Zeitwahl vor dem Bearbeiten eines Eintrags
  view: 'erfassen',
  demo: false,
  histDays: 14,
  journalDays: 30,
  journalFilter: 'all',    // all | highlight | important
  mark: null,              // Markierung im Formular: highlight | important | null
  tables: new Set(),
  localOk: true,
  remindedFor: 0,
  rev: 0,                  // Stand des Servers, bis zu dem dieser Browser abgeglichen ist
  server: '',              // Kennung der Server-Datenbank; ändert sie sich, wird alles neu hochgeladen
};
let DEMO = [];
let listCache = null;

function clean(r, id) {
  const ts = Math.round(+r.ts);
  return {
    id, ts, created: Math.round(+r.created) || ts, updated: Math.round(+r.updated) || 0, deleted: !!r.deleted,
    left: !!r.left, right: !!r.right, urine: !!r.urine, stool: !!r.stool,
    sleep: r.sleep === 'start' || r.sleep === 'end' ? r.sleep : null,
    temp: numOrNull(r.temp), weight: numOrNull(r.weight), height: numOrNull(r.height),
    note: typeof r.note === 'string' ? r.note.slice(0, 2000) : '',
    mark: MARKS[r.mark] && typeof r.note === 'string' && r.note ? r.mark : null,   // nur eine Bemerkung kann markiert sein
  };
}
function loadLocal() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const d = JSON.parse(raw);
    for (const e of d.entries || []) if (e && typeof e.id === 'string' && isFinite(+e.ts)) S.entries.set(e.id, clean(e, e.id));
    S.pending = new Set((d.pending || []).filter(id => S.entries.has(id)));
    if (d.baby) S.baby = { name: String(d.baby.name || ''), birth: String(d.baby.birth || ''), updated: +d.baby.updated || 0 };
    S.babyPending = !!d.babyPending;
    Object.assign(S.prefs, d.prefs || {});
    S.rev = +d.rev || 0; S.server = String(d.server || '');
    if (!S.rev) for (const id of S.entries.keys()) S.pending.add(id);   // noch nie abgeglichen: alles hochladen
  } catch { S.localOk = false; }
}
function saveLocal() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ v: 1, entries: [...S.entries.values()], pending: [...S.pending], baby: S.baby, babyPending: S.babyPending, prefs: S.prefs, rev: S.rev, server: S.server }));
    S.localOk = true;
  } catch { S.localOk = false; }
}
const realList = () => listCache || (listCache = [...S.entries.values()].filter(e => !e.deleted).sort((a, b) => b.ts - a.ts));
const viewList = () => (S.demo ? DEMO : realList());   // neueste zuerst
const hasData = e => e.left || e.right || e.urine || e.stool || !!e.sleep || e.temp != null || e.weight != null || e.height != null || !!e.note;

/* Schlafphasen: von «Eingeschlafen» bis zum nächsten «Aufgewacht». Ein zweites «Eingeschlafen» ohne
   «Aufgewacht» dazwischen ersetzt das erste; eine offene Phase läuft bis jetzt, höchstens 12 Stunden. */
function sleepPeriods(list) {
  const ev = list.filter(e => e.sleep).sort((a, b) => a.ts - b.ts), out = [], now = Date.now();
  let start = null;
  for (const e of ev) {
    if (e.sleep === 'start') start = e.ts;
    else if (start !== null) { if (e.ts > start) out.push({ start, end: e.ts, open: false }); start = null; }
  }
  if (start !== null && start < now && now - start < 12 * 36e5) out.push({ start, end: now, open: true });
  return out;
}
const overlap = (p, a, b) => Math.max(0, Math.min(p.end, b) - Math.max(p.start, a));
function sleepState(list) {
  const last = list.find(e => e.sleep);          // list: neueste zuerst
  if (!last) return '';
  const ago = Date.now() - last.ts;
  if (ago < 0) return '';
  return last.sleep === 'start' ? (ago < 12 * 36e5 ? `Schläft seit ${dur(ago)}` : 'Aufwachen nicht eingetragen') : `Wach seit ${dur(ago)}`;
}

function putEntries(list) {
  for (const e of list) { S.entries.set(e.id, e); S.pending.add(e.id); }
  listCache = null;
  saveLocal();
  sync();
  render();
}

/* ---------- Abgleich mit dem Server ----------
   Der Browser ist die erste Ablage: jeder Eintrag steht sofort im localStorage und in S.pending.
   sync() schickt alles Wartende an POST api/sync und holt, was sich seit dem Stand S.rev auf dem
   Server geändert hat. Ohne Verbindung bleibt alles im Browser und wird später nachgetragen. */
const Sync = { busy: false, again: false, online: null, first: true };
const SYNC_EVERY = 15000, SYNC_CHUNK = 500;

function setSyncPill() {
  const el = $('sync'), open = S.pending.size + (S.babyPending ? 1 : 0);
  let txt, cls, title;
  if (Sync.online === null) { txt = 'Verbinde…'; cls = 'busy'; title = 'Der Server wird gesucht. Einträge sind bereits in diesem Browser gesichert.'; }
  else if (!Sync.online) { txt = open ? `Offline · ${open} offen` : 'Offline'; cls = 'warn'; title = 'Der Server ist nicht erreichbar. Einträge bleiben in diesem Browser und werden nachgetragen, sobald die Verbindung zurück ist.'; }
  else if (open) { txt = 'Sichert…'; cls = 'busy'; title = 'Einträge sind in diesem Browser gesichert und werden gerade an den Server geschickt.'; }
  else { txt = 'Gesichert'; cls = 'ok'; title = 'Alle Einträge sind auf dem Server gespeichert. Eine Kopie liegt zur Sicherheit in diesem Browser.'; }
  if (!S.localOk) title += ' Achtung: Dieser Browser lässt kein lokales Speichern zu, ohne Verbindung gehen Einträge beim Schliessen verloren.';
  el.textContent = txt; el.className = 'pill ' + cls; el.title = title;
  const info = $('storage-info');
  if (info) info.textContent = title;
}
async function sync() {
  if (Sync.busy) { Sync.again = true; return; }
  Sync.busy = true; Sync.again = false;
  const ids = [...S.pending].filter(id => S.entries.has(id)).slice(0, SYNC_CHUNK);
  const sent = new Map(ids.map(id => [id, S.entries.get(id).updated]));
  const body = { since: S.rev, entries: ids.map(id => S.entries.get(id)) };
  const babySent = S.babyPending ? S.baby.updated : 0;
  if (S.babyPending) body.baby = S.baby;
  const ctl = new AbortController(), kill = setTimeout(() => ctl.abort(), 12000);
  let progress = false;
  try {
    const res = await fetch('api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const before = S.pending.size;
    applySync(await res.json(), sent, babySent);
    progress = S.pending.size < before;
    Sync.online = true;
  } catch { Sync.online = false; }
  clearTimeout(kill);
  Sync.busy = false;
  saveLocal(); setSyncPill();
  if (Sync.online && (Sync.again || (progress && S.pending.size))) setTimeout(sync, 50);
}
function applySync(d, sent, babySent) {
  if (!d || typeof d.rev !== 'number' || typeof d.server !== 'string') throw new Error('unexpected answer');
  if (S.server && d.server !== S.server || d.rev < S.rev) {
    // Die Datenbank ist neu oder wurde zurückgesetzt: die Kopie im Browser wieder vollständig hochladen.
    S.server = d.server; S.rev = 0;
    for (const id of S.entries.keys()) S.pending.add(id);
    if (S.baby.updated) S.babyPending = true;
    Sync.again = true;
    return;
  }
  S.server = d.server;
  const rejected = new Set(Array.isArray(d.rejected) ? d.rejected : []);
  for (const [id, upd] of sent) { const cur = S.entries.get(id); if (rejected.has(id) || (cur && cur.updated === upd)) S.pending.delete(id); }
  const fresh = [];
  let changed = false;
  for (const r of d.entries || []) {
    if (!r || typeof r.id !== 'string' || !isFinite(+r.ts) || S.pending.has(r.id)) continue;   // lokale Änderung gewinnt, bis sie gesichert ist
    const l = S.entries.get(r.id);
    if (!l || (+r.updated || 0) > (l.updated || 0)) {
      const e = clean(r, r.id);
      S.entries.set(e.id, e); changed = true;
      if (!l && !e.deleted) fresh.push(e);
    }
  }
  if (babySent && S.baby.updated === babySent) S.babyPending = false;
  if (d.baby && !S.babyPending && (+d.baby.updated || 0) > S.baby.updated) {
    S.baby = { name: String(d.baby.name || '').slice(0, 40), birth: /^\d{4}-\d{2}-\d{2}$/.test(d.baby.birth) ? d.baby.birth : '', updated: +d.baby.updated };
    fillSettings(); changed = true;
  }
  S.rev = d.rev;
  const first = Sync.first; Sync.first = false;
  if (rejected.size) toast(`${rejected.size} ${rejected.size === 1 ? 'Eintrag wurde' : 'Einträge wurden'} vom Server nicht angenommen und ${rejected.size === 1 ? 'bleibt' : 'bleiben'} nur in diesem Browser.`);
  if (!changed) return;
  listCache = null; render();
  if (!first && S.prefs.onEntry && inWindow()) {
    const e = fresh.find(x => Date.now() - x.created < 15 * 6e4);
    if (e) { toast(`Neuer Eintrag von einem anderen Gerät: ${fmtTime(e.ts)} · ${describe(e)}`); notify('Neuer Eintrag im Babytagebuch', `${fmtTime(e.ts)} · ${describe(e)}`); }
  }
}

/* ---------- Hinweise ---------- */
const inWindow = (d = new Date()) => d.getHours() >= QUIET_FROM && d.getHours() < QUIET_TO;
let audio = null;
function unlockAudio() { try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch {} }
function chime() {
  if (!audio) return;
  try {
    [[659, 0], [880, .16]].forEach(([f, at]) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + at;
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.12, t + .02); g.gain.exponentialRampToValueAtTime(.001, t + .5);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + .55);
    });
  } catch {}
}
function notify(title, body) {
  if (!inWindow()) return;
  if (S.prefs.sound) chime();
  try { if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag: 'babytagebuch' }); } catch {}
}
function toast(text, action, fn) {
  const t = h('div', { class: 'toast' }, h('span', { text }));
  if (action) t.append(h('button', { type: 'button', text: action, onclick: () => { t.remove(); fn(); } }));
  const box = $('toasts');
  while (box.children.length > 1) box.firstChild.remove();
  box.append(t);
  setTimeout(() => t.remove(), action ? 8000 : 5000);
}
function describe(e) {
  const a = [];
  if (e.left && e.right) a.push('Trinken links und rechts'); else if (e.left) a.push('Trinken links'); else if (e.right) a.push('Trinken rechts');
  if (e.urine) a.push('Urin');
  if (e.stool) a.push('Stuhl');
  if (e.sleep) a.push(e.sleep === 'start' ? 'Eingeschlafen' : 'Aufgewacht');
  if (e.temp != null) a.push(`${nf1.format(e.temp)} °C`);
  if (e.weight != null) a.push(`${nf0.format(e.weight)} g`);
  if (e.height != null) a.push(`${fmtCm(e.height)} cm`);
  if (e.note) a.push(e.mark === 'highlight' ? 'Bemerkung (Highlight)' : e.mark === 'important' ? 'Bemerkung (wichtig)' : 'Bemerkung');
  return a.join(', ');
}
function checkReminder() {
  const box = $('remind');
  const last = realList()[0];
  const hrs = +S.prefs.remind || 0;
  const due = last && hrs > 0 && inWindow() && Date.now() - last.ts >= hrs * 36e5 && !S.editId;
  box.hidden = !due;
  if (!due) return;
  $('remind-txt').textContent = `Seit ${dur(Date.now() - last.ts)} kein Eintrag. Der letzte war ${relDay(last.ts).toLowerCase()} um ${fmtTime(last.ts)}.`;
  if (S.remindedFor !== last.ts) { S.remindedFor = last.ts; notify('Babytagebuch', `Seit ${dur(Date.now() - last.ts)} kein Eintrag.`); }
}

/* ---------- Formular ---------- */
function parseNum(str) {
  const t = String(str).trim().replace(/[’'\s]/g, '').replace(',', '.');
  if (!t) return null;
  return /^\d+(\.\d+)?$/.test(t) ? parseFloat(t) : NaN;
}
function setClock() {
  if (S.timeEdited) return;
  const now = Date.now();
  $('f-date').value = dayKey(now); $('f-time').value = fmtTime(now);
  $('f-date').max = dayKey(now);
}
function inputTs() {
  const d = $('f-date').value.split('-').map(Number), t = $('f-time').value.split(':').map(Number);
  if (d.length !== 3 || t.length < 2 || [...d, ...t].some(n => !isFinite(n))) return NaN;
  return new Date(d[0], d[1] - 1, d[2], t[0], t[1]).getTime();
}
function setTimeInputs(ts) { $('f-date').value = dayKey(ts); $('f-time').value = fmtTime(ts); }
function readForm() {
  const v = { ...S.tog, sleep: S.sleep, temp: parseNum($('f-temp').value), weight: parseNum($('f-weight').value), height: parseNum($('f-height').value), note: $('f-note').value.trim() };
  v.mark = v.note ? S.mark : null;
  const err = {};
  if (v.temp !== null && !(v.temp >= 30 && v.temp <= 45)) err.temp = 'Bitte eine Temperatur zwischen 30 und 45 °C eingeben, z. B. 37.2.';
  if (v.weight !== null && !(v.weight >= 300 && v.weight <= 30000)) err.weight = 'Bitte das Gewicht in Gramm eingeben, z. B. 3450.';
  if (v.height !== null && !(v.height >= 20 && v.height <= 130)) err.height = 'Bitte die Grösse in Zentimetern eingeben, z. B. 51.';
  let ts = Date.now();
  if (S.timeEdited) {
    ts = inputTs();
    if (!isFinite(ts)) err.time = 'Bitte Datum und Uhrzeit vollständig angeben.';
    else if (ts > Date.now() + 5 * 6e4) err.time = 'Diese Zeit liegt in der Zukunft. Bitte korrigieren.';
  }
  // Ein Kind schrumpft nicht: die Grösse darf nicht unter der Messung davor liegen
  // und, bei einem nachgetragenen Eintrag, nicht über der Messung danach.
  if (v.height !== null && !err.height && isFinite(ts)) {
    let prev = null, next = null;
    for (const e of realList()) {                     // neueste zuerst
      if (e.height == null || e.id === S.editId) continue;
      if (e.ts <= ts) { prev = e; break; }
      next = e;
    }
    const when = e => `${fmtCm(e.height)} cm, ${relDay(e.ts)} ${fmtTime(e.ts)}`;
    if (prev && v.height < prev.height) err.height = `Die Grösse kann nicht kleiner sein als die vorherige Messung (${when(prev)}).`;
    else if (next && v.height > next.height) err.height = `Die Grösse kann nicht grösser sein als die Messung danach (${when(next)}).`;
  }
  const any = v.left || v.right || v.urine || v.stool || !!v.sleep || v.temp !== null || v.weight !== null || v.height !== null || !!v.note;
  return { v, err, any, ts, ok: any && !Object.keys(err).length };
}
function updateForm() {
  const r = readForm();
  for (const k of ['time', 'temp', 'weight', 'height']) {
    const box = $('e-' + k); box.hidden = !r.err[k]; box.textContent = r.err[k] || '';
    if (k !== 'time') $('f-' + k).classList.toggle('bad', !!r.err[k]);
  }
  for (const k in S.tog) $('t-' + k).setAttribute('aria-pressed', String(S.tog[k]));
  for (const k of ['start', 'end']) $('t-sleep-' + k).setAttribute('aria-pressed', String(S.sleep === k));
  if (!r.v.note) S.mark = null;                         // ohne Bemerkung gibt es nichts zu markieren
  for (const k in MARKS) { const b = $('t-mark-' + k); b.disabled = !r.v.note; b.setAttribute('aria-pressed', String(S.mark === k)); }
  $('t-now').setAttribute('aria-pressed', String(!S.timeEdited));
  $('t-now').classList.toggle('cta', S.timeEdited);
  $('h-time').textContent = S.editId ? 'Zeit dieses Eintrags' : S.timeEdited ? 'Gewählte Zeit bleibt. Das Uhr-Symbol setzt auf jetzt.' : 'Läuft mit der aktuellen Zeit mit.';
  $('save').disabled = !r.ok;
  $('save').textContent = S.editId ? 'Änderungen speichern' : 'Eintrag speichern';
  $('form-title').textContent = S.editId ? 'Eintrag bearbeiten' : 'Neuer Eintrag';
  $('cancel-edit').hidden = $('delete-edit').hidden = !S.editId;
  $('save-hint').textContent = !r.any ? 'Wähle mindestens einen Wert, dann kannst du speichern.'
    : !r.ok ? 'Bitte die markierten Angaben korrigieren.'
    : `Wird gespeichert: ${describe({ ...r.v })}`;
}
function resetForm() {
  S.tog = { left: false, right: false, urine: false, stool: false };
  S.sleep = null; S.mark = null;
  if (S.editId && S.prevTime) {                       // nach dem Bearbeiten: Zeitwahl von vorher wiederherstellen
    S.timeEdited = S.prevTime.edited;
    if (S.timeEdited) { $('f-date').value = S.prevTime.date; $('f-time').value = S.prevTime.time; }
  }
  S.editId = null; S.prevTime = null;                   // eine gewählte Zeit bleibt nach dem Speichern stehen
  for (const k of ['temp', 'weight', 'height', 'note']) $('f-' + k).value = '';
  setClock(); updateForm();
}
function saveEntry() {
  const r = readForm();
  if (!r.ok) return updateForm();
  const now = Date.now();
  const old = S.editId ? S.entries.get(S.editId) : null;
  const e = old
    ? { ...old, ...r.v, ts: r.ts, updated: now, deleted: false }
    : { id: newId(), ts: r.ts, created: now, updated: now, deleted: false, ...r.v };
  if (S.demo) setDemo(false);
  const wasEdit = !!old;
  resetForm();
  putEntries([e]);
  const text = `${wasEdit ? 'Geändert' : 'Gespeichert'}: ${relDay(e.ts)} ${fmtTime(e.ts)} · ${describe(e)}`;
  toast(text, 'Rückgängig', () => putEntries([wasEdit ? { ...old, updated: Date.now() } : { ...e, deleted: true, updated: Date.now() }]));
  if (S.prefs.onEntry) notify('Eintrag gespeichert', `${fmtTime(e.ts)} · ${describe(e)}`);
}
function startEdit(id) {
  const e = S.entries.get(id);
  if (!e || e.deleted) return;
  if (!S.editId) S.prevTime = { edited: S.timeEdited, date: $('f-date').value, time: $('f-time').value };
  S.editId = id; S.timeEdited = true;
  S.tog = { left: e.left, right: e.right, urine: e.urine, stool: e.stool };
  S.sleep = e.sleep || null;
  S.mark = e.note && MARKS[e.mark] ? e.mark : null;
  setTimeInputs(e.ts);
  $('f-temp').value = e.temp != null ? e.temp.toFixed(1) : '';
  $('f-weight').value = e.weight != null ? String(e.weight) : '';
  $('f-height').value = e.height != null ? String(e.height) : '';
  $('f-note').value = e.note || '';
  updateForm();
  if (S.view !== 'erfassen') location.hash = 'erfassen';
  checkReminder();
  $('entry-form').scrollIntoView({ block: 'start' });
  $('form-title').focus?.();
}
function deleteEntry(id) {
  const e = S.entries.get(id);
  if (!e) return;
  resetForm();
  putEntries([{ ...e, deleted: true, updated: Date.now() }]);
  toast(`Gelöscht: ${relDay(e.ts)} ${fmtTime(e.ts)} · ${describe(e)}`, 'Rückgängig', () => putEntries([{ ...e, deleted: false, updated: Date.now() }]));
}

/* ---------- Listen ---------- */
const MOON = '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1z"/></svg>', SUN = '<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2" stroke="none"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.5 1.5M17.2 17.2l1.5 1.5M5.3 18.7l1.5-1.5M17.2 6.8l1.5-1.5" fill="none"/></svg>';
const PENCIL = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 15l.7-3.2L12.2 3.3a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L6.2 14.3 3 15z"/><path d="M11 4.5l2.5 2.5"/></svg>';
const STAR = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z"/></svg>',
  BANG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.3 4.6h2.6v7.6h-2.6zM12 15.6a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2z"/></svg>';
function markBadge(mark) {
  const s = h('span', { class: 'mark ' + mark });
  s.innerHTML = mark === 'highlight' ? STAR : BANG;   // feste Symbole aus diesem Skript
  s.append(MARKS[mark]);
  return s;
}
function chip(text, color, icon) {
  const c = h('span', { class: 'chip' }, color && h('i', { style: `--c:var(${color})` }));
  if (icon) c.innerHTML = icon;                    // feste Symbole aus diesem Skript
  c.append(text);
  return c;
}
function entryRow(e, withDay, journal) {
  const chips = [];
  if (e.left) chips.push(chip('Links', '--c-left'));
  if (e.right) chips.push(chip('Rechts', '--c-right'));
  if (e.urine) chips.push(chip('Urin', '--c-urine'));
  if (e.stool) chips.push(chip('Stuhl', '--c-stool'));
  if (e.sleep) chips.push(e.sleep === 'start' ? chip('Eingeschlafen', null, MOON) : chip('Aufgewacht', null, SUN));
  if (e.temp != null) chips.push(chip(`${nf1.format(e.temp)} °C`));
  if (e.weight != null) chips.push(chip(`${nf0.format(e.weight)} g`));
  if (e.height != null) chips.push(chip(`${fmtCm(e.height)} cm`));
  const time = h('time', { class: 'e-time', datetime: new Date(e.ts).toISOString() }, fmtTime(e.ts), withDay && h('small', { text: relDay(e.ts) }));
  let btn = null;
  if (!S.demo) { btn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Eintrag von ${relDay(e.ts)} ${fmtTime(e.ts)} bearbeiten`, title: 'Bearbeiten', onclick: () => startEdit(e.id) }); btn.innerHTML = PENCIL; }
  const chipRow = chips.length ? h('div', { class: 'chips' }, chips) : null, note = e.note ? h('p', { class: 'e-note', text: e.note }) : null;
  const badge = e.note && MARKS[e.mark] ? markBadge(e.mark) : null;
  return h('li', { class: journal ? 'entry journal' : 'entry' }, time, h('div', { class: 'e-body' }, journal ? null : chipRow, badge, note, journal ? chipRow : null), btn);
}
function lifeDay(ts) {
  if (!S.baby.birth || S.demo) return null;
  const b = S.baby.birth.split('-').map(Number), start = new Date(b[0], b[1] - 1, b[2]).getTime();
  const n = Math.round((startOfDay(ts) - start) / DAY) + 1;
  return n >= 1 ? n : null;
}
function renderRecent() {
  const list = realList().slice(0, 6), box = $('recent');
  box.replaceChildren(...(list.length ? list.map(e => entryRow(e, true)) : [h('li', { class: 'empty', text: 'Noch keine Einträge. Dein erster Eintrag erscheint hier.' })]));
}
function renderHints() {
  const list = realList(), now = Date.now(), today = startOfDay(now);
  const feed = list.find(e => e.left || e.right);
  $('h-feed').textContent = feed ? `Zuletzt ${feed.left && feed.right ? 'beide Seiten' : feed.left ? 'links' : 'rechts'}, vor ${dur(now - feed.ts)}` : '';
  const td = list.filter(e => e.ts >= today);
  const u = td.filter(e => e.urine).length, st = td.filter(e => e.stool).length;
  $('h-diaper').textContent = u || st ? `Heute ${u}× Urin, ${st}× Stuhl` : '';
  $('h-sleep').textContent = sleepState(list);
  const lt = list.find(e => e.temp != null), lw = list.find(e => e.weight != null), lh = list.find(e => e.height != null);
  const lastVals = [lt && `${nf1.format(lt.temp)} °C`, lw && `${nf0.format(lw.weight)} g`, lh && `${fmtCm(lh.height)} cm`].filter(Boolean);
  $('h-meas').textContent = lastVals.length ? `Zuletzt ${lastVals.join(' · ')}` : '';
  const ld = lifeDay(now);
  $('brand-sub').textContent = [S.baby.name, ld ? `Lebenstag ${ld}` : (S.baby.name ? '' : 'Die ersten Wochen')].filter(Boolean).join(' · ');
}
function renderHistory() {
  const box = $('history'), list = viewList();
  if (!list.length) {
    box.replaceChildren(h('div', { class: 'card' }, h('h2', { text: 'Noch keine Einträge' }), h('p', { class: 'text muted', text: 'Hier steht später jeder Eintrag, nach Tagen geordnet. Du kannst jeden Eintrag nachträglich ändern oder löschen.' }),
      h('div', { class: 'btnrow' }, h('button', { class: 'btn sm ghost', type: 'button', text: 'Mit Beispieldaten ansehen', onclick: () => setDemo(true) }))));
    return;
  }
  const periods = sleepPeriods(list);
  const groups = new Map();
  for (const e of list) { const k = startOfDay(e.ts); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  const keys = [...groups.keys()], out = [];
  for (const k of keys.slice(0, S.histDays)) {
    const g = groups.get(k);
    const feeds = g.filter(e => e.left || e.right).length, u = g.filter(e => e.urine).length, st = g.filter(e => e.stool).length;
    const ld = lifeDay(k), slp = periods.reduce((sum, p) => sum + overlap(p, k, addDays(k, 1)), 0);
    out.push(h('div', { class: 'card' },
      h('div', { class: 'dayhead' }, h('h2', { text: fmtDayLong(k) + (ld ? ` · Lebenstag ${ld}` : '') }), h('span', { class: 'small muted', text: `${feeds}× Trinken · ${u}× Urin · ${st}× Stuhl` + (slp ? ` · ${dur(slp)} Schlaf` : '') })),
      h('ul', { class: 'entries' }, g.map(e => entryRow(e, false)))));
  }
  if (keys.length > S.histDays) out.push(h('button', { class: 'btn ghost', type: 'button', text: 'Ältere Einträge anzeigen', onclick: () => { S.histDays += 14; renderHistory(); } }));
  box.replaceChildren(...out);
}

/* ---------- Tagebuch: nur Einträge mit Bemerkung ---------- */
function renderJournal() {
  const box = $('journal'), all = viewList().filter(e => e.note);
  const f = S.journalFilter, list = f === 'all' ? all : all.filter(e => e.mark === f);
  if (!all.length) {
    box.replaceChildren(h('div', { class: 'card' }, h('h2', { text: 'Noch keine Bemerkungen' }),
      h('p', { class: 'text muted', text: 'Hier steht später jeder Eintrag, zu dem du eine Bemerkung geschrieben hast – zum Nachlesen, wie die ersten Wochen waren.' }),
      h('div', { class: 'btnrow' },
        !S.demo && h('button', { class: 'btn sm', type: 'button', text: 'Bemerkung schreiben', onclick: () => { location.hash = '#erfassen'; setTimeout(() => $('f-note').focus(), 60); } }),
        !S.demo && !realList().length && h('button', { class: 'btn sm ghost', type: 'button', text: 'Mit Beispieldaten ansehen', onclick: () => setDemo(true) }))));
    return;
  }
  const fbtn = (key, label, icon) => {
    const n = key === 'all' ? all.length : all.filter(e => e.mark === key).length;
    const b = h('button', { class: 'chipbtn ' + key, type: 'button', 'aria-pressed': String(f === key), onclick: () => { S.journalFilter = key; S.journalDays = 30; renderJournal(); box.querySelector('.jfilter [aria-pressed="true"]')?.focus(); } });
    if (icon) b.innerHTML = icon;
    b.append(`${label} (${n})`);
    return b;
  };
  const filter = h('div', { class: 'jfilter', role: 'group', 'aria-label': 'Bemerkungen filtern' }, fbtn('all', 'Alle'), fbtn('highlight', 'Highlights', STAR), fbtn('important', 'Wichtig', BANG));
  if (!list.length) {
    box.replaceChildren(filter, h('div', { class: 'card' }, h('h2', { text: f === 'highlight' ? 'Noch keine Highlights' : 'Noch nichts als wichtig markiert' }),
      h('p', { class: 'text muted', text: `Markiere eine Bemerkung beim Erfassen als «${MARKS[f]}». Bei bestehenden Einträgen geht das über den Stift.` })));
    return;
  }
  const groups = new Map();
  for (const e of list) { const k = startOfDay(e.ts); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  const keys = [...groups.keys()];
  const out = [filter, h('p', { class: 'small muted journal-sum', text: `${list.length} ${list.length === 1 ? 'Bemerkung' : 'Bemerkungen'} an ${keys.length} ${keys.length === 1 ? 'Tag' : 'Tagen'}` })];
  for (const k of keys.slice(0, S.journalDays)) {
    const ld = lifeDay(k);
    out.push(h('div', { class: 'card' },
      h('div', { class: 'dayhead' }, h('h2', { text: fmtDayLong(k) }), ld ? h('span', { class: 'small muted', text: `Lebenstag ${ld}` }) : null),
      h('ul', { class: 'entries' }, groups.get(k).map(e => entryRow(e, false, true)))));
  }
  if (keys.length > S.journalDays) out.push(h('button', { class: 'btn ghost', type: 'button', text: 'Ältere Bemerkungen anzeigen', onclick: () => { S.journalDays += 30; renderJournal(); } }));
  box.replaceChildren(...out);
}

/* ---------- Tools: Atmungszähler ----------
   Start -> 3 Sekunden Vorlauf (Timer −3 … 0, Knopf gesperrt) -> 60 Sekunden zählen (jeder Druck +1)
   -> Ergebnis wird als Bemerkung mit der aktuellen Zeit gespeichert. */
const BR_LEAD = 3000, BR_LEN = 60000, BR_LOCK = 2000;
const Breath = { phase: 'idle', t0: 0, count: 0, tick: 0, shown: false };   // phase: idle | lead | count | done
const buzz = p => { try { navigator.vibrate?.(p); } catch {} };
const setText = (id, text) => { const el = $(id); if (el.textContent !== text) el.textContent = text; };

function initBreath() {
  $('br-btn').addEventListener('click', breathPress);
  $('br-cancel').addEventListener('click', () => breathStop('Abgebrochen. Es wurde nichts gespeichert.'));
  document.addEventListener('visibilitychange', () => { if (document.hidden) breathStop('Abgebrochen, weil das Tagebuch im Hintergrund war. Es wurde nichts gespeichert.'); });
  renderBreath();
}
function breathPress() {
  if (Breath.phase === 'count') { Breath.count++; buzz(8); return renderBreath(); }
  if (Breath.phase !== 'idle') return;
  Breath.phase = 'lead'; Breath.count = 0; Breath.shown = false;
  Breath.t0 = performance.now() + BR_LEAD;
  Breath.tick = setInterval(breathTick, 100);
  setText('br-status', '');
  renderBreath();
}
function breathTick() {
  const t = performance.now() - Breath.t0;
  if (Breath.phase === 'lead' && t >= 0) { Breath.phase = 'count'; buzz(60); setText('br-status', 'Los: bei jeder Atmung tippen.'); }
  if (Breath.phase === 'count' && t >= BR_LEN) return breathFinish();
  renderBreath();
}
function breathFinish() {
  clearInterval(Breath.tick);
  Breath.phase = 'done'; Breath.shown = true;
  buzz([90, 70, 90]);
  if (S.prefs.sound) chime();
  const n = Breath.count;
  if (n > 0) {
    const now = Date.now();
    const e = { id: newId(), ts: now, created: now, updated: now, deleted: false, left: false, right: false, urine: false, stool: false,
      sleep: null, temp: null, weight: null, height: null, note: `${n} Atmungen in 60 Sekunden`, mark: null };
    if (S.demo) setDemo(false);
    putEntries([e]);
    setText('br-status', `${e.note} – um ${fmtTime(now)} als Bemerkung gespeichert.`);
    toast(`Gespeichert: ${e.note}`, 'Rückgängig', () => { putEntries([{ ...e, deleted: true, updated: Date.now() }]); setText('br-status', 'Der Eintrag wurde wieder entfernt.'); });
    if (S.prefs.onEntry) notify('Eintrag gespeichert', `${fmtTime(now)} · ${e.note}`);
  } else setText('br-status', 'Keine Atmung gezählt. Es wurde nichts gespeichert.');
  // Kurz gesperrt lassen, damit ein letzter Druck nach Ablauf nicht gleich die nächste Messung startet.
  Breath.tick = setTimeout(() => { Breath.phase = 'idle'; renderBreath(); }, BR_LOCK);
  renderBreath();
}
function breathStop(message) {
  if (Breath.phase === 'idle') return;
  const running = Breath.phase === 'lead' || Breath.phase === 'count';
  clearInterval(Breath.tick); clearTimeout(Breath.tick);
  Breath.phase = 'idle';
  if (running) { Breath.count = 0; Breath.shown = false; setText('br-status', message); }
  renderBreath();
}
function renderBreath() {
  const ph = Breath.phase, t = performance.now() - Breath.t0;
  const secs = ph === 'lead' ? -Math.min(BR_LEAD / 1000, Math.ceil(-t / 1000)) : ph === 'count' ? Math.min(BR_LEN / 1000, Math.floor(t / 1000)) : Breath.shown ? BR_LEN / 1000 : -BR_LEAD / 1000;
  setText('br-timer', `${secs < 0 ? '−' + -secs : secs} s`);
  setText('br-count', String(Breath.count));
  $('br-fill').style.width = (ph === 'count' ? Math.min(100, t / BR_LEN * 100) : Breath.shown ? 100 : 0).toFixed(1) + '%';
  const btn = $('br-btn');
  btn.disabled = ph === 'lead' || ph === 'done';
  setText('br-btn', ph === 'lead' ? 'Gleich geht es los …' : ph === 'count' ? '+1 Atmung' : ph === 'done' ? 'Fertig' : Breath.shown ? 'Neu starten' : 'Start');
  $('br-cancel').hidden = !(ph === 'lead' || ph === 'count');
}

/* ---------- Übersicht ---------- */
function showTip(x, y, title, rows) {
  const t = $('tip');
  t.replaceChildren(h('div', { class: 'tip-t', text: title }), ...rows.map(r => h('div', { class: 'tip-r' }, r.color && h('span', { class: 'key', style: `--c:var(${r.color})` }), h('strong', { text: r.value }), h('span', { text: r.label }))));
  t.hidden = false;
  const w = t.offsetWidth, hh = t.offsetHeight;
  let L = x + 14, T = y - hh - 12;
  if (L + w > innerWidth - 8) L = x - w - 14;
  if (L < 8) L = 8;
  if (T < 8) T = y + 18;
  t.style.left = L + 'px'; t.style.top = T + 'px';
}
const hideTip = () => { $('tip').hidden = true; };
function niceStep(span, target) {
  const raw = span / target, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}
const emptyPlot = text => h('p', { class: 'empty', text });
const barPath = (x, y, w, hh, r) => { r = Math.max(0, Math.min(r, w / 2, hh)); return `M${x},${y + hh}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hh}Z`; };
function plotWidth(plot) { return Math.max(260, Math.floor(plot.clientWidth || 600)); }

function drawCols(plot, days, a, b, o) {
  plot.replaceChildren();
  const fmt = o.fmt || String, short = o.short || fmt, bv = b ? b.vals : days.map(() => 0);
  const tot = days.map((_, i) => a.vals[i] + bv[i]), max = Math.max(0, ...tot);
  if (!max) return plot.append(emptyPlot('In diesem Zeitraum gibt es dazu noch keine Einträge.'));
  const W = plotWidth(plot), H = 196, m = { l: 30, r: 10, t: 18, b: 24 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const step = Math.max(1, niceStep(max, 4)), yMax = Math.ceil(max / step) * step, y = v => m.t + ih - (v / yMax) * ih;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': o.aria });
  for (let t = 0; t <= yMax; t += step) svg.append(s('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), class: t ? 'grid' : 'axis' }), s('text', { x: m.l - 6, y: y(t) + 4, class: 'tick', 'text-anchor': 'end' }, String(t)));
  const band = iw / days.length, bw = Math.max(2, Math.min(24, band - 2)), every = Math.ceil(46 / band);
  days.forEach((d, i) => {
    const cx = m.l + band * i + band / 2, x = cx - bw / 2, va = a.vals[i], vb = bv[i];
    const g = s('g', { class: 'col', tabindex: 0, role: 'img', 'aria-label': `${d.long}: ${a.label} ${fmt(va)}` + (b ? `, ${b.label} ${fmt(vb)}` : '') });
    g.append(s('rect', { x: m.l + band * i, y: m.t, width: band, height: ih, fill: 'transparent' }));
    const y0 = y(0), ya = y(va), yb = y(va + vb);
    if (va) g.append(s('path', { d: barPath(x, ya, bw, y0 - ya, vb ? 0 : 4), fill: `var(${a.color})` }));
    if (vb) g.append(s('path', { d: barPath(x, yb, bw, Math.max(1, ya - yb - (va ? 2 : 0)), 4), fill: `var(${b.color})` }));
    const rows = [{ color: a.color, value: fmt(va), label: a.label }];
    if (b) rows.push({ color: b.color, value: fmt(vb), label: b.label });
    g.addEventListener('pointermove', ev => showTip(ev.clientX, ev.clientY, d.long, rows));
    g.addEventListener('pointerleave', hideTip);
    g.addEventListener('focus', () => { const r = g.getBoundingClientRect(); showTip(r.left + r.width / 2, r.top + 20, d.long, rows); });
    g.addEventListener('blur', hideTip);
    svg.append(g);
    if ((days.length - 1 - i) % every === 0) svg.append(s('text', { x: cx, y: H - 6, class: 'tick', 'text-anchor': i === days.length - 1 && band < 40 ? 'end' : 'middle' }, d.isToday ? 'heute' : d.short));
    if (i === days.length - 1 && tot[i]) {                 // Wert nur am letzten Tag, und nur wenn er die Nachbarsäule nicht berührt
      const txt = short(tot[i]), tw = txt.length * 7, hits = band < tw + 6 && i > 0 && tot[i - 1] > tot[i];
      if (!hits) svg.append(s('text', { x: Math.min(cx, W - tw / 2), y: yb - 5, class: 'dl', 'text-anchor': 'middle' }, txt));
    }
  });
  plot.append(svg);
}

function drawLine(plot, pts, o) {
  plot.replaceChildren();
  if (!pts.length) return plot.append(emptyPlot(o.empty));
  const vals = pts.map(p => p.v);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (o.band) { lo = Math.min(lo, o.band[0]); hi = Math.max(hi, o.band[1]); }
  const step = Math.max(o.minStep || 0, niceStep(Math.max(hi - lo, o.minStep || 1), 3));
  let y0 = Math.floor(lo / step + 1e-9) * step, y1 = Math.ceil(hi / step - 1e-9) * step;
  if (y1 - y0 < step / 2) { y0 -= step; y1 += step; }
  const dec = step < 1 ? 1 : 0, ticks = [];
  for (let t = y0; t <= y1 + step / 1000; t += step) ticks.push(+t.toFixed(4));
  const W = plotWidth(plot), H = 210;
  const m = { l: Math.max(...ticks.map(t => fmtNum(t, dec).length)) * 6.6 + 12, r: 14, t: 30, b: 24 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const X = ts => m.l + (ts - o.x0) / (o.x1 - o.x0) * iw, Y = v => m.t + ih - (v - y0) / (y1 - y0) * ih;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, tabindex: 0, role: 'img', 'aria-label': o.aria });
  if (o.band) svg.append(s('rect', { x: m.l, y: Y(o.band[1]), width: iw, height: Y(o.band[0]) - Y(o.band[1]), class: 'band' }), s('text', { x: m.l + 6, y: Y(o.band[1]) + 13, class: 'tick' }, o.bandLabel));
  ticks.forEach((t, i) => svg.append(s('line', { x1: m.l, x2: W - m.r, y1: Y(t), y2: Y(t), class: i ? 'grid' : 'axis' }), s('text', { x: m.l - 6, y: Y(t) + 4, class: 'tick', 'text-anchor': 'end' }, fmtNum(t, dec))));
  const nDays = Math.round((o.x1 - o.x0) / DAY), every = Math.max(1, Math.ceil(46 / (iw / nDays)));
  for (let i = 0; i < nDays; i++) if ((nDays - 1 - i) % every === 0) { const t = addDays(o.x0, i); svg.append(s('text', { x: X(t + DAY / 2), y: H - 6, class: 'tick', 'text-anchor': 'middle' }, i === nDays - 1 ? 'heute' : fmtDM(t))); }
  if (pts.length > 1) svg.append(s('path', { class: 'line', d: pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.ts).toFixed(1)},${Y(p.v).toFixed(1)}` ).join('') }));
  const cross = s('line', { class: 'cross', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
  svg.append(cross);
  pts.forEach((p, i) => { if (pts.length <= 40 || i === pts.length - 1) svg.append(s('circle', { class: 'dotm', cx: X(p.ts), cy: Y(p.v), r: 4 })); });
  const last = pts[pts.length - 1], lx = X(last.ts), ly = Y(last.v), right = lx > W - 70;
  const near = pts.slice(0, -1).filter(p => lx - X(p.ts) < 90), above = near.filter(p => Y(p.v) < ly - 3).length, below = near.filter(p => Y(p.v) > ly + 3).length;
  const under = right && above > below && ly + 22 < m.t + ih;   // Beschriftung dorthin, wo die Linie nicht herkommt
  svg.append(s('text', { class: 'dl', x: lx + (right ? -10 : 8), y: under ? ly + 20 : ly - 11, 'text-anchor': right ? 'end' : 'start' }, o.fmt(last.v)));
  const hot = s('circle', { class: 'hot', r: 7, visibility: 'hidden' });
  svg.append(hot);
  let idx = pts.length - 1;
  const show = i => {
    idx = Math.max(0, Math.min(pts.length - 1, i));
    const p = pts[idx], r = svg.getBoundingClientRect(), k = r.width / W;
    cross.setAttribute('x1', X(p.ts)); cross.setAttribute('x2', X(p.ts)); cross.setAttribute('visibility', 'visible');
    hot.setAttribute('cx', X(p.ts)); hot.setAttribute('cy', Y(p.v)); hot.setAttribute('visibility', 'visible');
    showTip(r.left + X(p.ts) * k, r.top + Y(p.v) * k, `${fmtDay(p.ts)} · ${fmtTime(p.ts)}`, [{ color: '--c-measure', value: o.fmt(p.v), label: o.name }]);
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); hot.setAttribute('visibility', 'hidden'); hideTip(); };
  svg.addEventListener('pointermove', ev => {
    const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) * W / r.width;
    let best = 0, bd = Infinity;
    pts.forEach((p, i) => { const d = Math.abs(X(p.ts) - px); if (d < bd) { bd = d; best = i; } });
    show(best);
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('focus', () => show(pts.length - 1));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', ev => { if (ev.key === 'ArrowLeft') { show(idx - 1); ev.preventDefault(); } else if (ev.key === 'ArrowRight') { show(idx + 1); ev.preventDefault(); } });
  plot.append(svg);
}

function drawRhythm(plot, days, byDay, periods) {
  plot.replaceChildren();
  const D = days.slice(-30).reverse();
  const W = plotWidth(plot), rowH = 30, m = { l: 68, r: 12, t: 22, b: 4 }, iw = W - m.l - m.r, H = m.t + rowH * D.length + m.b;
  const X = hr => m.l + hr / 24 * iw;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Tagesrhythmus: Zeitpunkte von Trinken und Ausscheidung pro Tag. Die Werte stehen in der Tabelle.' });
  svg.append(s('rect', { class: 'nightz', x: X(0), y: m.t, width: X(QUIET_FROM) - X(0), height: rowH * D.length }), s('rect', { class: 'nightz', x: X(QUIET_TO), y: m.t, width: X(24) - X(QUIET_TO), height: rowH * D.length }));
  [0, 6, 12, 18, 24].forEach(hr => svg.append(s('line', { class: 'grid', x1: X(hr), x2: X(hr), y1: m.t, y2: H - m.b }), s('text', { class: 'tick', x: X(hr), y: 13, 'text-anchor': hr === 0 ? 'start' : hr === 24 ? 'end' : 'middle' }, iw < 360 ? p2(hr) : `${p2(hr)} Uhr`)));
  const marks = [], bars = [];
  D.forEach((d, i) => {
    const y = m.t + i * rowH;
    for (const p of periods) {
      if (!overlap(p, d.start, d.end)) continue;
      const x1 = X(Math.max(0, (p.start - d.start) / 36e5)), x2 = X(Math.min(24, (p.end - d.start) / 36e5));
      svg.append(s('rect', { class: 'sleepbar', x: x1, y: y + 3, width: Math.max(2, x2 - x1), height: rowH - 6, rx: 4 }));
      bars.push({ x1, x2: Math.max(x2, x1 + 2), y1: y, y2: y + rowH, title: d.long, value: dur(p.end - p.start), label: `Schlaf, ${fmtTime(p.start)} bis ${p.open ? 'jetzt' : fmtTime(p.end)}` });
    }
    svg.append(s('line', { class: 'grid', x1: m.l, x2: W - m.r, y1: y + rowH, y2: y + rowH }), s('text', { class: 'rowlab', x: m.l - 10, y: y + rowH / 2 + 4, 'text-anchor': 'end' }, d.isToday ? 'Heute' : d.long));
    for (const e of byDay.get(d.key) || []) {
      const x = X(Math.max(0, Math.min(24, (e.ts - d.start) / 36e5)));
      const add = (mx, my, color, label, node) => { svg.append(node); marks.push({ x: mx, y: my, color, title: `${d.long} · ${fmtTime(e.ts)}`, label }); };
      const both = e.left && e.right, cy = y + 10;
      if (e.left) add(x - (both ? 4 : 0), cy, '--c-left', 'Trinken links', s('circle', { class: 'mk', cx: x - (both ? 4 : 0), cy, r: 4.5, fill: 'var(--c-left)' }));
      if (e.right) add(x + (both ? 4 : 0), cy, '--c-right', 'Trinken rechts', s('circle', { class: 'mk', cx: x + (both ? 4 : 0), cy, r: 4.5, fill: 'var(--c-right)' }));
      const both2 = e.urine && e.stool, dy = y + 21;
      if (e.urine) { const ux = x - (both2 ? 4.5 : 0); add(ux, dy, '--c-urine', 'Urin', s('rect', { class: 'mk', x: ux - 4, y: dy - 4, width: 8, height: 8, rx: 1.5, fill: 'var(--c-urine)' })); }
      if (e.stool) { const sx = x + (both2 ? 4.5 : 0); add(sx, dy, '--c-stool', 'Stuhl', s('rect', { class: 'mk', x: sx - 3.6, y: dy - 3.6, width: 7.2, height: 7.2, rx: 1, fill: 'var(--c-stool)', transform: `rotate(45 ${sx} ${dy})` })); }
    }
  });
  const hot = s('circle', { class: 'hot', r: 8, visibility: 'hidden' });
  svg.append(hot);
  svg.addEventListener('pointermove', ev => {
    const r = svg.getBoundingClientRect(), k = W / r.width, px = (ev.clientX - r.left) * k, py = (ev.clientY - r.top) * k;
    let best = null, bd = 16 * 16;
    for (const mk of marks) { const d = (mk.x - px) ** 2 + (mk.y - py) ** 2; if (d < bd) { bd = d; best = mk; } }
    if (!best) {
      hot.setAttribute('visibility', 'hidden');
      const bar = bars.find(q => px >= q.x1 && px <= q.x2 && py >= q.y1 && py <= q.y2);
      return bar ? showTip(ev.clientX, ev.clientY, bar.title, [{ color: '--c-sleep', value: bar.value, label: bar.label }]) : hideTip();
    }
    hot.setAttribute('cx', best.x); hot.setAttribute('cy', best.y); hot.setAttribute('visibility', 'visible');
    showTip(r.left + best.x / k, r.top + best.y / k, best.title, [{ color: best.color, value: best.label, label: '' }]);
  });
  svg.addEventListener('pointerleave', () => { hot.setAttribute('visibility', 'hidden'); hideTip(); });
  plot.append(svg);
}

function tableEl(head, rows, numCols) {
  return h('table', null,
    h('thead', null, h('tr', null, head.map((t, i) => h('th', { class: numCols.includes(i) ? 'n' : null, scope: 'col', text: t })))),
    h('tbody', null, rows.map(r => h('tr', null, r.map((t, i) => h('td', { class: numCols.includes(i) ? 'n' : null, text: String(t) }))))));
}
function chartCard(id, o) {
  let fig = $(id);
  if (!fig) {
    fig = h('figure', { class: 'chart card' + (o.wide ? ' wide' : ''), id },
      h('figcaption', { class: 'card-head' },
        h('div', null, h('h3', null, o.title, h('span', { class: 'demo-tag', text: 'Beispiel' })), h('p', { class: 'sub' })),
        h('button', { class: 'chipbtn', type: 'button', 'aria-pressed': 'false', text: 'Tabelle', onclick: ev => { S.tables.has(id) ? S.tables.delete(id) : S.tables.add(id); renderDash(); ev.currentTarget.focus(); } })),
      h('div', { class: 'legend' }), h('div', { class: 'plot' }), h('div', { class: 'tablewrap' }));
    $('charts').append(fig);
  }
  const [sub, legend, plot, tw] = [fig.querySelector('.sub'), fig.querySelector('.legend'), fig.querySelector('.plot'), fig.querySelector('.tablewrap')];
  sub.textContent = o.sub;
  legend.replaceChildren(...(o.legend || []).map(l => h('span', null, h('i', { class: l.shape || '', style: l.color ? `--c:var(${l.color})` : null }), l.label)));
  legend.hidden = !(o.legend || []).length;
  const asTable = S.tables.has(id);
  fig.querySelector('button').setAttribute('aria-pressed', String(asTable));
  plot.hidden = asTable; tw.hidden = !asTable;
  if (asTable) { const t = o.table(); tw.replaceChildren(t.rows.length ? tableEl(t.head, t.rows, t.num || []) : emptyPlot('Noch keine Werte in diesem Zeitraum.')); }
  else o.draw(plot);
}
function buildDays(list) {
  const today = startOfDay(Date.now());
  let n = +S.prefs.range || 0;
  if (!n) { const first = list.length ? startOfDay(list[list.length - 1].ts) : today; n = Math.min(120, Math.max(7, Math.round((today - first) / DAY) + 1)); }
  const days = [];
  for (let i = n - 1; i >= 0; i--) { const st = addDays(today, -i); days.push({ key: dayKey(st), start: st, end: addDays(st, 1), short: fmtDM(st), long: fmtDay(st), isToday: i === 0 }); }
  return days;
}
function tile(label, value, unit, sub, state) {
  return h('div', { class: 'tile' }, h('span', { class: 't-label', text: label }), h('span', { class: 't-val' }, value, unit && h('small', { text: ' ' + unit })), sub && h('span', { class: 't-sub', text: sub }), state && h('span', { class: 'state' }, '▲ ', state));
}
function renderDash() {
  const list = viewList();
  $('dash-empty').hidden = !!list.length; $('dash').hidden = !list.length;
  if (!list.length) return;
  const now = Date.now(), today = startOfDay(now), td = list.filter(e => e.ts >= today && e.ts < today + DAY * 2);
  const feed = list.find(e => e.left || e.right), feedsToday = td.filter(e => e.left || e.right);
  const lt = list.find(e => e.temp != null), ws = list.filter(e => e.weight != null), lh = list.find(e => e.height != null);
  const when = e => `${relDay(e.ts)} ${fmtTime(e.ts)}`;
  const periods = sleepPeriods(list), sleepToday = periods.reduce((sum, p) => sum + overlap(p, today, addDays(today, 1)), 0), hasSleep = list.some(e => e.sleep);
  const tiles = [
    tile('Seit dem letzten Trinken', feed ? dur(now - feed.ts) : '–', '', feed ? `${feed.left && feed.right ? 'beide Seiten' : feed.left ? 'links' : 'rechts'} · ${when(feed)}` : 'noch kein Eintrag'),
    tile('Trinken heute', String(feedsToday.length), '×', `links ${feedsToday.filter(e => e.left).length} · rechts ${feedsToday.filter(e => e.right).length}`),
    tile('Urin heute', String(td.filter(e => e.urine).length), '×', 'nasse Windeln'),
    tile('Stuhl heute', String(td.filter(e => e.stool).length), '×', 'Windeln mit Stuhl'),
    tile('Schlaf heute', hasSleep ? dur(sleepToday) : '–', '', hasSleep ? sleepState(list) : 'noch kein Eintrag'),
    tile('Temperatur', lt ? nf1.format(lt.temp) : '–', lt ? '°C' : '', lt ? when(lt) : 'noch keine Messung', lt && lt.temp >= 38 ? 'ab 38 °C' : null),
    tile('Gewicht', ws[0] ? nf0.format(ws[0].weight) : '–', ws[0] ? 'g' : '', ws[0] ? (ws[1] ? `${ws[0].weight - ws[1].weight >= 0 ? '+' : '−'}${nf0.format(Math.abs(ws[0].weight - ws[1].weight))} g seit ${fmtDM(ws[1].ts)}` : when(ws[0])) : 'noch keine Messung'),
    tile('Grösse', lh ? fmtCm(lh.height) : '–', lh ? 'cm' : '', lh ? when(lh) : 'noch keine Messung'),
  ];
  $('tiles').replaceChildren(...tiles);
  document.querySelectorAll('[data-range]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.range === (+S.prefs.range || 0))));

  const days = buildDays(list), x0 = days[0].start, x1 = addDays(days[days.length - 1].start, 1);
  const inRange = list.filter(e => e.ts >= x0 && e.ts < x1).reverse();           // älteste zuerst
  const byDay = new Map();
  for (const e of inRange) { const k = dayKey(e.ts); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(e); }
  const count = f => days.map(d => (byDay.get(d.key) || []).filter(f).length);
  const L = count(e => e.left), R = count(e => e.right), U = count(e => e.urine), ST = count(e => e.stool);
  const times = (d, f, tag) => (byDay.get(d.key) || []).filter(f).map(e => fmtTime(e.ts) + (tag ? ' ' + tag(e) : '')).join(', ') || '–';
  const rev = [...days].reverse();
  const sleepOf = d => periods.reduce((sum, p) => sum + overlap(p, d.start, d.end), 0);
  const SL = days.map(d => sleepOf(d) / 36e5);

  chartCard('ch-rhythm', {
    wide: true, title: 'Tagesrhythmus',
    sub: `Jede Markierung ist ein Eintrag, von 0 bis 24 Uhr. Oben Trinken, unten Ausscheidung, die Balken zeigen Schlaf.${days.length > 30 ? ' Gezeigt sind die letzten 30 Tage.' : ''}`,
    legend: [{ color: '--c-left', label: 'Trinken links', shape: 'ci' }, { color: '--c-right', label: 'Trinken rechts', shape: 'ci' }, { color: '--c-urine', label: 'Urin' }, { color: '--c-stool', label: 'Stuhl', shape: 'di' }, { color: '--c-sleep', label: 'Schlaf', shape: 'bar' }, { label: 'Nacht, 21 bis 6 Uhr', shape: 'nt' }],
    draw: p => drawRhythm(p, days, byDay, periods),
    table: () => ({ head: ['Tag', 'Trinken', 'Urin', 'Stuhl', 'Schlaf'], rows: rev.slice(0, 30).filter(d => byDay.has(d.key) || sleepOf(d)).map(d => [d.long, times(d, e => e.left || e.right, e => (e.left ? 'L' : '') + (e.right ? 'R' : '')), times(d, e => e.urine), times(d, e => e.stool), periods.filter(p => overlap(p, d.start, d.end)).map(p => `${fmtTime(Math.max(p.start, d.start))} bis ${p.end >= d.end ? '24:00' : fmtTime(p.end)}`).join(', ') || '–']) }),
  });
  chartCard('ch-feed', {
    title: 'Trinken pro Tag', sub: 'Anzahl Einträge je Seite. Wer beide Seiten wählt, zählt links und rechts.',
    legend: [{ color: '--c-left', label: 'Links' }, { color: '--c-right', label: 'Rechts' }],
    draw: p => drawCols(p, days, { vals: L, color: '--c-left', label: 'Links' }, { vals: R, color: '--c-right', label: 'Rechts' }, { aria: 'Trinken pro Tag, links und rechts' }),
    table: () => ({ head: ['Tag', 'Links', 'Rechts'], num: [1, 2], rows: rev.map((d, i) => [d.long, L[days.length - 1 - i], R[days.length - 1 - i]]) }),
  });
  chartCard('ch-diaper', {
    title: 'Ausscheidung pro Tag', sub: 'Anzahl Einträge mit Urin und mit Stuhl.',
    legend: [{ color: '--c-urine', label: 'Urin' }, { color: '--c-stool', label: 'Stuhl' }],
    draw: p => drawCols(p, days, { vals: U, color: '--c-urine', label: 'Urin' }, { vals: ST, color: '--c-stool', label: 'Stuhl' }, { aria: 'Ausscheidung pro Tag, Urin und Stuhl' }),
    table: () => ({ head: ['Tag', 'Urin', 'Stuhl'], num: [1, 2], rows: rev.map((d, i) => [d.long, U[days.length - 1 - i], ST[days.length - 1 - i]]) }),
  });
  chartCard('ch-sleep', {
    title: 'Schlaf pro Tag', sub: 'Stunden von «Eingeschlafen» bis zum nächsten «Aufgewacht», je Kalendertag.',
    draw: p => drawCols(p, days, { vals: SL, color: '--c-sleep', label: 'Schlaf' }, null, { aria: 'Schlaf pro Tag in Stunden', fmt: v => dur(v * 36e5), short: v => `${nf1.format(v)} h` }),
    table: () => ({ head: ['Tag', 'Schlaf'], num: [1], rows: rev.map((d, i) => [d.long, SL[days.length - 1 - i] ? dur(SL[days.length - 1 - i] * 36e5) : '–']) }),
  });
  const series = (key, id, o) => {
    const pts = inRange.filter(e => e[key] != null).map(e => ({ ts: e.ts, v: e[key] }));
    chartCard(id, {
      title: o.title, sub: o.sub,
      draw: p => drawLine(p, pts, { x0, x1, fmt: o.fmt, name: o.title, aria: `${o.title} im Verlauf. Mit den Pfeiltasten durch die Messungen gehen.`, empty: o.empty, band: o.band, bandLabel: o.bandLabel, minStep: o.minStep }),
      table: () => ({ head: ['Tag', 'Zeit', o.title], num: [2], rows: [...pts].reverse().map(p => [fmtDay(p.ts), fmtTime(p.ts), o.fmt(p.v)]) }),
    });
  };
  series('weight', 'ch-weight', { title: 'Gewicht', sub: 'Jede Messung in Gramm.', fmt: v => `${nf0.format(v)} g`, empty: 'In diesem Zeitraum wurde noch kein Gewicht eingetragen.', minStep: 50 });
  series('temp', 'ch-temp', { title: 'Temperatur', sub: 'Jede Messung in °C.', fmt: v => `${nf1.format(v)} °C`, empty: 'In diesem Zeitraum wurde noch keine Temperatur eingetragen.', band: [36.5, 37.5], bandLabel: 'Üblicher Bereich 36.5 bis 37.5 °C', minStep: 0.5 });
  series('height', 'ch-height', { title: 'Grösse', sub: 'Jede Messung in Zentimetern.', fmt: v => `${fmtCm(v)} cm`, empty: 'In diesem Zeitraum wurde noch keine Grösse eingetragen.', minStep: 1 });
}

/* ---------- Beispieldaten ---------- */
function makeDemo() {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = [], now = Date.now(), today = startOfDay(now), N = 10, weights = { 0: 3420, 2: 3240, 4: 3290, 7: 3410, 9: 3530 };
  const blank = ts => ({ id: 'demo-' + out.length, ts, created: ts, updated: ts, deleted: false, left: false, right: false, urine: false, stool: false, sleep: null, temp: null, weight: null, height: null, note: '' });
  const demoNotes = { 1: 'Zuhause angekommen. Erste Nacht im eigenen Bettchen.', 3: 'Hebammenbesuch, alles in Ordnung', 6: 'Unruhige Nacht, viel getragen. Am Morgen dafür lange geschlafen.', 8: 'Erstes Bad – hat es sichtlich genossen.' };
  let side = 0;
  for (let i = N - 1; i >= 0; i--) {
    const d0 = addDays(today, -i), idx = N - 1 - i;
    for (let t = d0 + (20 + rnd() * 60) * 6e4, gap; t < d0 + DAY && t < now; t += gap) {
      gap = (130 + rnd() * 90) * 6e4;
      const e = blank(Math.round(t));
      if (rnd() < .85) {                                   // Schlaf zwischen zwei Mahlzeiten
        const a = t + (25 + rnd() * 15) * 6e4, z = t + gap - (5 + rnd() * 10) * 6e4;
        if (a < now) { const x = blank(Math.round(a)); x.sleep = 'start'; out.push(x); }
        if (z < now) { const x = blank(Math.round(z)); x.sleep = 'end'; out.push(x); }
      }
      if (rnd() < .22) e.left = e.right = true; else { e[side ? 'right' : 'left'] = true; side ^= 1; }
      if (rnd() < .6) e.urine = true;
      if (rnd() < .26) e.stool = true;
      out.push(e);
    }
    const tm = d0 + (8 * 60 + rnd() * 40) * 6e4;
    if (tm < now) {
      const e = blank(Math.round(tm));
      e.temp = +(36.6 + rnd() * .7).toFixed(1);
      if (weights[idx]) e.weight = weights[idx];
      if (idx === 0) e.height = 50;
      if (idx === 9) e.height = 51;
      if (demoNotes[idx]) { e.note = demoNotes[idx]; e.mark = { 3: 'important', 8: 'highlight' }[idx] || null; }
      out.push(e);
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}
function setDemo(on) {
  S.demo = on;
  if (on) DEMO = makeDemo();
  document.body.classList.toggle('demo', on);
  $('demo-banner').hidden = !on;
  render();
}

/* ---------- Export, Import, Einstellungen ---------- */
function exportRows() { return [...realList()].reverse(); }
function toCSV() {
  const q = t => `"${String(t).replace(/"/g, '""')}"`;
  const head = ['Datum', 'Uhrzeit', 'Trinken links', 'Trinken rechts', 'Urin', 'Stuhl', 'Schlaf', 'Temperatur (°C)', 'Gewicht (g)', 'Grösse (cm)', 'Bemerkung', 'Markierung'];
  const rows = exportRows().map(e => [dayKey(e.ts), fmtTime(e.ts), +e.left, +e.right, +e.urine, +e.stool, e.sleep === 'start' ? 'eingeschlafen' : e.sleep === 'end' ? 'aufgewacht' : '', e.temp ?? '', e.weight ?? '', e.height ?? '', e.note ? q(e.note) : '', MARKS[e.mark] || ''].join(';'));
  return '\ufeff' + [head.join(';'), ...rows].join('\r\n') + '\r\n';
}
function toJSON() {
  return JSON.stringify({ app: 'babytagebuch', version: 1, exported: new Date().toISOString(), baby: { name: S.baby.name, birth: S.baby.birth },
    entries: exportRows().map(e => ({ id: e.id, time: new Date(e.ts).toISOString(), ts: e.ts, created: e.created, updated: e.updated, left: e.left, right: e.right, urine: e.urine, stool: e.stool, sleep: e.sleep, temp: e.temp, weight: e.weight, height: e.height, note: e.note, mark: e.mark || null })) }, null, 2);
}
function download(kind) {
  if (!realList().length) return toast('Es gibt noch keine Einträge zum Exportieren.');
  const blob = new Blob([kind === 'csv' ? toCSV() : toJSON()], { type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `babytagebuch-${dayKey(Date.now())}.${kind}` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
async function copyOut(kind) {
  if (!realList().length) return toast('Es gibt noch keine Einträge zum Exportieren.');
  const text = kind === 'csv' ? toCSV().slice(1) : toJSON();
  try { await navigator.clipboard.writeText(text); toast(`${kind.toUpperCase()} ist in der Zwischenablage.`); }
  catch { const ta = $('export-fallback'); ta.hidden = false; ta.value = text; ta.focus(); ta.select(); toast('Kopieren war nicht möglich. Der Text steht unten zum Markieren bereit.'); }
}
function importFile(file) {
  const rd = new FileReader();
  rd.onerror = () => toast('Die Datei konnte nicht gelesen werden.');
  rd.onload = () => {
    try {
      const d = JSON.parse(String(rd.result));
      const arr = Array.isArray(d) ? d : d.entries;
      if (!Array.isArray(arr)) throw 0;
      const add = [];
      for (const r of arr) {
        if (!r || typeof r !== 'object') continue;
        const ts = isFinite(+r.ts) ? +r.ts : Date.parse(r.time);
        if (!isFinite(ts)) continue;
        const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{1,60}$/.test(r.id) ? r.id : newId();
        const e = clean({ ...r, ts }, id);
        if (!hasData(e)) continue;
        const cur = S.entries.get(id);
        if (!cur) { e.updated = e.updated || Date.now(); add.push(e); }
      }
      if (d.baby && !S.baby.name && !S.baby.birth) { S.baby = { name: String(d.baby.name || '').slice(0, 40), birth: /^\d{4}-\d{2}-\d{2}$/.test(d.baby.birth) ? d.baby.birth : '', updated: Date.now() }; S.babyPending = true; fillSettings(); }
      if (S.demo && add.length) setDemo(false);
      putEntries(add);
      toast(add.length ? `${add.length} Einträge eingelesen.` : 'Die Datei enthält keine neuen Einträge.');
    } catch { toast('Das ist keine Sicherung aus dem Babytagebuch. Bitte eine exportierte JSON-Datei wählen.'); }
  };
  rd.readAsText(file);
}
function fillSettings() {
  $('b-name').value = S.baby.name; $('b-birth').value = S.baby.birth; $('b-birth').max = dayKey(Date.now());
  $('p-entry').checked = !!S.prefs.onEntry; $('p-remind').value = String(+S.prefs.remind || 0); $('p-sound').checked = !!S.prefs.sound;
  systemInfo();
}
function systemInfo() {
  const btn = $('p-system'), info = $('p-system-info');
  const perm = 'Notification' in window ? Notification.permission : 'none';
  btn.hidden = perm !== 'default';
  info.textContent = perm === 'granted' ? 'Systembenachrichtigungen sind erlaubt.'
    : perm === 'default' ? 'Damit erscheinen Hinweise auch, wenn das Tagebuch in einem anderen Tab offen ist.'
    : 'Systembenachrichtigungen sind in diesem Browser nicht möglich oder blockiert. Hinweise erscheinen im Tagebuch, solange es geöffnet ist.';
}
function renderData() {
  const n = realList().length;
  $('export-info').textContent = n ? `${n} ${n === 1 ? 'Eintrag' : 'Einträge'} bereit zum Export.` : 'Noch keine Einträge vorhanden.';
  setSyncPill();
}

/* ---------- Rendern und Start ---------- */
let raf = 0;
function render() { cancelAnimationFrame(raf); raf = requestAnimationFrame(renderNow); }
function renderNow() {
  renderHints(); checkReminder();
  if (S.view === 'erfassen') renderRecent();
  else if (S.view === 'uebersicht') renderDash();
  else if (S.view === 'verlauf') renderHistory();
  else if (S.view === 'tagebuch') renderJournal();
  else if (S.view === 'tools') renderBreath();
  else renderData();
  setSyncPill();
}
function route() {
  const v = (location.hash || '').slice(1);
  S.view = VIEWS.includes(v) ? v : 'erfassen';
  for (const name of VIEWS) $('view-' + name).hidden = name !== S.view;
  document.querySelectorAll('.tabs a').forEach(a => a.dataset.v === S.view ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  hideTip();
  if (S.view !== 'tools') breathStop('');
  renderNow();
}
function start() {
  loadLocal();
  setClock();
  initBreath();
  fillSettings();

  for (const k of ['left', 'right', 'urine', 'stool']) $('t-' + k).addEventListener('click', () => { S.tog[k] = !S.tog[k]; updateForm(); });
  for (const k of ['start', 'end']) $('t-sleep-' + k).addEventListener('click', () => { S.sleep = S.sleep === k ? null : k; updateForm(); });
  for (const k in MARKS) $('t-mark-' + k).addEventListener('click', () => { S.mark = S.mark === k ? null : k; updateForm(); });
  for (const k of ['temp', 'weight', 'height', 'note']) $('f-' + k).addEventListener('input', updateForm);
  for (const k of ['date', 'time']) $('f-' + k).addEventListener('input', () => { S.timeEdited = true; updateForm(); });
  $('t-now').addEventListener('click', () => { S.timeEdited = false; setClock(); updateForm(); });
  $('entry-form').addEventListener('submit', ev => { ev.preventDefault(); saveEntry(); });
  $('cancel-edit').addEventListener('click', resetForm);
  $('delete-edit').addEventListener('click', () => S.editId && deleteEntry(S.editId));

  document.querySelectorAll('[data-range]').forEach(b => b.addEventListener('click', () => { S.prefs.range = +b.dataset.range; saveLocal(); renderDash(); }));
  document.querySelectorAll('[data-demo-on]').forEach(b => b.addEventListener('click', () => setDemo(true)));
  $('demo-off').addEventListener('click', () => setDemo(false));

  $('dl-csv').addEventListener('click', () => download('csv'));
  $('dl-json').addEventListener('click', () => download('json'));
  $('cp-csv').addEventListener('click', () => copyOut('csv'));
  $('cp-json').addEventListener('click', () => copyOut('json'));
  $('import-file').addEventListener('change', ev => { const f = ev.target.files && ev.target.files[0]; if (f) importFile(f); ev.target.value = ''; });
  const babyChange = () => { S.baby = { name: $('b-name').value.trim().slice(0, 40), birth: $('b-birth').value, updated: Date.now() }; S.babyPending = true; saveLocal(); sync(); render(); };
  $('b-name').addEventListener('change', babyChange);
  $('b-birth').addEventListener('change', babyChange);
  $('p-entry').addEventListener('change', ev => { S.prefs.onEntry = ev.target.checked; saveLocal(); });
  $('p-remind').addEventListener('change', ev => { S.prefs.remind = +ev.target.value; S.remindedFor = 0; saveLocal(); checkReminder(); });
  $('p-sound').addEventListener('change', ev => { S.prefs.sound = ev.target.checked; saveLocal(); if (ev.target.checked) { unlockAudio(); chime(); } });
  $('p-system').addEventListener('click', () => { try { const r = Notification.requestPermission(systemInfo); if (r && r.then) r.then(systemInfo, systemInfo); } catch { systemInfo(); } });
  addEventListener('pointerdown', () => { if (S.prefs.sound) unlockAudio(); }, true);

  addEventListener('hashchange', route);
  addEventListener('online', sync);
  addEventListener('offline', () => { Sync.online = false; setSyncPill(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { setClock(); render(); sync(); } });
  setInterval(() => { if (!document.hidden) sync(); }, SYNC_EVERY);
  setInterval(() => { setClock(); if (!S.editId) updateForm(); render(); }, 30000);
  if ('ResizeObserver' in window) { let w = 0; new ResizeObserver(en => { const nw = Math.round(en[0].contentRect.width); if (nw !== w) { w = nw; if (S.view === 'uebersicht') render(); } }).observe($('charts')); }

  updateForm();
  route();
  sync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});   // Seite lädt auch ohne Verbindung
}
start();
