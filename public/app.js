// MiniFrame 3270 client: a field-based terminal. The host sends a screen of fields;
// we edit unprotected fields locally and send only modified ones with an AID key.

const COLORS = { green: 'g', blue: 'b', red: 'r', pink: 'p', turquoise: 't', yellow: 'y', white: 'w' };
const $ = (id) => document.getElementById(id);

const term = {
  sessionId: sessionStorage.getItem('mf-session'),
  scr: null,
  rows: 24,
  cols: 80,
  chars: [],      // character per cell
  owner: [],      // field index per cell (-1 = none)
  fields: [],     // fields from the host plus { buf: [], mdt: false }
  cur: 0,         // cursor cell
  insert: false,
  locked: true,
  seq: 0,
};

// ------------------------------------------------------------------ host I/O
async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(term.sessionId ? { 'X-Session': term.sessionId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error((await res.text()) || res.statusText);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function connect() {
  setOia('X SYSTEM', false);
  try {
    if (term.sessionId) {
      try { show(await api(`/api/session/${term.sessionId}`)); return; } catch (e) { if (e.status !== 404) throw e; }
    }
    const scr = await api('/api/session', { rows: Number(localStorage.getItem('mf-rows')) || 24 });
    term.sessionId = scr.session;
    sessionStorage.setItem('mf-session', scr.session);
    show(scr);
  } catch (e) {
    setOia('X COMM - host unreachable, retrying', true);
    setTimeout(connect, 3000);
  }
}

async function sendAid(aid) {
  if (term.locked) return;
  const fields = {};
  for (const f of term.fields) if (!f.prot && f.mdt) fields[f.id] = f.buf.join('').replace(/[\s\u0000]+$/, '');
  term.locked = true;
  setOia('X SYSTEM', false);
  const r = term.cur;
  try {
    const scr = await api(`/api/session/${term.sessionId}/aid`, { aid, fields, cursor: { r: Math.floor(r / term.cols), c: r % term.cols }, seq: term.seq });
    show(scr);
  } catch (e) {
    term.locked = false;
    if (e.status === 404) { sessionStorage.removeItem('mf-session'); term.sessionId = null; connect(); return; }
    setOia('X COMM ' + String(e.message).slice(0, 60), true);
  }
}

// ------------------------------------------------------------------ screen model
function show(scr) {
  term.scr = scr;
  term.seq = scr.seq;
  const resized = scr.rows !== term.rows || scr.cols !== term.cols || !term.chars.length;
  term.rows = scr.rows;
  term.cols = scr.cols;
  const n = term.rows * term.cols;
  term.chars = new Array(n).fill(' ');
  term.owner = new Array(n).fill(-1);
  term.fields = scr.fields.map((f) => ({ ...f, buf: [], mdt: false }));
  for (let i = 0; i < term.fields.length; i++) {
    const f = term.fields[i];
    const start = f.r * term.cols + f.c;
    f.start = start;
    for (let k = 0; k < f.len; k++) {
      const ch = f.hidden ? ' ' : (f.text[k] ?? ' ');
      if (!f.prot) { f.buf.push(f.text[k] ?? ' '); term.owner[start + k] = i; }
      term.chars[start + k] = ch;
    }
  }
  term.cur = scr.cursor.r * term.cols + scr.cursor.c;
  term.locked = false;
  if (scr.theme) applyTheme(scr.theme, false);
  if (scr.rows) localStorage.setItem('mf-rows', scr.rows);
  $('status').textContent = scr.user ? `${scr.user}  ${scr.tsu || ''}  · session ${String(scr.session).slice(0, 8)}` : 'not logged on';
  $('oia-user').textContent = scr.user ? scr.user : '';
  setOia('', false);
  if (scr.alarm) { const b = $('bezel'); b.classList.remove('alarm'); void b.offsetWidth; b.classList.add('alarm'); }
  if (scr.action?.download) download(scr.action.download, 'text');
  render();
  if (resized) fit();
}

function fieldAt(pos) {
  const i = term.owner[pos];
  return i >= 0 ? term.fields[i] : null;
}

function render() {
  const rowsEl = $('rows');
  const frag = document.createDocumentFragment();
  // per-cell styles
  const n = term.rows * term.cols;
  const col = new Array(n).fill('g');
  const cls = new Array(n).fill('');
  for (const f of term.fields) {
    const base = COLORS[f.color] || 'g';
    for (let k = 0; k < f.len; k++) {
      const p = f.start + k;
      col[p] = (f.colors && f.colors[k] && f.colors[k] !== ' ') ? f.colors[k] : base;
      cls[p] = f.hl === 'reverse' ? 'rv' : (!f.prot && f.hl === 'underline') ? 'u' : '';
    }
  }
  for (let r = 0; r < term.rows; r++) {
    const row = document.createElement('div');
    row.className = 'row';
    let run = '', rc = null, rk = null;
    const flush = () => {
      if (!run) return;
      const span = document.createElement('span');
      span.className = `c-${rc}${rk ? ' ' + rk : ''}`;
      if (rk === 'rv') { const i = document.createElement('i'); i.textContent = run; span.appendChild(i); } else span.textContent = run;
      row.appendChild(span);
      run = '';
    };
    for (let c = 0; c < term.cols; c++) {
      const p = r * term.cols + c;
      if (col[p] !== rc || cls[p] !== rk) { flush(); rc = col[p]; rk = cls[p]; }
      run += term.chars[p];
    }
    flush();
    frag.appendChild(row);
  }
  rowsEl.replaceChildren(frag);
  placeCursor();
}

function placeCursor() {
  const r = Math.floor(term.cur / term.cols), c = term.cur % term.cols;
  const el = $('cursor');
  el.style.left = `calc(8px + ${c}ch)`;
  el.style.top = `calc(6px + ${r} * 1em * var(--cell-h))`;
  el.classList.toggle('ins', term.insert);
  const kbd = $('kbd');
  kbd.style.left = el.style.left;
  kbd.style.top = el.style.top;
  $('oia-pos').textContent = `${String(r + 1).padStart(3, '0')}/${String(c + 1).padStart(3, '0')}`;
}

function setOia(msg, err) {
  const m = $('oia-msg');
  m.textContent = msg || '';
  m.classList.toggle('err', !!err);
  $('oia-ins').textContent = term.insert ? '^ INS' : '';
}

/** Size the font so 80 (or 132) columns fill the window. */
function fit() {
  const screen = $('screen');
  const probe = document.createElement('span');
  probe.textContent = 'M'.repeat(100);
  probe.style.cssText = 'position:absolute;visibility:hidden;font-size:100px;white-space:pre';
  screen.appendChild(probe);
  const chW = probe.getBoundingClientRect().width / 100 / 100; // width per 1px font size
  probe.remove();
  const lh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--cell-h')) || 1.3;
  const availW = Math.min(window.innerWidth - 80, 1500);
  const availH = window.innerHeight - 250;
  const size = Math.max(9, Math.min(availW / (term.cols * chW), availH / (term.rows * lh), 26));
  screen.style.fontSize = `${size.toFixed(2)}px`;
  $('rows').style.width = `${term.cols}ch`;
}

// ------------------------------------------------------------------ editing
function setChar(pos, ch) {
  const f = fieldAt(pos);
  f.buf[pos - f.start] = ch;
  term.chars[pos] = f.hidden ? ' ' : ch;
  f.mdt = true;
}

function nextField(from, dir = 1) {
  const inputs = term.fields.filter((f) => !f.prot);
  if (!inputs.length) return null;
  if (dir > 0) return inputs.find((f) => f.start > from) || inputs[0];
  const cur = fieldAt(from);
  if (cur && from > cur.start) return cur;
  const before = inputs.filter((f) => f.start < from);
  return before[before.length - 1] || inputs[inputs.length - 1];
}

function typeChar(ch) {
  const f = fieldAt(term.cur);
  if (!f) { setOia('X PROT  -  cursor is on a protected area (Tab to a field)', true); return false; }
  if (f.upper) ch = ch.toUpperCase();
  const off = term.cur - f.start;
  if (f.prefix && !f.mdt && off === 0) for (let k = 0; k < f.len; k++) setChar(f.start + k, ' ');
  if (term.insert) {
    const last = f.buf.length - 1;
    if (f.buf[last] !== ' ' && f.buf[last] !== undefined) { setOia('X  >  field full (insert mode)', true); return false; }
    for (let k = last; k > off; k--) setChar(f.start + k, f.buf[k - 1]);
  }
  setChar(term.cur, ch);
  if (off + 1 >= f.len) {
    const nf = nextField(term.cur);
    term.cur = nf ? nf.start : term.cur;
  } else term.cur++;
  setOia('', false);
  return true;
}

function deleteAt(pos) {
  const f = fieldAt(pos);
  if (!f) return;
  for (let k = pos - f.start; k < f.len - 1; k++) setChar(f.start + k, f.buf[k + 1]);
  setChar(f.start + f.len - 1, ' ');
}

function eraseEof() {
  const f = fieldAt(term.cur);
  if (!f) return;
  for (let k = term.cur - f.start; k < f.len; k++) setChar(f.start + k, ' ');
}

function move(delta) {
  const n = term.rows * term.cols;
  term.cur = (term.cur + delta + n) % n;
}

function newline() {
  const nextRow = (Math.floor(term.cur / term.cols) + 1) * term.cols;
  const nf = term.fields.filter((f) => !f.prot).find((f) => f.start >= nextRow);
  if (nf) {
    // keep the column if the next field on that row is wide (editor data lines)
    term.cur = nf.start;
  }
}

function paste(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const startCol = term.cur % term.cols;
  let row = Math.floor(term.cur / term.cols);
  for (let i = 0; i < lines.length && row < term.rows; i++, row++) {
    let pos = row * term.cols + startCol;
    let f = fieldAt(pos);
    if (!f) {
      // skip to the first input field at or after this column on this row
      const cand = term.fields.find((x) => !x.prot && x.r === row && x.c + x.len > startCol);
      if (!cand) { i--; continue; }
      f = cand;
      pos = Math.max(pos, f.start);
    }
    for (const ch of lines[i]) {
      if (pos >= f.start + f.len) break;
      setChar(pos++, f.upper ? ch.toUpperCase() : ch);
    }
    if (i === lines.length - 1) term.cur = Math.min(pos, f.start + f.len - 1);
  }
  render();
}

// ------------------------------------------------------------------ keyboard & mouse
const screenEl = $('screen');

function onKey(e) {
  if (document.querySelector('dialog[open]')) return;
  if (e.target.closest && e.target.closest('header')) return;
  const k = e.key;
  if (/^F([1-9]|1[0-2])$/.test(k)) {
    e.preventDefault();
    const n = Number(k.slice(1)) + (e.shiftKey ? 12 : 0);
    sendAid('PF' + n);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (k === 'c' || k === 'C') && window.getSelection().toString()) return;
  if ((e.ctrlKey || e.metaKey) && (k === 'v' || k === 'V')) return; // handled by the paste event
  if (term.locked) { e.preventDefault(); return; }
  let handled = true;
  if (k === 'Enter') { if (e.ctrlKey || e.shiftKey) { newline(); } else { sendAid('ENTER'); return; } }
  else if (k === 'Escape') { sendAid('PA1'); return; }
  else if (k === 'PageUp') { sendAid('PF7'); return; }
  else if (k === 'PageDown') { sendAid('PF8'); return; }
  else if (k === 'Tab') { const nf = nextField(term.cur, e.shiftKey ? -1 : 1); if (nf) term.cur = nf.start; }
  else if (k === 'ArrowLeft') move(-1);
  else if (k === 'ArrowRight') move(1);
  else if (k === 'ArrowUp') move(-term.cols);
  else if (k === 'ArrowDown') move(term.cols);
  else if (k === 'Home') { const f = term.fields.find((x) => !x.prot); if (f) term.cur = f.start; }
  else if (k === 'End' && (e.ctrlKey || e.metaKey)) eraseEof();
  else if (k === 'End') { const f = fieldAt(term.cur); if (f) { const t = f.buf.join('').replace(/\s+$/, ''); term.cur = f.start + Math.min(t.length, f.len - 1); } }
  else if ((k === 'k' || k === 'K') && e.ctrlKey) eraseEof();
  else if (k === 'Insert') { term.insert = !term.insert; setOia('', false); }
  else if (k === 'Backspace') {
    const f = fieldAt(term.cur);
    if (f && term.cur > f.start) { term.cur--; deleteAt(term.cur); }
    else if (!f) move(-1);
  }
  else if (k === 'Delete') { if (fieldAt(term.cur)) deleteAt(term.cur); }
  else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { return; } // arrives as an input event
  else handled = false;
  if (handled) { e.preventDefault(); render(); }
}

document.addEventListener('keydown', onKey);
const kbd = $('kbd');
kbd.addEventListener('input', () => {
  const v = kbd.value;
  kbd.value = '';
  if (term.locked || document.querySelector('dialog[open]')) return;
  for (const ch of v.replace(/\r?\n/g, '')) typeChar(ch);
  render();
});
const focusTerm = () => kbd.focus({ preventScroll: true });
document.addEventListener('paste', (e) => {
  if (document.querySelector('dialog[open]') || term.locked) return;
  const text = e.clipboardData?.getData('text/plain');
  if (text) { e.preventDefault(); paste(text); }
});

function cellFromEvent(e) {
  const rect = $('rows').getBoundingClientRect();
  const cw = rect.width / term.cols;
  const ch = rect.height / term.rows;
  const c = Math.max(0, Math.min(term.cols - 1, Math.floor((e.clientX - rect.left) / cw)));
  const r = Math.max(0, Math.min(term.rows - 1, Math.floor((e.clientY - rect.top) / ch)));
  return r * term.cols + c;
}
screenEl.addEventListener('mouseup', (e) => {
  if (window.getSelection().toString()) return;
  term.cur = cellFromEvent(e);
  placeCursor();
  focusTerm();
});
screenEl.addEventListener('dblclick', (e) => {
  term.cur = cellFromEvent(e);
  window.getSelection().removeAllRanges();
  sendAid('ENTER');
});

for (const b of document.querySelectorAll('#pfkeys button')) {
  b.addEventListener('click', () => { sendAid(b.dataset.aid); focusTerm(); });
}

window.addEventListener('resize', fit);

// ------------------------------------------------------------------ themes
function applyTheme(name, tell = true) {
  document.body.className = `theme-${name}`;
  $('theme').value = name;
  localStorage.setItem('mf-theme', name);
  if (tell && term.sessionId) api(`/api/session/${term.sessionId}/profile`, { theme: name }).catch(() => {});
}
$('theme').addEventListener('change', (e) => { applyTheme(e.target.value); focusTerm(); });
applyTheme(localStorage.getItem('mf-theme') || 'classic', false);

// ------------------------------------------------------------------ file transfer
const ft = $('ft');
let ftTab = 'up';
$('btn-ft').addEventListener('click', () => { $('ft-result').textContent = ''; ft.showModal(); if (ftTab === 'down') loadList(); });
$('btn-keys').addEventListener('click', () => $('keyref').showModal());
for (const d of [ft, $('keyref')]) d.addEventListener('close', () => focusTerm());
for (const b of ft.querySelectorAll('.tabs button')) {
  b.addEventListener('click', () => {
    ftTab = b.dataset.tab;
    for (const x of ft.querySelectorAll('.tabs button')) x.classList.toggle('on', x === b);
    for (const p of ft.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== ftTab;
    if (ftTab === 'down') loadList();
  });
}
$('up-file').addEventListener('change', () => {
  const f = $('up-file').files[0];
  if (f && !$('up-dsn').value) {
    const base = f.name.replace(/\.[^.]*$/, '').toUpperCase().replace(/[^A-Z0-9#@$]/g, '').replace(/^[0-9]+/, '').slice(0, 8) || 'UPLOAD';
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    const lib = { cbl: 'COBOL', cob: 'COBOL', cpy: 'COPYLIB', jcl: 'JCL', txt: 'DATA', sql: 'SQL' }[ext];
    $('up-dsn').value = lib && lib !== 'DATA' && lib !== 'SQL' ? `${lib}(${base})` : `${lib || 'DATA'}.${base}`;
  }
});

function result(text, ok) {
  const r = $('ft-result');
  r.textContent = text;
  r.className = 'result ' + (ok ? 'ok' : 'bad');
}

$('ft-go').addEventListener('click', async () => {
  if (!term.sessionId || !term.scr?.user) { result('Log on first - transfers use your TSO userid.', false); return; }
  if (ftTab === 'up') {
    const file = $('up-file').files[0];
    const dsn = $('up-dsn').value.trim();
    if (!file || !dsn) { result('Choose a file and a host data set name.', false); return; }
    const q = new URLSearchParams({ dsn, mode: $('up-mode').value, recfm: $('up-recfm').value, lrecl: $('up-lrecl').value, replace: $('up-replace').checked ? '1' : '0' });
    const res = await fetch(`/api/files/upload?${q}`, { method: 'POST', headers: { 'X-Session': term.sessionId }, body: file });
    const text = await res.text();
    result(text, res.ok);
  } else {
    const dsn = $('down-dsn').value.trim();
    if (!dsn) { result('Type a data set name or pick one from the list.', false); return; }
    await download(dsn, $('down-mode').value);
  }
});

async function download(dsn, mode) {
  const q = new URLSearchParams({ dsn, mode });
  const res = await fetch(`/api/files/download?${q}`, { headers: { 'X-Session': term.sessionId } });
  if (!res.ok) { result(await res.text(), false); if (!ft.open) setOia('X  download failed: ' + dsn, true); return; }
  const blob = await res.blob();
  const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'download.txt';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  result(`IND$FILE: ${blob.size} bytes received as ${name}`, true);
}

async function loadList() {
  const box = $('down-list');
  box.textContent = 'Loading…';
  try {
    const list = await (await fetch('/api/files/list', { headers: { 'X-Session': term.sessionId } })).json();
    box.replaceChildren();
    for (const d of list) {
      if (d.dsorg === 'PO') {
        const det = document.createElement('details');
        const sum = document.createElement('summary');
        sum.innerHTML = `${d.dsn}<span class="meta">${d.recfm} ${d.lrecl || ''} · ${d.members.length} members</span>`;
        det.appendChild(sum);
        for (const m of d.members) {
          const a = document.createElement('a');
          a.href = '#';
          a.textContent = m;
          a.addEventListener('click', (e) => { e.preventDefault(); $('down-dsn').value = `'${d.dsn}(${m})'`; });
          det.appendChild(a);
        }
        box.appendChild(det);
      } else {
        const a = document.createElement('a');
        a.href = '#';
        a.style.paddingLeft = '8px';
        a.innerHTML = `${d.dsn}<span class="meta">${d.recfm} ${d.lrecl} · sequential</span>`;
        a.addEventListener('click', (e) => { e.preventDefault(); $('down-dsn').value = `'${d.dsn}'`; });
        box.appendChild(a);
      }
    }
    if (!list.length) box.textContent = 'No data sets.';
  } catch { box.textContent = 'Could not list data sets.'; }
}

// Small automation hook (used by scripts/screenshots.mjs and handy from the console):
//   await mf.aid('ENTER'); mf.at(5, 0); mf.type('S'); mf.find('PAYROLL'); mf.text()
window.mf = {
  text: () => Array.from({ length: term.rows }, (_, r) => term.chars.slice(r * term.cols, (r + 1) * term.cols).join('')).join('\n'),
  find(s) { const i = this.text().split('\n').findIndex((l) => l.includes(s)); return i < 0 ? null : { r: i, c: this.text().split('\n')[i].indexOf(s) }; },
  at(r, c) { term.cur = r * term.cols + c; placeCursor(); },
  home() { const f = term.fields.find((x) => !x.prot); if (f) term.cur = f.start; placeCursor(); },
  type(t) { for (const ch of t) typeChar(ch); render(); },
  eraseEof() { eraseEof(); render(); },
  aid: (a) => sendAid(a),
  get locked() { return term.locked; },
};

fetch('/api/info').then((r) => r.json()).then((i) => { if (i.ftpPort) $('ftp-port').textContent = i.ftpPort; }).catch(() => {});
connect();
focusTerm();
