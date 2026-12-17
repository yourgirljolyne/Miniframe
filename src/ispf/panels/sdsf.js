// SDSF: primary menu, job lists (ST, DA, I, O, H), job data sets, output and SYSLOG browse.
import { Panel, scrollAmount } from '../screen.js';
import { SYSNAME, longDate } from '../../util.js';
import { EditPanel } from './edit.js';

const HELD_CLASSES = new Set(['X', 'H']);

function settings(ses) {
  return ses.profile.sdsf || (ses.profile.sdsf = { prefix: '*', owner: ses.user });
}

/** Shared top of every SDSF list: title, COMMAND INPUT, SCROLL. */
class SdsfBase extends Panel {
  constructor(ses) {
    super(ses);
    this.isSdsf = true;
    this.values = { cmd: '', scroll: 'PAGE' };
    this.helpTopic = 'sdsf';
  }

  top2(s, title, right) {
    const ses = this.ses;
    s.text(0, 0, title.slice(0, this.cols - right.length - 2), 'blue');
    if (ses.short) s.text(0, this.cols - ses.short.length - 1, ses.short, ses.alarm ? 'red' : 'white');
    else s.text(0, this.cols - right.length - 1, right, 'blue');
    s.text(1, 0, 'COMMAND INPUT ===>', 'green');
    s.input(1, 19, this.cols - 19 - 18, 'cmd', this.values.cmd, { hl: '' });
    s.text(1, this.cols - 17, 'SCROLL ===>', 'green');
    s.input(1, this.cols - 5, 4, 'scroll', this.values.scroll, { upper: true, hl: '' });
    if (ses.long) s.text(2, 0, ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
  }

  /** SDSF commands valid on every SDSF panel. Returns true if handled. */
  sdsfCommand(cmd) {
    const ses = this.ses;
    const st = settings(ses);
    const [verb, ...rest] = cmd.toUpperCase().split(/\s+/);
    const arg = rest.join(' ');
    switch (verb) {
      case 'ST': case 'DA': case 'I': case 'O': case 'H': {
        const p = new SdsfJobList(ses, verb);
        if (this instanceof SdsfMenu) ses.push(p); else ses.replace(p);
        return true;
      }
      case 'LOG': case 'SYSLOG': {
        const p = sysLog(ses);
        if (this instanceof SdsfMenu) ses.push(p); else ses.replace(p);
        return true;
      }
      case 'PREFIX': case 'PRE':
        st.prefix = arg || '*';
        ses.setMsg(`PREFIX=${st.prefix}`);
        return true;
      case 'OWNER': case 'OWN':
        st.owner = arg || '*';
        ses.setMsg(`OWNER=${st.owner}`);
        return true;
      case 'SET': case 'WHO':
        ses.setMsg('', `USERID=${ses.user} PREFIX=${st.prefix} OWNER=${st.owner} SYSNAME=${SYSNAME} SERVER=MINIFRAME`);
        return true;
      default:
        return false;
    }
  }
}

export class SdsfMenu extends SdsfBase {
  onShow() {
    if (this.pendingCmd) {
      const c = this.pendingCmd;
      this.pendingCmd = null;
      this.sdsfCommand(c);
    }
  }

