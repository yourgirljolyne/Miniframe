// Take the README screenshots: start a fresh MiniFrame, drive the web terminal in headless
// Edge or Chrome through the DevTools protocol, and save PNGs to docs/screenshots/.
//   node scripts/screenshots.mjs            (set BROWSER=path\to\chrome.exe to choose a browser)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'docs', 'screenshots');
const PORT = 3399, FTP_PORT = 2199, DEBUG_PORT = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const c = [
    process.env.BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  const b = c.find((p) => fs.existsSync(p));
  if (!b) throw new Error('No Chrome or Edge found; set BROWSER=/path/to/browser');
  return b;
}

async function waitFor(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return r; } catch { /* not yet */ }
    await sleep(250);
  }
  throw new Error('timed out waiting for ' + url);
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && this.pending.has(d.id)) { this.pending.get(d.id)(d); this.pending.delete(d.id); } }; }
  static async open(url) { const ws = new WebSocket(url); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; }); return new Cdp(ws); }
  send(method, params = {}) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params })); return new Promise((r, j) => this.pending.set(id, (d) => (d.error ? j(new Error(method + ': ' + d.error.message)) : r(d.result)))); }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-shots-'));
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-browser-'));
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], { cwd: root, env: { ...process.env, PORT, FTP_PORT, DATA_DIR: dataDir }, stdio: 'ignore' });
let browser;

try {
  await waitFor(`http://127.0.0.1:${PORT}/api/info`);
  // Run some jobs first so SDSF has something to show.
  const auth = { Authorization: 'Basic ' + Buffer.from('USER01:x').toString('base64'), 'Content-Type': 'application/json' };
  for (const m of ['HELLO', 'PAYROLL', 'DB2RUN', 'CONDDEMO', 'SORTDEMO', 'ABEND', 'SQLBATCH']) {
    await fetch(`http://127.0.0.1:${PORT}/zosmf/restjobs/jobs`, { method: 'PUT', headers: auth, body: JSON.stringify({ file: `//'USER01.JCL(${m})'` }) });
  }
  await sleep(6000);

  browser = spawn(findBrowser(), ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profileDir}`, '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--window-size=1400,1000', 'about:blank'], { stdio: 'ignore' });
  await waitFor(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const cdp = await Cdp.open(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 960, deviceScaleFactor: 1.5, mobile: false });

  const settle = async () => { for (let i = 0; i < 50 && await cdp.eval('window.mf?.locked !== false'); i++) await sleep(100); await sleep(250); };
  const aid = async (a = 'ENTER') => { await cdp.eval(`mf.aid(${JSON.stringify(a)})`); await settle(); };
  const cmd = async (text, a = 'ENTER') => { await cdp.eval(`(mf.home(), mf.eraseEof(), mf.type(${JSON.stringify(text)}))`); await aid(a); };
  const lineCmd = async (needle, col, text) => {
    const pos = await cdp.eval(`mf.find(${JSON.stringify(needle)})`);
    if (!pos) throw new Error(`"${needle}" not on screen:\n` + await cdp.eval('mf.text()'));
    await cdp.eval(`(mf.at(${pos.r}, ${col}), mf.type(${JSON.stringify(text)}))`);
    await aid();
  };
  const shot = async (name, theme) => {
    if (theme) { await cdp.eval(`(document.getElementById('theme').value=${JSON.stringify(theme)}, document.getElementById('theme').dispatchEvent(new Event('change')))`); await sleep(200); }
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(data, 'base64'));
    console.log('saved', name);
  };

  fs.mkdirSync(outDir, { recursive: true });
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
  await sleep(1500);
  await settle();
  await cdp.eval("(mf.home(), mf.type('USER01'))");
  await shot('01-logon');
  await aid();
  await shot('02-logon-notify');
  await aid();
  await shot('03-primary-menu');

  // Editor with COBOL highlighting
  await cmd('=2');
  await cdp.eval("(mf.home(), mf.at(mf.find('Group').r, 17), mf.eraseEof(), mf.type('COBOL'), mf.at(mf.find('Member').r, 17), mf.eraseEof(), mf.type('PAYROLL'))");
  await aid();
  await cmd('L 96');
  await shot('04-edit-cobol');
  await cmd('can');

  // JCL in the editor
  await cmd('=2');
  await cdp.eval("(mf.at(mf.find('Group').r, 17), mf.eraseEof(), mf.type('JCL'), mf.at(mf.find('Member').r, 17), mf.eraseEof(), mf.type('PAYROLL'))");
  await aid();
  await shot('05-edit-jcl');
  await cmd('can');

  // DSLIST
  await cmd('=3.4');
  await aid();
  await lineCmd('USER01.JCL', 0, 'E');
  await shot('06-member-list');
  await aid('PF3');
  await aid('PF11');
  await aid('PF11');
  await shot('07-dslist-attrib');

  // SDSF
  await cmd('=S.ST');
  await shot('08-sdsf-status');
  await lineCmd('USER01P', 1, '?');
  await shot('09-sdsf-datasets');
  await lineCmd('RPTFILE', 1, 'S');
  await shot('10-sdsf-payroll-report');
  await aid('PF3'); await aid('PF3');
  await lineCmd('USER01X', 1, 'S');
  await cmd('f CEE3207S');
  await shot('11-sdsf-abend-s0c7');
  await aid('PF3');

  // SQL
  await cmd('=D');
  await shot('12-sql-input');
  await aid();
  await shot('13-sql-output');
  await aid('PF3');

  // Foreground compile, then themes
  await cmd('=4');
  await aid();
  await cmd('f "PROGRAM OUTPUT"');
  await shot('14-foreground-compile', 'ispf');
  await aid('PF3');
  await cmd('=6');
  await cmd('listds jcl members');
  await shot('15-tso-command', 'amber');
  await aid();
  await cmd('=s.log');
  await aid('PF7');
  await shot('16-syslog', 'classic');
  await cdp.eval("document.getElementById('btn-ft').click()");
  await sleep(300);
  await cdp.eval("document.querySelector('[data-tab=down]').click()");
  await sleep(600);
  await cdp.eval("document.querySelector('#down-list details')?.setAttribute('open', '')");
  await shot('17-file-transfer');
  cdp.ws.close();
} finally {
  browser?.kill();
  server.kill();
  await sleep(500);
  for (const d of [dataDir, profileDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* browser may still hold files */ } }
}
