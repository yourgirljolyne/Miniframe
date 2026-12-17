// TSO/E command processor (subset). Used by ISPF option 6 and by IKJEFT01 in batch.
import { tsoName, parseDsn, validDsn, hhmmss, pad, VOLSER, Abend } from '../util.js';
import { CatalogError } from '../storage/catalog.js';
import { fromRecords } from '../cobol/compiler.js';
import { CobolProgram } from '../cobol/runtime.js';

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

/** Split a TSO command line into tokens; KEYWORD(value) stays one token. */
export function tsoTokens(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === ' ' || s[i] === ',') { i++; continue; }
    let j = i, depth = 0, q = false;
    while (j < s.length) {
      const c = s[j];
      if (c === "'") q = !q;
      else if (!q && c === '(') depth++;
      else if (!q && c === ')') depth--;
      else if (!q && depth === 0 && (c === ' ' || c === ',')) break;
      j++;
    }
    toks.push(s.slice(i, j));
    i = j;
  }
  return toks;
}

function kw(toks, ...names) {
  for (const t of toks) {
    const m = /^([A-Z]+)\((.*)\)$/is.exec(t);
    if (m && names.includes(m[1].toUpperCase())) return m[2];
  }
  return null;
}
const has = (toks, ...w) => toks.some((t) => w.includes(t.toUpperCase()));

export const TSO_HELP = [
  'ALLOCATE  DA(dsn) NEW|SHR|OLD|MOD [FI(dd)] [DSORG(PO|PS)] [RECFM(F B)] [LRECL(n)] [DIR(n)] [LIKE(dsn)]',
  'CALL      dsn(member) [\'parm\']      - run a load module in the foreground',
  'CANCEL    jobname(jobid) [PURGE]',
  'DELETE    dsn | dsn(member)',
  'FREE      FI(dd) | ALL',
  'HELP      [command]',
  'LISTALC   - list current allocations',
  'LISTCAT   [LEVEL(hlq)] [ENTRIES(dsn)]',
  'LISTDS    dsn [MEMBERS]',
  'OUTPUT    jobname(jobid)               - show job output',
  'PROFILE   [PREFIX(hlq) | NOPREFIX]',
  'RENAME    old new',
  'SEND      \'text\' USER(userid)',
  'STATUS    [jobname]',
  'SUBMIT    dsn | dsn(member)',
  'TIME',
  'Dataset names without quotes get your TSO prefix; put names in quotes to fully qualify.',
];

export class TsoSession {
  constructor(sys, user, opts = {}) {
    this.sys = sys;
    this.user = user;
    this.prefix = opts.prefix === undefined ? user : opts.prefix;
    this.alloc = new Map();
    this.started = opts.started || new Date();
  }

  name(text) { return tsoName(text, this.prefix); }