  render(s) {
    s.text(0, 1, 'Display  Filter  View  Print  Options  Help', 'white');
    s.text(1, 0, '-'.repeat(this.cols - 1), 'blue');
    s.center(2, `SDSF PRIMARY OPTION MENU`, 'blue');
    if (this.ses.short) s.text(2, this.cols - this.ses.short.length - 1, this.ses.short, this.ses.alarm ? 'red' : 'white');
    s.text(3, 0, 'COMMAND INPUT ===>', 'green');
    s.input(3, 19, this.cols - 19 - 18, 'cmd', this.values.cmd, { hl: '' });
    s.text(3, this.cols - 17, 'SCROLL ===>', 'green');
    s.input(3, this.cols - 5, 4, 'scroll', this.values.scroll, { upper: true, hl: '' });
    if (this.ses.long) s.text(4, 0, this.ses.long.padEnd(this.cols - 1).slice(0, this.cols - 1), 'white', { hl: 'reverse' });
    s.text(5, 0, 'Type an option or command and press Enter.', 'green');
    const opts = [
      ['LOG', 'Display the system log'],
      ['DA', 'Display active users in the sysplex'],
      ['I', 'Display jobs in the JES2 input queue'],
      ['O', 'Display jobs in the JES2 output queue'],
      ['H', 'Display jobs in the JES2 held output queue'],
      ['ST', 'Display status of jobs in the JES2 queues'],
      ['', ''],
      ['END', 'Exit SDSF'],
    ];
    this.optRows = new Map();
    opts.forEach(([o, d], i) => {
      if (!o) return;
      s.text(7 + i, 1, o.padEnd(8), 'turquoise');
      s.text(7 + i, 9, '- ' + d, 'green');
      this.optRows.set(7 + i, o);
    });
    const st = settings(this.ses);
    s.text(17, 1, `Filters: PREFIX=${st.prefix}  OWNER=${st.owner}    (change with PREFIX xxx* / OWNER xxx)`, 'blue');
    s.text(19, 1, 'Line commands in the lists: S browse output  ? data sets  SJ show JCL', 'blue');
    s.text(20, 1, '                            P purge  C cancel  H hold  A release', 'blue');
    this.pfKeys(s, ' F1=HELP   F3=END   F7=UP   F8=DOWN   F10=LEFT   F11=RIGHT   F12=RETRIEVE');
  }

  input(ev) {
    let cmd = ev.cmd;
    if (!cmd && ev.key === null && ev.cursor && this.optRows.has(ev.cursor.r)) cmd = this.optRows.get(ev.cursor.r);
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !cmd) { this.ses.pop(); return; }
    if (!cmd) return;
    if (cmd.toUpperCase() === 'END') { this.ses.pop(); return; }
    if (!this.sdsfCommand(cmd)) { this.err('COMMAND INVALID', `"${cmd}" is not an SDSF command. Use LOG, DA, I, O, H, ST, PREFIX or OWNER.`); this.keep(cmd); }
  }
}

const TITLES = {
  ST: 'SDSF STATUS DISPLAY ALL CLASSES',
  DA: `SDSF DA ${SYSNAME}  ${SYSNAME}  PAG  0  CPU/L/Z   2/  2/ 0`,
  I: 'SDSF INPUT QUEUE DISPLAY  ALL CLASSES',
  O: 'SDSF OUTPUT ALL CLASSES ALL FORMS LINES',
  H: 'SDSF HELD OUTPUT DISPLAY ALL CLASSES',
};
const HEADS = {
  ST: 'NP   JOBNAME  JobID    Owner    Prty Queue      C  Pos SAff ASys Max-RC',
  DA: 'NP   JOBNAME  StepName ProcStep JobID    Owner    C Pos  DP Real Paging  SIO CPU%',
  I: 'NP   JOBNAME  JobID    Owner    Prty C  Pos PrtDest  Status',
  O: 'NP   JOBNAME  JobID    Owner    Prty C ODisp Dest     Tot-Rec  Forms Max-RC',
  H: 'NP   JOBNAME  JobID    Owner    Prty C ODisp Dest     Tot-Rec  Forms Max-RC',
};

export class SdsfJobList extends SdsfBase {
  constructor(ses, mode) {
    super(ses);
    this.mode = mode;
    this.top = 0;
    this.np = new Map();
    this.lastCmd = null;
  }

  setField(name, v) {
    if (name.startsWith('np:')) this.np.set(name.slice(3), v.trim().toUpperCase());
    else this.values[name] = v;
  }

