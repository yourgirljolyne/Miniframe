import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { tempSystem } from './ispf-harness.js';
import { SessionManager } from '../src/ispf/session.js';
import { createHandler } from '../src/net/http.js';
import { createFtpServer } from '../src/net/ftpd.js';

let env, sessions, web, ftp, base, ftpPort;
before(async () => {
  env = tempSystem();
  sessions = new SessionManager(env.sys);
  web = http.createServer(createHandler({ sys: env.sys, sessions, ftpPort: 0 }));
  ftp = createFtpServer(env.sys);
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  await new Promise((r) => ftp.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${web.address().port}`;
  ftpPort = ftp.address().port;
});
after(() => { web.close(); ftp.close(); sessions.close(); env.cleanup(); });

const auth = { Authorization: 'Basic ' + Buffer.from('user02:x').toString('base64') };

// ------------------------------------------------------------------ a tiny FTP client
class Ftp {
  async connect() {
    this.sock = net.connect(ftpPort, '127.0.0.1');
    this.sock.setEncoding('utf8');
    this.buf = '';
    this.waiters = [];
    this.sock.on('data', (d) => { this.buf += d; this.pump(); });
    return this.reply();
  }
  pump() {
    for (;;) {
      const m = /^(\d{3}) .*\r\n/m.exec(this.buf);
      if (!m || !this.waiters.length) return;
      const end = m.index + m[0].length;
      const text = this.buf.slice(0, end);
      this.buf = this.buf.slice(end);
      this.waiters.shift()({ code: Number(m[1]), text });
    }
  }
  reply() { return new Promise((r) => { this.waiters.push(r); this.pump(); }); }
  async cmd(line) { this.sock.write(line + '\r\n'); return this.reply(); }
  async pasv() {
    const r = await this.cmd('EPSV');
    const port = Number(/\|\|\|(\d+)\|/.exec(r.text)[1]);
    return net.connect(port, '127.0.0.1');
  }
  async retr(line) {
    const d = await this.pasv();
    const chunks = [];
    d.on('data', (c) => chunks.push(c));
    const done = new Promise((r) => d.on('end', r));
    const first = await this.cmd(line);
    if (first.code >= 400) { d.destroy(); return { first }; }
    await done;
    const last = await this.reply();
    return { first, last, data: Buffer.concat(chunks).toString('utf8') };
  }
  async stor(line, data) {
    const d = await this.pasv();
    await new Promise((r) => d.on('connect', r));
    const first = this.cmd(line);
    d.end(data);
    const f = await first;
    const last = await this.reply();
    return { first: f, last };
  }
}

test('FTP: logon, MVS listings, put and get a member', async () => {
  const f = new Ftp();
  assert.equal((await f.connect()).code, 220);
  assert.equal((await f.cmd('USER user03')).code, 331);
  assert.equal((await f.cmd('PASS anything')).code, 230);
  assert.match((await f.cmd('SYST')).text, /MVS/);
  const ls = await f.retr('LIST');
  assert.match(ls.data, /Dsorg Dsname/);
  assert.match(ls.data, /PO\s+COBOL/);
  assert.match((await f.cmd('CWD COBOL')).text, /partitioned data set/);
  const mem = await f.retr('LIST');
  assert.match(mem.data, /Name\s+VV\.MM/);
  assert.match(mem.data, /PAYROLL/);
  const put = await f.stor('STOR newprog.cbl', '       IDENTIFICATION DIVISION.\r\r\n       PROGRAM-ID. NEWPROG.\r\n');
  assert.equal(put.last.code, 250);
  assert.deepEqual(env.sys.catalog.read('USER03.COBOL', 'NEWPROG'), ['       IDENTIFICATION DIVISION.', '       PROGRAM-ID. NEWPROG.']);
  const get = await f.retr('RETR HELLO');
  assert.match(get.data, /PROGRAM-ID\. HELLO\./);
  await f.cmd('QUIT');
});

test('FTP: JES mode submits a job and returns its output', async () => {
  const f = new Ftp();
  await f.connect();
  await f.cmd('USER user03');
  await f.cmd('PASS x');
  assert.equal((await f.cmd('SITE FILETYPE=JES')).code, 200);
  const r = await f.stor('STOR job.jcl', "//USER03J JOB (A),'FTP',CLASS=A\r\n//S1 EXEC PGM=IEFBR14\r\n");
  const id = /known to JES as (JOB\d+)/.exec(r.last.text)[1];
  await new Promise((res) => setTimeout(res, 900));
  const ls = await f.retr('LIST');
  assert.match(ls.data, new RegExp(`USER03J\\s+${id}\\s+USER03\\s+OUTPUT`));
  const out = await f.retr(`RETR ${id}`);
  assert.match(out.data, /\$HASP395 USER03J\s+ENDED/);
  await f.cmd('QUIT');
});

test('REST: list, write and read data sets', async () => {
  let r = await fetch(`${base}/zosmf/restfiles/ds?dslevel=USER02`, { headers: auth });
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.ok(list.items.some((i) => i.dsname === 'USER02.JCL'));
  r = await fetch(`${base}/zosmf/restfiles/ds/USER02.JCL(NOTE)`, { method: 'PUT', headers: auth, body: 'HELLO FROM REST\n' });
  assert.equal(r.status, 204);
  r = await fetch(`${base}/zosmf/restfiles/ds/USER02.JCL(NOTE)`, { headers: auth });
  assert.equal(await r.text(), 'HELLO FROM REST\n');
  r = await fetch(`${base}/zosmf/restfiles/ds/USER02.JCL/member`, { headers: auth });
  assert.ok((await r.json()).items.some((m) => m.member === 'NOTE'));
});

test('REST: submit a job and read its spool', async () => {
  let r = await fetch(`${base}/zosmf/restjobs/jobs`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'text/plain' }, body: "//USER02R JOB (A),'REST',CLASS=A\n//S1 EXEC PGM=IEFBR14\n" });
  assert.equal(r.status, 201);
  const job = await r.json();
  await new Promise((res) => setTimeout(res, 900));
  r = await fetch(`${base}/zosmf/restjobs/jobs/${job.jobname}/${job.jobid}`, { headers: auth });
  assert.equal((await r.json()).retcode, 'CC 0000');
  r = await fetch(`${base}/zosmf/restjobs/jobs/${job.jobname}/${job.jobid}/files`, { headers: auth });
  const files = await r.json();
  assert.equal(files[0].ddname, 'JESMSGLG');
  r = await fetch(`${base}${files[0]['records-url']}`, { headers: auth });
  assert.match(await r.text(), /\$HASP395 USER02R\s+ENDED - RC=0000/);
});

test('HTTP: terminal session round trip and auth required for files', async () => {
  let r = await fetch(`${base}/api/session`, { method: 'POST', body: '{}' });
  const scr = await r.json();
  assert.ok(scr.fields.some((f) => f.text.includes('TSO/E LOGON')));
  const userField = scr.fields.find((f) => !f.prot);
  r = await fetch(`${base}/api/session/${scr.session}/aid`, { method: 'POST', body: JSON.stringify({ aid: 'ENTER', fields: { [userField.id]: 'user04' }, seq: scr.seq }) });
  const next = await r.json();
  assert.ok(next.fields.some((f) => f.text.includes('LOGON IN PROGRESS')));
  r = await fetch(`${base}/api/files/list`);
  assert.equal(r.status, 401);
  r = await fetch(`${base}/api/files/download?dsn=JCL(HELLO)`, { headers: { 'X-Session': scr.session } });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /USER04H JOB/);
  r = await fetch(`${base}/../package.json`);
  assert.notEqual(r.status, 200);
});