  /** Run one command line. Returns { lines, rc }. */
  run(line) {
    const cmdLine = line.trim();
    if (!cmdLine) return { lines: [], rc: 0 };
    const toks = tsoTokens(cmdLine);
    const verb = toks[0].toUpperCase();
    const args = toks.slice(1);
    const out = [];
    let rc = 0;
    try {
      switch (verb) {
        case 'TIME': {
          const d = new Date();
          const h = d.getHours() % 12 || 12;
          const sess = Math.floor((d - this.started) / 1000);
          out.push(`IKJ56650I TIME-${String(h).padStart(2, '0')}:${hhmmss(d, ':').slice(3)} ${d.getHours() < 12 ? 'AM' : 'PM'}. CPU-00:00:01 SERVICE-${String(1000 + sess * 7)} SESSION-${String(Math.floor(sess / 3600)).padStart(2, '0')}:${String(Math.floor(sess / 60) % 60).padStart(2, '0')}:${String(sess % 60).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getDate()},${d.getFullYear()}`);
          break;
        }
        case 'LISTCAT': case 'LISTC': {
          const lvl = kw(args, 'LEVEL', 'LVL', 'L');
          const ent = kw(args, 'ENTRIES', 'ENTRY', 'ENT');
          let list;
          if (ent) {
            const n = this.name(ent);
            list = this.sys.catalog.exists(n.dsn) ? [this.sys.catalog.get(n.dsn)] : [];
            if (!list.length) { out.push(`IKJ58503I DATA SET ${n.dsn} NOT IN CATALOG`); rc = 4; break; }
          } else list = this.sys.catalog.list(lvl ? parseDsn(lvl).dsn : (this.prefix || this.user));
          out.push('IN CATALOG:CATALOG.MASTER.MF01');
          for (const e of list) out.push(e.dsn);
          break;
        }
        case 'LISTDS': case 'LISTD': {
          if (!args[0]) { out.push('IKJ56700A ENTER DATA SET NAME -'); rc = 12; break; }
          const n = this.name(args[0]);
          const e = this.sys.catalog.get(n.dsn);
          if (!e) { out.push(`IKJ58503I DATA SET ${n.dsn} NOT IN CATALOG`); rc = 12; break; }
          out.push(e.dsn);
          out.push('--RECFM-LRECL-BLKSIZE-DSORG');
          out.push(`  ${pad(e.recfm, 6)}${pad(e.lrecl, 6)}${pad(e.blksize, 8)}${e.dsorg}`);
          out.push('--VOLUMES--');
          out.push(`  ${VOLSER}`);
          if (has(args, 'MEMBERS', 'M') && e.dsorg === 'PO') {
            out.push('--MEMBERS--');
            for (const m of this.sys.catalog.members(e.dsn)) out.push(`  ${m.name}`);
          }
          break;
        }
        case 'DELETE': case 'DEL': {
          if (!args[0]) { out.push('IKJ56700A ENTER DATA SET NAME -'); rc = 12; break; }
          for (const a of args.filter((x) => !/^(PURGE|NONVSAM|SCRATCH)$/i.test(x))) {
            const n = this.name(a);
            if (n.member) { this.sys.catalog.deleteMember(n.dsn, n.member); out.push(`IDC0550I ENTRY (A) ${n.dsn}(${n.member}) DELETED`); }
            else { this.sys.catalog.delete(n.dsn); out.push(`IDC0550I ENTRY (A) ${n.dsn} DELETED`); }
          }
          break;
        }
        case 'RENAME': case 'REN': {
          if (args.length < 2) { out.push('IKJ56700A ENTER NEW NAME -'); rc = 12; break; }
          const a = this.name(args[0]), b = this.name(args[1]);
          if (a.member) this.sys.catalog.renameMember(a.dsn, a.member, b.member || parseDsn(args[1]).member || args[1].replace(/[()']/g, ''));
          else this.sys.catalog.rename(a.dsn, b.dsn);
          out.push(`IKJ56893I ${a.dsn}${a.member ? '(' + a.member + ')' : ''} RENAMED`);
          break;
        }
        case 'ALLOCATE': case 'ALLOC': case 'ATTRIB': {
          rc = this.allocate(args, out);
          break;
        }
        case 'FREE': {
          const fi = kw(args, 'FILE', 'FI', 'DDNAME', 'DD');
          if (has(args, 'ALL')) this.alloc.clear();
          else if (fi) for (const f of fi.split(/[\s,]+/)) this.alloc.delete(f.toUpperCase());
          break;
        }
        case 'LISTALC': case 'LISTA': {
          out.push('--DDNAME---DISP--');
          for (const [dd, a] of this.alloc) out.push(`${a.dsn}${a.member ? '(' + a.member + ')' : ''}`, `  ${pad(dd, 9)}${a.disp}`);
          if (!this.alloc.size) out.push('NO ALLOCATIONS');
          break;
        }
        case 'SUBMIT': case 'SUB': {
          if (!args[0]) { out.push('IKJ56700A ENTER DATA SET NAME -'); rc = 12; break; }
          for (const a of args) {
            const n = this.name(a);
            const recs = this.sys.catalog.read(n.dsn, n.member);
            const job = this.sys.jes.submit(recs, this.user);
            out.push(`IKJ56250I JOB ${job.name}(${job.id}) SUBMITTED`);
          }
          break;
        }
        case 'STATUS': case 'ST': {
          const name = args[0] ? args[0].toUpperCase().replace(/\(.*$/, '') : null;
          const jobs = this.sys.jes.list({ owner: this.user }).filter((j) => !name || j.name === name);
          if (!jobs.length) out.push(`IKJ56192I JOB ${name || this.user + '*'} NOT FOUND`);
          for (const j of jobs.slice(0, 20)) {
            const q = j.status === 'OUTPUT' ? 'ON OUTPUT QUEUE' : j.status === 'ACTIVE' ? 'EXECUTING' : j.status === 'HELD' ? 'WAITING FOR EXECUTION (HELD)' : 'WAITING FOR EXECUTION';
            out.push(`IKJ56211I JOB ${j.name}(${j.id}) ${q}`);
          }
          break;
        }
        case 'CANCEL': {
          const m = /^([A-Z0-9#@$]+)(?:\((JOB\d+)\))?$/i.exec(args[0] || '');
          if (!m) { out.push('IKJ56700A ENTER JOBNAME -'); rc = 12; break; }
          const j = this.sys.jes.find(m[1].toUpperCase(), m[2]?.toUpperCase(), this.user);
          if (!j) { out.push(`IKJ56216I JOB ${m[1]} NOT FOUND`); rc = 12; break; }
          if (has(args, 'PURGE')) { this.sys.jes.purge(j.id); out.push(`${j.name}(${j.id}) CANCELLED AND PURGED`); }
          else { this.sys.jes.cancel(j.id); out.push(`${j.name}(${j.id}) CANCELLED`); }
          break;
        }
        case 'OUTPUT': case 'OUT': {
          const m = /^([A-Z0-9#@$]+)(?:\((JOB\d+)\))?$/i.exec(args[0] || '');
          if (!m) { out.push('IKJ56700A ENTER JOBNAME -'); rc = 12; break; }
          const j = this.sys.jes.find(m[1].toUpperCase(), m[2]?.toUpperCase(), this.user);
          if (!j || j.status !== 'OUTPUT') { out.push(`IKJ56328I JOB ${m[1]} NOT ON OUTPUT QUEUE`); rc = 12; break; }
          for (const s of j.spool) out.push(...s.lines);
          break;
        }
        case 'PROFILE': case 'PROF': {
          const p = kw(args, 'PREFIX');
          if (p) this.prefix = p.toUpperCase().replace(/'/g, '');
          if (has(args, 'NOPREFIX')) this.prefix = '';
          out.push(`CHAR(BS) LINE(ATTN) PROMPT INTERCOM NOPAUSE MSGID MODE WTPMSG NORECOVER ${this.prefix ? `PREFIX(${this.prefix})` : 'NOPREFIX'}`);
          break;
        }
        case 'SEND': case 'SE': {
          const m = /^SE(?:ND)?\s+'(.*)'\s*(.*)$/is.exec(cmdLine);
          const to = m ? kw(tsoTokens(m[2]), 'USER', 'U') : null;
          if (!m || !to) { out.push("IKJ56700A ENTER MESSAGE TEXT AND USER(userid) -"); rc = 12; break; }
          for (const u of to.split(/[\s,]+/)) this.sys.jes.notify(u.toUpperCase(), `${m[1]} ${this.user}`);
          break;
        }
        case 'LISTUSER': case 'LU': case 'WHO': {
          out.push(`USER=${this.user}  NAME=MINIFRAME USER  OWNER=SYS1  CREATED=26.001`);
          out.push(' DEFAULT-GROUP=USERS  PASSDATE=N/A  PASS-INTERVAL=N/A');
          out.push(' ATTRIBUTES=NONE');
          break;
        }
        case 'CALL': {
          rc = this.call(args, out);
          break;
        }
        case 'HELP': case 'H':
          out.push(...TSO_HELP);
          break;
        case 'EXEC': case 'EX':
          out.push('IKJ56500I COMMAND EXEC NOT SUPPORTED - REXX AND CLIST ARE NOT AVAILABLE ON THIS SYSTEM');
          rc = 12;
          break;
        default:
          out.push(`IKJ56500I COMMAND ${verb} NOT FOUND`);
          rc = 12;
      }
    } catch (e) {
      if (e instanceof CatalogError) {
        const map = { NOTFOUND: 'IKJ56228I', MEMBERNOTFOUND: 'IKJ52430I', DUPLICATE: 'IKJ56893I', INVALID: 'IKJ56709I', NOTPDS: 'IKJ56861I', NOMEMBER: 'IKJ56861I' };
        out.push(`${map[e.code] || 'IKJ56228I'} ${e.message}`);
        rc = 12;
      } else throw e;
    }
    return { lines: out, rc };
  }

  allocate(args, out) {
    const da = kw(args, 'DATASET', 'DSNAME', 'DSN', 'DA');
    const fi = kw(args, 'FILE', 'FI', 'DDNAME', 'DD');
    if (!da && !fi) { out.push('IKJ56700A ENTER DATA SET NAME -'); return 12; }
    const disp = has(args, 'NEW') ? 'NEW' : has(args, 'OLD') ? 'OLD' : has(args, 'MOD') ? 'MOD' : 'SHR';
    let n = da ? this.name(da) : null;
    if (n && !validDsn(n.dsn)) { out.push(`IKJ56709I INVALID DATA SET NAME, ${n.dsn}`); return 12; }
    if (n && (disp === 'NEW' || (disp === 'MOD' && !this.sys.catalog.exists(n.dsn)))) {
      const likeArg = kw(args, 'LIKE');
      const like = likeArg ? this.sys.catalog.get(this.name(likeArg).dsn) : null;
      const recfm = (kw(args, 'RECFM') || like?.recfm || 'FB').replace(/[\s,]/g, '').toUpperCase();
      const dir = kw(args, 'DIR', 'DIRBLKS');
      const dsorg = (kw(args, 'DSORG') || (dir && Number(dir) > 0 ? 'PO' : like?.dsorg) || (n.member ? 'PO' : 'PS')).toUpperCase();
      const lrecl = Number(kw(args, 'LRECL') || like?.lrecl || (recfm === 'U' ? 0 : 80));
      this.sys.catalog.allocate(n.dsn, { dsorg, recfm, lrecl, owner: this.user });
    } else if (n && !this.sys.catalog.exists(n.dsn)) {
      out.push(`IKJ56228I DATA SET ${n.dsn} NOT IN CATALOG OR CATALOG CAN NOT BE ACCESSED`);
      return 12;
    }
    if (fi) this.alloc.set(fi.toUpperCase(), { dsn: n?.dsn, member: n?.member, disp, dummy: has(args, 'DUMMY') });
    return 0;
  }

  /** CALL a load module in the foreground; DISPLAY output comes to the terminal. */
  call(args, out) {
    if (!args[0]) { out.push('IKJ56700A ENTER DATA SET NAME -'); return 12; }
    const n = this.name(args[0]);
    if (!n.member) n.member = 'TEMPNAME';
    if (!this.sys.catalog.hasMember(n.dsn, n.member)) { out.push(`IKJ56228I MEMBER ${n.member} NOT IN DATA SET ${n.dsn}`); return 12; }
    const prog = fromRecords(this.sys.catalog.read(n.dsn, n.member));
    if (!prog) { out.push(`CSV003I REQUESTED MODULE ${n.member} IS NOT A VALID LOAD MODULE`); return 12; }
    const parm = args[1] ? args[1].replace(/^'|'$/g, '') : '';
    const self = this;
    const sysin = this.alloc.get('SYSIN') ? this.readAlloc('SYSIN') : [];
    const env = {
      openFile(dd, mode) {
        const a = self.alloc.get(dd);
        if (!a) return null;
        if (a.dummy) return { read: () => null, write() {}, close() {} };
        if (mode === 'INPUT') { const recs = self.readAlloc(dd); let i = 0; return { read: () => (i < recs.length ? recs[i++] : null), close() {} }; }
        const buf = [];
        return { write: (r) => buf.push(r), close: () => self.sys.catalog.write(a.dsn, a.member, buf, { append: mode === 'EXTEND' || a.disp === 'MOD', user: self.user }) };
      },
      display: (t) => out.push(t),
      acceptLine: () => (sysin.length ? sysin.shift() : null),
      db: this.sys.db,
      loadProgram: (name) => prog.statics?.[name] || (this.sys.catalog.hasMember(n.dsn, name) ? fromRecords(this.sys.catalog.read(n.dsn, name)) : null),
      counter: { n: 0 },
      maxSteps: 2000000,
      programs: new Map(),
      parm,
    };
    try {
      const rc = new CobolProgram(prog, env).run();
      if (rc) out.push(`IKJ56641I ${n.member} ENDED DUE TO RETURN CODE ${rc}`);
      return rc;
    } catch (e) {
      if (e instanceof Abend) {
        out.push(`IKJ56641I ${n.member} ENDED DUE TO ERROR+`);
        out.push(`  SYSTEM ABEND CODE ${e.code}   ${e.reason}${e.line ? ` AT STATEMENT ${e.line}` : ''}`);
        return 12;
      }
      throw e;
    }
  }

  readAlloc(dd) {
    const a = this.alloc.get(dd);
    if (!a || a.dummy || !a.dsn) return [];
    return this.sys.catalog.read(a.dsn, a.member);
  }
}