  jobRows() {
    const st = settings(this.ses);
    const jes = this.sys.jes;
    const owner = st.owner === '*' ? null : st.owner;
    const prefix = st.prefix === '*' ? null : st.prefix;
    const jobs = jes.list({ owner, prefix });
    const recCount = (j) => (j.spool || []).reduce((n, d) => n + d.lines.length, 0);
    switch (this.mode) {
      case 'DA': {
        const users = (this.sys.tsoUsers?.() || []).filter((u) => !owner || u.user === owner);
        const act = jobs.filter((j) => j.status === 'ACTIVE');
        return [
          ...act.map((j) => ({ job: j, text: `${j.name.padEnd(8)} ${'*RUNNING'.padEnd(8)} ${''.padEnd(8)} ${j.id.padEnd(8)} ${j.owner.padEnd(8)} ${j.cls} LO   FF  ${'812'.padStart(4)}   0.00  2.1  4.20` })),
          ...users.map((u) => ({ job: null, text: `${u.user.padEnd(8)} ${'ISPFPROC'.padEnd(8)} ${u.user.padEnd(8)} ${('TSU' + String(u.tsu).replace(/^TSU/, '')).padEnd(8)} ${u.user.padEnd(8)}   IN   FE  ${'1450'.padStart(4)}   0.00  0.4  0.12` })),
        ];
      }
      case 'I':
        return jobs.filter((j) => j.status === 'INPUT' || j.status === 'HELD').map((j, i) => ({
          job: j, text: `${j.name.padEnd(8)} ${j.id.padEnd(8)} ${j.owner.padEnd(8)} ${String(j.prty).padStart(4)} ${j.cls} ${String(i + 1).padStart(4)} LOCAL    ${j.status === 'HELD' ? 'HOLD' : ''}`,
        }));
      case 'O': case 'H': {
        const want = this.mode === 'H';
        return jobs.filter((j) => j.status === 'OUTPUT' && HELD_CLASSES.has(j.msgclass) === want).map((j) => ({
          job: j, text: `${j.name.padEnd(8)} ${j.id.padEnd(8)} ${j.owner.padEnd(8)} ${String(j.prty).padStart(4)} ${j.msgclass} ${(want ? 'HOLD' : 'WRITE').padEnd(5)} LOCAL    ${String(recCount(j)).padStart(7)}  STD   ${j.maxcc}`,
        }));
      }
      default:
        return jobs.map((j, i) => {
          const queue = j.status === 'OUTPUT' ? 'PRINT' : j.status === 'ACTIVE' ? 'EXECUTION' : j.status === 'HELD' ? 'INPUT HELD' : 'INPUT';
          const pos = j.status === 'INPUT' || j.status === 'HELD' ? String(i + 1) : '';
          return { job: j, text: `${j.name.padEnd(8)} ${j.id.padEnd(8)} ${j.owner.padEnd(8)} ${String(j.prty).padStart(4)} ${queue.padEnd(10)} ${j.cls} ${pos.padStart(4)} ${j.status === 'ACTIVE' ? SYSNAME : ''.padEnd(4)} ${j.status === 'ACTIVE' ? SYSNAME : '    '} ${j.maxcc || ''}`, maxcc: j.maxcc };
        });
    }
  }

  get first() { return this.ses.long ? 4 : 3; }
  get page() { return Math.max(1, this.bodyEnd() - this.first - 1); }

