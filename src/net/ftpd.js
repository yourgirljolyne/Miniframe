// An FTP server with z/OS-style behaviour: MVS data set listings, PDS member lists,
// SITE RECFM/LRECL, and JES mode (SITE FILETYPE=JES) to submit jobs and fetch output.
import net from 'node:net';
import { validDsn, validMember, dsnPattern, SYSNAME, VOLSER } from '../util.js';
import { CatalogError } from '../storage/catalog.js';
import { store, fetchData } from './transfer.js';

const USERID = /^[A-Z#@$][A-Z0-9#@$]{0,6}$/;
const ymd = (iso) => (iso ? iso.slice(0, 10).replace(/-/g, '/') : '          ');
const hm = (iso) => (iso ? new Date(iso).toTimeString().slice(0, 5) : '     ');

export function createFtpServer(sys, { host = '127.0.0.1', log = () => {} } = {}) {
  const server = net.createServer((sock) => new FtpSession(sys, sock, { host, log }));
  return server;
}

class FtpSession {
  constructor(sys, sock, { host, log }) {
    this.sys = sys;
    this.sock = sock;
    this.host = host;
    this.log = log;
    this.user = null;
    this.pendingUser = null;
    this.cwd = '';           // data set name prefix ending in '.', or a PDS name
    this.pds = false;
    this.type = 'A';
    this.filetype = 'SEQ';
    this.site = { recfm: 'FB', lrecl: 80 };
    this.dataServer = null;
    this.dataSock = null;
    this.active = null;
    this.rnfr = null;
    this.buf = '';
    sock.setEncoding('utf8');
    sock.setTimeout(15 * 60 * 1000, () => { this.reply(421, 'Idle timeout - closing control connection.'); sock.end(); });
    sock.on('data', (d) => this.onData(d));
    sock.on('error', () => {});
    sock.on('close', () => this.closeData());
    this.reply(220, [`MiniFrame FTP server on ${SYSNAME} ready.`, 'User name is your TSO userid; the password is not checked.']);
    this.queue = Promise.resolve();
  }

  reply(code, text) {
    const lines = Array.isArray(text) ? text : [text];
    let out = '';
    lines.forEach((l, i) => { out += `${code}${i === lines.length - 1 ? ' ' : '-'}${l}\r\n`; });
    if (!this.sock.destroyed) this.sock.write(out);
  }

  onData(d) {
    this.buf += d;
    if (this.buf.length > 8192) { this.reply(500, 'Command line too long.'); this.buf = ''; return; }
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      // commands run one after another so data transfers keep their order
      this.queue = this.queue.then(() => this.command(line)).catch((e) => { this.log('ftp error', e); this.reply(451, 'Requested action aborted: local error in processing.'); });
    }
  }

  // ------------------------------------------------------------------ naming
  /** Resolve a name the way z/OS FTP does: 'quoted' is absolute, else relative to the working directory. */
  resolve(arg) {
    let a = String(arg || '').trim();
    if (!a) return null;
    const quoted = /^'.*'$/.test(a);
    if (quoted) a = a.slice(1, -1);
    a = a.toUpperCase();
    let m = /^([^()]+)\(([^()]+)\)$/.exec(a);
    if (quoted || !this.cwd) {
      if (m) return { dsn: m[1], member: m[2] };
      return { dsn: a, member: null };
    }
    if (this.pds) {
      if (m) return { dsn: m[1].includes('.') ? m[1] : this.cwd, member: m[2] };
      // PC-style names: HELLO.CBL -> member HELLO
      const mem = a.replace(/\..*$/, '');
      return { dsn: this.cwd, member: mem };
    }
    if (m) return { dsn: this.cwd + m[1], member: m[2] };
    return { dsn: this.cwd + a, member: null };
  }

  pwdText() {
    if (this.pds) return `"'${this.cwd}'" partitioned data set is working directory.`;
    return `"'${this.cwd}'" is working directory.`;
  }

  // ------------------------------------------------------------------ data connections
  closeData() {
    try { this.dataServer?.close(); } catch { /* ignore */ }
    try { this.dataSock?.destroy(); } catch { /* ignore */ }
    this.dataServer = null;
    this.dataSock = null;
  }

  passive(extended) {
    this.closeData();
    this.active = null;
    return new Promise((resolve) => {
      const srv = net.createServer();
      this.dataServer = srv;
      this.dataReady = new Promise((res) => {
        srv.once('connection', (s) => {
          if (s.remoteAddress !== this.sock.remoteAddress) { s.destroy(); return; }
          this.dataSock = s;
          srv.close();
          res(s);
        });
      });
      srv.listen(0, this.sock.localAddress, () => {
        const port = srv.address().port;
        if (extended) this.reply(229, `Entering Extended Passive Mode (|||${port}|)`);
        else {
          let ip = this.sock.localAddress.replace(/^::ffff:/, '');
          if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) ip = '127.0.0.1';
          this.reply(227, `Entering Passive Mode (${ip.replace(/\./g, ',')},${port >> 8},${port & 255})`);
        }
        resolve();
      });
    });
  }

  async openData() {
    if (this.active) {
      const { ip, port } = this.active;
      this.active = null;
      return new Promise((resolve, reject) => {
        const s = net.connect(port, ip, () => resolve(s));
        s.once('error', reject);
      });
    }
    if (!this.dataReady) return null;
    const t = new Promise((r) => setTimeout(() => r(null), 10000));
    const s = await Promise.race([this.dataReady, t]);
    this.dataReady = null;
    return s;
  }

  async sendData(buf, what) {
    this.reply(125, `Sending data set ${what}`);
    const s = await this.openData();
    if (!s) { this.reply(425, 'Use PASV or PORT first.'); return; }
    await new Promise((res) => s.end(buf, res));
    this.closeData();
    this.reply(250, 'Transfer completed successfully.');
  }

  async receiveData() {
    const s = await this.openData();
    if (!s) return null;
    return new Promise((res, rej) => {
      const chunks = [];
      let size = 0;
      s.on('data', (c) => { size += c.length; if (size > 32 * 1024 * 1024) { s.destroy(); rej(new Error('too big')); } else chunks.push(c); });
      s.on('end', () => { this.closeData(); res(Buffer.concat(chunks)); });
      s.on('error', rej);
    });
  }

  // ------------------------------------------------------------------ listings
  listing(arg, namesOnly) {
    const cat = this.sys.catalog;
    if (this.filetype === 'JES') {
      const jobs = this.sys.jes.list({ owner: this.user });
      if (namesOnly) return jobs.map((j) => j.id);
      return ['JOBNAME  JOBID    OWNER    STATUS CLASS', ...jobs.map((j) => `${j.name.padEnd(8)} ${j.id.padEnd(8)} ${j.owner.padEnd(8)} ${j.status.padEnd(6)} ${j.cls}        ${j.status === 'OUTPUT' ? (j.maxcc.replace(/^CC /, 'RC=') + ` ${(j.spool || []).length} spool files`) : ''}`)];
    }
    const a = String(arg || '').replace(/^-\S+\s*/, '').trim();
    if (this.pds && !/^'/.test(a)) {
      const pat = (a || '*').toUpperCase().replace(/\..*$/, '');
      const re = new RegExp('^' + pat.replace(/\*/g, '.*').replace(/%/g, '.') + '$');
      const mems = cat.members(this.cwd).filter((m) => re.test(m.name));
      if (namesOnly) return mems.map((m) => m.name);
      return [' Name     VV.MM   Created       Changed      Size  Init   Mod   Id', ...mems.map((m) =>
        ` ${m.name.padEnd(8)}  ${String(m.vv).padStart(2, '0')}.${String(m.mm).padStart(2, '0')} ${ymd(m.created)} ${ymd(m.changed)} ${hm(m.changed)} ${String(m.size).padStart(5)} ${String(m.init).padStart(5)} ${String(m.mm).padStart(5)} ${(m.user || '').padEnd(7)}`)];
    }
    let pattern;
    if (/^'/.test(a)) pattern = a.replace(/'/g, '');
    else pattern = this.cwd + (a || '*');
    if (!/[*%]/.test(pattern)) pattern += pattern.endsWith('.') ? '**' : '';
    pattern = pattern.replace(/\.$/, '.**');
    const match = dsnPattern(pattern.toUpperCase());
    const items = Object.values(cat.entries).filter((e) => !e.temp && match(e.dsn)).sort((x, y) => x.dsn.localeCompare(y.dsn));
    const rel = (dsn) => (!/^'/.test(a) && this.cwd && dsn.startsWith(this.cwd) ? dsn.slice(this.cwd.length) : `'${dsn}'`);
    if (namesOnly) return items.map((e) => rel(e.dsn));
    return ['Volume Unit    Referred Ext Used Recfm Lrecl BlkSz Dsorg Dsname', ...items.map((e) => {
      const u = cat.usage(e.dsn);
      return `${(e.volser || VOLSER).padEnd(6)} 3390   ${ymd(e.referred || e.changed)}  1 ${String(u.alloc).padStart(4)}  ${e.recfm.padEnd(4)} ${String(e.lrecl).padStart(5)} ${String(e.blksize).padStart(5)}  ${e.dsorg.padEnd(4)} ${rel(e.dsn)}`;
    })];
  }

  // ------------------------------------------------------------------ commands
  async command(line) {
    const m = /^(\S+)\s?(.*)$/.exec(line.trim());
    if (!m) return;
    const verb = m[1].toUpperCase();
    const arg = m[2];
    this.log(`ftp ${this.user || '-'} ${verb === 'PASS' ? 'PASS ****' : line}`);
    const open = ['USER', 'PASS', 'QUIT', 'FEAT', 'SYST', 'NOOP', 'HELP', 'OPTS', 'AUTH'];
    if (!this.user && !open.includes(verb)) { this.reply(530, 'Not logged in. Send USER and PASS first.'); return; }
    const cat = this.sys.catalog;
    try {
      switch (verb) {
        case 'AUTH': this.reply(534, 'TLS is not available on this server.'); return;
        case 'USER': {
          const u = arg.trim().toUpperCase();
          if (!USERID.test(u)) { this.reply(530, 'Userid must be 1-7 characters, starting with a letter.'); return; }
          this.pendingUser = u;
          this.reply(331, 'Send password please.');
          return;
        }
        case 'PASS':
          if (!this.pendingUser) { this.reply(503, 'Send USER first.'); return; }
          this.user = this.pendingUser;
          this.sys.ensureUser(this.user);
          this.cwd = this.user + '.';
          this.pds = false;
          this.sys.jes.log(`EZY2702I FTP USER ${this.user} LOGGED ON FROM ${this.sock.remoteAddress}`, 'FTPD');
          this.reply(230, `${this.user} is logged on.  Working directory is "${this.cwd}".`);
          return;
        case 'SYST': this.reply(215, `MVS is the operating system of this server. FTP Server is running on MiniFrame ${SYSNAME}.`); return;
        case 'FEAT': this.reply(211, ['Extensions supported:', ' EPSV', ' PASV', ' SIZE', ' UTF8', 'End']); return;
        case 'OPTS': this.reply(200, 'OPTS command accepted.'); return;
        case 'NOOP': this.reply(200, 'NOOP OK.'); return;
        case 'HELP': this.reply(214, ['Commands: USER PASS CWD CDUP PWD LIST NLST RETR STOR APPE DELE RNFR RNTO MKD RMD', 'SITE (FILETYPE=SEQ|JES RECFM= LRECL= BLKSIZE=) TYPE PASV EPSV PORT SIZE SYST NOOP QUIT', 'HELP OK.']); return;
        case 'QUIT': this.reply(221, 'Quit command received. Goodbye.'); this.sock.end(); return;
        case 'PWD': case 'XPWD': this.reply(257, this.pwdText()); return;
        case 'TYPE': {
          const t = arg.trim().toUpperCase()[0];
          if (t === 'A' || t === 'I' || t === 'L') { this.type = t === 'A' ? 'A' : 'I'; this.reply(200, `Representation type is ${this.type === 'A' ? 'Ascii NonPrint' : 'Image'}`); }
          else this.reply(504, 'Type not supported.');
          return;
        }
        case 'MODE': this.reply(arg.trim().toUpperCase() === 'S' ? 200 : 504, arg.trim().toUpperCase() === 'S' ? 'Data transfer mode is Stream.' : 'Only stream mode is supported.'); return;
        case 'STRU': this.reply(arg.trim().toUpperCase() === 'F' ? 200 : 504, 'Data structure is File.'); return;
        case 'PASV': await this.passive(false); return;
        case 'EPSV': await this.passive(true); return;
        case 'PORT': {
          const n = arg.split(',').map(Number);
          if (n.length !== 6 || n.some((x) => !(x >= 0 && x <= 255))) { this.reply(501, 'Syntax error in PORT.'); return; }
          const ip = n.slice(0, 4).join('.');
          if (ip !== this.sock.remoteAddress.replace(/^::ffff:/, '')) { this.reply(504, 'PORT must name your own address.'); return; }
          this.closeData();
          this.active = { ip, port: n[4] * 256 + n[5] };
          this.reply(200, 'Port request OK.');
          return;
        }
        case 'SITE': {
          const msgs = [];
          for (const tok of arg.trim().split(/\s+/)) {
            const [k, v = ''] = tok.toUpperCase().split('=');
            if (k === 'FILETYPE' || k === 'FILE') {
              if (v === 'JES' || v === 'SEQ') { this.filetype = v; msgs.push(`FILETYPE=${v}`); } else { this.reply(501, 'FILETYPE must be SEQ or JES.'); return; }
            } else if (k === 'RECFM') { if (!/^(F|FB|V|VB|U|FBA|VBA)$/.test(v)) { this.reply(501, 'RECFM must be F, FB, V, VB or U.'); return; } this.site.recfm = v; }
            else if (k === 'LRECL') { const n = Number(v); if (!(n > 0 && n <= 32760)) { this.reply(501, 'Bad LRECL.'); return; } this.site.lrecl = n; }
          }
          this.reply(200, `SITE command was accepted${msgs.length ? ' - ' + msgs.join(' ') : ''}`);
          return;
        }
        case 'CWD': case 'XCWD': return this.cwdTo(arg);
        case 'CDUP': case 'XCUP': return this.cwdTo('..');
        case 'LIST': case 'NLST': {
          let lines;
          try { lines = this.listing(arg, verb === 'NLST'); }
          catch (e) { this.reply(550, e.message); return; }
          if (lines.length <= (verb === 'LIST' ? 1 : 0)) { this.reply(550, this.filetype === 'JES' ? 'No jobs found.' : 'No data sets found.'); return; }
          await this.sendData(Buffer.from(lines.join('\r\n') + '\r\n'), 'list');
          return;
        }
        case 'SIZE': {
          if (this.filetype === 'JES') { this.reply(550, 'SIZE is not available in JES mode.'); return; }
          const n = this.resolve(arg);
          const { data } = fetchData(cat, n, this.type === 'A' ? 'text' : 'binary');
          this.reply(213, String(data.length));
          return;
        }
        case 'RETR': return this.retr(arg);
        case 'STOR': case 'APPE': return this.stor(arg, verb === 'APPE');
        case 'DELE': {
          if (this.filetype === 'JES') {
            const id = arg.trim().toUpperCase();
            if (!this.sys.jes.get(id)) { this.reply(550, `${id} not found.`); return; }
            this.sys.jes.purge(id);
            this.reply(250, `Cancel successful - ${id} purged.`);
            return;
          }
          const n = this.resolve(arg);
          if (n.member) cat.deleteMember(n.dsn, n.member); else cat.delete(n.dsn);
          this.reply(250, `${n.member ? `${n.dsn}(${n.member})` : `'${n.dsn}'`} deleted.`);
          return;
        }
        case 'RMD': case 'XRMD': {
          const n = this.resolve(arg);
          cat.delete(n.dsn);
          this.reply(250, `'${n.dsn}' deleted.`);
          return;
        }
        case 'MKD': case 'XMKD': {
          const n = this.resolve(arg);
          cat.allocate(n.dsn, { dsorg: 'PO', recfm: this.site.recfm, lrecl: this.site.lrecl, owner: this.user });
          this.reply(257, `"'${n.dsn}'" created.`);
          return;
        }
        case 'RNFR': {
          const n = this.resolve(arg);
          if (n.member ? !cat.hasMember(n.dsn, n.member) : !cat.exists(n.dsn)) { this.reply(550, 'Not found.'); return; }
          this.rnfr = n;
          this.reply(350, 'RNFR accepted. Please supply the RNTO command.');
          return;
        }
        case 'RNTO': {
          if (!this.rnfr) { this.reply(503, 'Send RNFR first.'); return; }
          const from = this.rnfr; this.rnfr = null;
          const to = this.resolve(arg);
          if (from.member) cat.renameMember(from.dsn, from.member, to.member || to.dsn.split('.').pop());
          else cat.rename(from.dsn, to.dsn);
          this.reply(250, 'Rename successful.');
          return;
        }
        default:
          this.reply(502, `Command ${verb} not implemented.`);
      }
    } catch (e) {
      if (e instanceof CatalogError) this.reply(550, e.message);
      else throw e;
    }
  }

  cwdTo(arg) {
    let a = String(arg || '').trim();
    const cat = this.sys.catalog;
    if (a === '..' || a === '../') {
      if (this.pds) { this.pds = false; this.cwd = this.cwd.split('.').slice(0, -1).join('.') + '.'; }
      else { const q = this.cwd.replace(/\.$/, '').split('.'); q.pop(); this.cwd = q.length ? q.join('.') + '.' : ''; }
      if (this.cwd === '.') this.cwd = '';
      this.reply(250, `"${this.cwd}" is the working directory name prefix.`);
      return;
    }
    let target;
    if (/^'.*'$/.test(a)) target = a.slice(1, -1).toUpperCase();
    else if (a.startsWith('/')) target = a.replace(/^\/+/, '').replace(/\//g, '.').toUpperCase();
    else {
      if (this.pds) { this.reply(550, 'Cannot change below a partitioned data set.'); return; }
      target = (this.cwd + a).toUpperCase();
    }
    target = target.replace(/\.+$/, '');
    if (!target) { this.cwd = ''; this.pds = false; this.reply(250, '"" is the working directory name prefix.'); return; }
    if (!target.split('.').every((q) => /^[A-Z#@$][A-Z0-9#@$-]{0,7}$/.test(q))) { this.reply(501, 'Invalid data set name prefix.'); return; }
    const e = cat.get(target);
    if (e && e.dsorg === 'PO') { this.cwd = target; this.pds = true; this.reply(250, `The working directory "${target}" is a partitioned data set`); return; }
    if (e) { this.reply(550, `${target} is a sequential data set; it cannot be the working directory.`); return; }
    this.cwd = target + '.';
    this.pds = false;
    this.reply(250, `"${this.cwd}" is the working directory name prefix.`);
  }

  async retr(arg) {
    const mode = this.type === 'A' ? 'text' : 'binary';
    if (this.filetype === 'JES') {
      const m = /^(JOB\d{5})(?:\.(\d+))?$/i.exec(arg.trim().replace(/^'|'$/g, ''));
      const job = m && this.sys.jes.get(m[1].toUpperCase());
      if (!job || job.owner !== this.user) { this.reply(550, `${arg.trim()} not found or not yours. LIST shows your jobs.`); return; }
      if (job.status !== 'OUTPUT') { this.reply(550, `${job.id} is still ${job.status}. Try again in a moment.`); return; }
      const files = m[2] ? job.spool.filter((d) => d.id === Number(m[2])) : job.spool;
      if (!files.length) { this.reply(550, 'No such spool file.'); return; }
      const lines = [];
      for (const d of files) lines.push(...d.lines, ...(m[2] ? [] : [' !! END OF JES SPOOL FILE !!']));
      await this.sendData(Buffer.from(lines.join('\r\n') + '\r\n', 'utf8'), job.id);
      return;
    }
    const n = this.resolve(arg);
    if (!n || !validDsn(n.dsn) || (n.member && !validMember(n.member))) { this.reply(501, 'Invalid data set name.'); return; }
    const { data } = fetchData(this.sys.catalog, n, mode);
    await this.sendData(data, n.member ? `${n.dsn}(${n.member})` : n.dsn);
  }

  async stor(arg, append) {
    const mode = this.type === 'A' ? 'text' : 'binary';
    if (this.filetype === 'JES') {
      this.reply(125, 'Sending Job to JES internal reader FIXrecfm 80');
      const buf = await this.receiveData();
      if (!buf) { this.reply(425, 'Use PASV or PORT first.'); return; }
      const recs = buf.toString('utf8').replace(/\r/g, '').split('\n');
      if (recs[recs.length - 1] === '') recs.pop();
      const job = this.sys.jes.submit(recs, this.user, { source: 'INTRDR' });
      this.reply(250, [`It is known to JES as ${job.id}`, 'Transfer completed successfully.']);
      return;
    }
    const n = this.resolve(arg);
    if (!n || !validDsn(n.dsn) || (n.member && !validMember(n.member))) { this.reply(501, 'Invalid data set name. Names are qualifiers of 1-8 characters.'); return; }
    this.reply(125, `Storing data set ${n.member ? `${n.dsn}(${n.member})` : n.dsn}`);
    const buf = await this.receiveData();
    if (!buf) { this.reply(425, 'Use PASV or PORT first.'); return; }
    let data = buf;
    if (append) {
      try { data = Buffer.concat([fetchData(this.sys.catalog, n, mode).data, buf]); } catch { /* new data set */ }
    }
    const r = store(this.sys.catalog, n, data, { mode, recfm: this.site.recfm, lrecl: this.site.lrecl, user: this.user });
    this.reply(250, r.truncated ? [`${r.truncated} record(s) were truncated to LRECL ${r.entry.lrecl}.`, 'Transfer completed (data was truncated).'] : 'Transfer completed successfully.');
  }
}