  render(s) {
    const rows = this.jobRows();
    this.top = Math.max(0, Math.min(this.top, Math.max(0, rows.length - 1)));
    const shown = rows.slice(this.top, this.top + this.page);
    const right = rows.length ? `LINE ${this.top + 1}-${this.top + shown.length} (${rows.length})` : 'LINE 0-0 (0)';
    this.top2(s, TITLES[this.mode], right);
    s.text(this.first, 0, HEADS[this.mode], 'blue');
    let r = this.first + 1;
    for (const row of shown) {
      if (row.job) s.input(r, 1, 3, 'np:' + row.job.id, '', { upper: true });
      const color = row.maxcc && /ABEND|JCL ERROR|CANCEL/.test(row.maxcc) ? 'red' : row.maxcc && row.maxcc !== 'CC 0000' && /^CC/.test(row.maxcc) ? 'yellow' : 'turquoise';
      s.text(r, 5, row.text.slice(0, this.cols - 6), 'turquoise', row.maxcc ? { colors: 't'.repeat(Math.min(this.cols - 6, row.text.length - row.maxcc.length)) + color[0].repeat(row.maxcc.length) } : {});
      r++;
    }
    if (!rows.length && r < this.bodyEnd()) {
      const st = settings(this.ses);
      s.text(r + 1, 5, `No jobs match PREFIX=${st.prefix} OWNER=${st.owner}. Submit a job with SUB in the editor, or type OWNER * to see everyone's.`.slice(0, this.cols - 6), 'blue');
    }
    this.pfKeys(s, ' F1=HELP   F3=END   F5=REFRESH  F7=UP   F8=DOWN   F12=RETRIEVE');
    const firstNp = s.fields.find((f) => f.name?.startsWith('np:'));
    if (firstNp && !this.values.cmd) s.cursor(firstNp.name);
  }

  input(ev) {
    const rows = this.jobRows();
    const cmds = [];
    for (const [id, c] of this.np) if (c) cmds.push({ id, c: c === '=' ? this.lastCmd : c });
    this.np.clear();
    if (ev.key === 'UP' || ev.key === 'DOWN') {
      const amt = /^\d+$/.test(ev.cmd) ? Number(ev.cmd) : scrollAmount(this.values.scroll, this.page, ev.cursor?.r, this.first + 1, ev.cmd);
      if (ev.key === 'DOWN') this.top = amt === Infinity ? Math.max(0, rows.length - this.page) : this.top + amt;
      else this.top = amt === Infinity ? 0 : Math.max(0, this.top - amt);
      return;
    }
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !cmds.length) { this.ses.pop(); return; }
    let msgs = [];
    for (const { id, c } of cmds) {
      if (!c) continue;
      this.lastCmd = c;
      const job = this.sys.jes.get(id);
      if (!job) continue;
      const r = this.action(job, c);
      if (r === 'opened') return;
      if (r) msgs.push(r);
    }
    if (msgs.length) this.msg(msgs.length === 1 ? msgs[0] : `${msgs.length} COMMANDS ISSUED`, msgs.join('  '));
    if (ev.cmd) {
      if (ev.cmd.toUpperCase() === 'END') { this.ses.pop(); return; }
      if (!this.sdsfCommand(ev.cmd)) { this.err('COMMAND INVALID', `"${ev.cmd}" is not valid. Use ST, DA, I, O, H, LOG, PREFIX, OWNER or line commands in the NP column.`); this.keep(ev.cmd); }
    }
  }

  action(job, c) {
    const jes = this.sys.jes;
    const ses = this.ses;
    switch (c) {
      case 'S': case 'X': {
        if (!job.spool?.length) return `${job.name} HAS NO OUTPUT YET`;
        ses.push(outputBrowse(ses, job, job.spool));
        return 'opened';
      }
      case '?': ses.push(new SdsfJobDatasets(ses, job)); return 'opened';
      case 'SJ': {
        const p = new EditPanel(ses, { dsn: `${job.name}.${job.id}.JCL`, mode: 'EDIT', records: job.jcl, lang: 'JCL', title: `SJ        ${job.name} ${job.id}  - JCL as submitted (SUB to resubmit)` });
        p.save = () => { this.err('Not saved', 'This is the JCL of a submitted job; use SUB to resubmit it, or CANCEL.'); return false; };
        p.end = () => { ses.pop(); };
        ses.push(p);
        return 'opened';
      }
      case 'P': case 'PP': jes.purge(job.id); return `${job.name}(${job.id}) PURGED`;
      case 'C': case 'CA': case 'CD': jes.cancel(job.id); return `${job.name}(${job.id}) CANCELLED`;
      case 'H': jes.hold(job.id); return `${job.name}(${job.id}) HELD`;
      case 'A': jes.release(job.id); return `${job.name}(${job.id}) RELEASED`;
      default:
        this.err('INVALID COMMAND', `"${c}" is not a valid line command. Use S, ?, SJ, P, C, H or A.`);
        return null;
    }
  }
}

export class SdsfJobDatasets extends SdsfBase {
  constructor(ses, job) {
    super(ses);
    this.job = job;
    this.np = new Map();
  }
  setField(name, v) {
    if (name.startsWith('np:')) this.np.set(name.slice(3), v.trim().toUpperCase());
    else this.values[name] = v;
  }
  render(s) {
    const j = this.job;
    const ds = j.spool || [];
    this.top2(s, `SDSF JOB DATA SET DISPLAY - JOB ${j.name} (${j.id})`, `LINE 1-${ds.length} (${ds.length})`);
    const f = this.ses.long ? 4 : 3;
    s.text(f, 0, 'NP   DDNAME   StepName ProcStep DSID Owner    C Dest               Rec-Cnt Page', 'blue');
    ds.forEach((d, i) => {
      const r = f + 1 + i;
      if (r >= this.bodyEnd()) return;
      s.input(r, 1, 3, 'np:' + d.id, '', { upper: true });
      s.text(r, 5, `${d.ddname.padEnd(8)} ${String(d.stepname || '').padEnd(8)} ${String(d.procstep || '').padEnd(8)} ${String(d.id).padStart(4)} ${j.owner.padEnd(8)} ${d.cls || j.msgclass} LOCAL              ${String(d.lines.length).padStart(7)}    ${Math.max(1, Math.ceil(d.lines.length / 60))}`, 'turquoise');
    });
    this.pfKeys(s, ' F1=HELP   F3=END   F7=UP   F8=DOWN   F12=RETRIEVE');
    const firstNp = s.fields.find((x) => x.name?.startsWith('np:'));
    if (firstNp && !this.values.cmd) s.cursor(firstNp.name);
  }
  input(ev) {
    const sel = [...this.np].filter(([, c]) => c);
    this.np.clear();
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !sel.length) { this.ses.pop(); return; }
    if (sel.length) {
      const ids = sel.filter(([, c]) => c === 'S' || c === 'X').map(([id]) => Number(id));
      if (!ids.length) { this.err('INVALID COMMAND', 'Use S to browse a data set.'); return; }
      this.ses.push(outputBrowse(this.ses, this.job, this.job.spool.filter((d) => ids.includes(d.id))));
      return;
    }
    if (ev.cmd && !this.sdsfCommand(ev.cmd)) { this.err('COMMAND INVALID'); this.keep(ev.cmd); }
  }
}

function outputBrowse(ses, job, datasets) {
  const lines = [];
  for (const d of datasets) lines.push(...d.lines);
  const dsid = datasets.length === 1 ? datasets[0].id : datasets[0].id;
  const p = new EditPanel(ses, {
    dsn: `${job.name}.${job.id}`,
    mode: 'BROWSE',
    records: lines,
    lang: null,
    title: `SDSF OUTPUT DISPLAY ${job.name} ${job.id}  DSID ${String(dsid).padStart(5)}`,
  });
  p.isSdsf = true;
  p.helpTopic = 'sdsf';
  return p;
}

function sysLog(ses) {
  const lines = ses.sys.jes.syslog.slice(-2000);
  const p = new EditPanel(ses, { dsn: 'SYSLOG', mode: 'BROWSE', records: lines, lang: null, title: `SDSF SYSLOG  ${SYSNAME}  ${longDate()}` });
  p.top = Math.max(0, lines.length + 2 - p.page);
  p.isSdsf = true;
  p.helpTopic = 'sdsf';
  return p;
}
