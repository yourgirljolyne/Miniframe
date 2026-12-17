// JES2: job queue, execution scheduling, spool persistence, TSO notifications and SYSLOG.
import fs from 'node:fs';
import path from 'node:path';
import { JobRunner } from './executor.js';
import { SYSNAME, hhmmss, julian, pad } from '../util.js';

const MAX_JOBS = 500;

export class Jes2 {
  constructor(dir, sys) {
    this.sys = sys;
    this.file = path.join(dir, 'spool.json');
    const saved = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    this.jobs = saved.jobs || [];
    this.nextId = saved.nextId || 1;
    this.syslog = saved.syslog || [];
    this.notes = saved.notes || {};
    // jobs that were running when we stopped go back to the input queue
    for (const j of this.jobs) if (j.status === 'ACTIVE') j.status = 'INPUT';
    this.running = false;
    this.listeners = new Set();
    setTimeout(() => this.dispatch(), 500);
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ jobs: this.jobs, nextId: this.nextId, syslog: this.syslog.slice(-3000), notes: this.notes }));
    fs.renameSync(tmp, this.file);
  }

  log(text, source = 'JES2') {
    const d = new Date();
    this.syslog.push(`N 0000000 ${SYSNAME} ${julian(d).replace('.', '')} ${hhmmss(d, ':')}.00 ${pad(source, 8)} 00000090  ${text}`);
    if (this.syslog.length > 4000) this.syslog.splice(0, 1000);
  }

  notify(user, msg) {
    (this.notes[user] = this.notes[user] || []).push(msg);
    this.save();
  }

  takeNotes(user) {
    const n = this.notes[user] || [];
    if (n.length) { delete this.notes[user]; this.save(); }
    return n;
  }

  /** Peek at the JOB card for the name, class and TYPRUN without full parsing. */
  peekJobCard(records) {
    const first = records.find((r) => r.startsWith('//') && !r.startsWith('//*'));
    const m = first && /^\/\/(\S+)\s+JOB\b(.*)$/i.exec(first);
    if (!m) return null;
    const text = records.slice(records.indexOf(first), records.indexOf(first) + 5).join(' ');
    const cls = /\bCLASS=([A-Z0-9])/i.exec(text)?.[1]?.toUpperCase() || 'A';
    const msgclass = /\bMSGCLASS=([A-Z0-9])/i.exec(text)?.[1]?.toUpperCase() || 'A';
    const typrun = /\bTYPRUN=(\w+)/i.exec(text)?.[1]?.toUpperCase();
    return { name: m[1].toUpperCase().slice(0, 8), cls, msgclass, typrun };
  }

  submit(records, owner, { source = 'TSO' } = {}) {
    records = records.map((r) => String(r).replace(/\r/g, ''));
    let card = this.peekJobCard(records);
    if (!card) {
      // TSO SUBMIT supplies a JOB card when there is none
      const name = (owner + 'A').slice(0, 8);
      records = [`//${pad(name, 8)} JOB (ACCT),'${owner}',CLASS=A,MSGCLASS=A,NOTIFY=${owner}`, ...records];
      card = { name, cls: 'A', msgclass: 'A' };
    }
    const id = 'JOB' + String(this.nextId++).padStart(5, '0');
    const job = {
      id, name: card.name, owner, cls: card.cls, msgclass: card.msgclass,
      status: card.typrun === 'HOLD' ? 'HELD' : 'INPUT',
      submitted: new Date().toISOString(), started: null, ended: null,
      maxcc: '', jcl: records, spool: [], steps: [], typrun: card.typrun, source,
      notify: owner, prty: 9,
    };
    this.jobs.push(job);
    this.log(`$HASP100 ${pad(job.name, 8)} ON ${source === 'INTRDR' ? 'INTRDR' : 'TSOINRDR'}            FROM TSU ${owner}`);
    if (job.status === 'HELD') this.log(`$HASP101 ${pad(job.name, 8)} HELD`);
    this.trim();
    this.save();
    setTimeout(() => this.dispatch(), 50);
    return job;
  }

  trim() {
    if (this.jobs.length <= MAX_JOBS) return;
    const purgeable = this.jobs.filter((j) => j.status === 'OUTPUT');
    while (this.jobs.length > MAX_JOBS && purgeable.length) {
      const j = purgeable.shift();
      this.jobs.splice(this.jobs.indexOf(j), 1);
    }
  }

  /** Run queued jobs one at a time; ACTIVE is visible briefly so SDSF can show it. */
  dispatch() {
    if (this.running) return;
    const job = this.jobs.find((j) => j.status === 'INPUT');
    if (!job) return;
    this.running = true;
    job.status = 'ACTIVE';
    job.started = new Date().toISOString();
    this.log(`$HASP373 ${pad(job.name, 8)} STARTED - INIT 1    - CLASS ${job.cls} - SYS ${SYSNAME}`);
    setTimeout(() => {
      try {
        if (job.status === 'ACTIVE') {
          const runner = new JobRunner(job, this.sys);
          runner.run();
        }
      } catch (e) {
        console.error('JES2 internal error', e);
        job.maxcc = 'JES ERROR';
        job.spool = job.spool?.length ? job.spool : [{ id: 2, ddname: 'JESMSGLG', stepname: 'JES2', procstep: '', cls: 'A', lines: [`$HASP310 ${job.name} TERMINATED AT END OF MEMORY - ${e.message}`] }];
      }
      if (job.status !== 'OUTPUT') {
        job.status = 'OUTPUT';
        job.ended = new Date().toISOString();
        this.log(`$HASP395 ${pad(job.name, 8)} ENDED - ${job.maxcc}`);
        const cc = job.maxcc.startsWith('CC ') ? `MAXCC=${job.maxcc.slice(3)}` : job.maxcc.replace(' ', '=');
        this.notify(job.notify || job.owner, `${hhmmss(new Date(), '.')} ${job.id} $HASP165 ${pad(job.name, 8)} ENDED AT ${SYSNAME} ${cc} CN(INTERNAL)`);
      }
      this.running = false;
      this.save();
      for (const l of this.listeners) { try { l(job); } catch { /* ignore */ } }
      setTimeout(() => this.dispatch(), 50);
    }, 400);
  }

  // ------------------------------------------------------------------ queries & actions
  list({ owner = null, prefix = null, queue = null } = {}) {
    const re = prefix ? new RegExp('^' + prefix.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/%/g, '.') + '$') : null;
    return this.jobs.filter((j) => (!owner || owner === '*' || j.owner === owner) && (!re || re.test(j.name)) && (!queue || queue.includes(j.status)));
  }

  get(id) { return this.jobs.find((j) => j.id === id) || null; }

  find(name, id, owner) {
    const c = this.jobs.filter((j) => j.name === name && (!id || j.id === id) && (!owner || j.owner === owner));
    return c[c.length - 1] || null;
  }

  purge(id) {
    const i = this.jobs.findIndex((j) => j.id === id);
    if (i < 0) return false;
    const j = this.jobs[i];
    this.jobs.splice(i, 1);
    this.log(`$HASP250 ${pad(j.name, 8)} PURGED -- (JOB KEY WAS ${j.id})`);
    this.save();
    return true;
  }

  cancel(id) {
    const j = this.get(id);
    if (!j) return false;
    if (j.status === 'INPUT' || j.status === 'HELD' || j.status === 'ACTIVE') {
      j.status = 'OUTPUT';
      j.maxcc = 'CANCELED';
      j.ended = new Date().toISOString();
      j.spool = j.spool?.length ? j.spool : [{ id: 2, ddname: 'JESMSGLG', stepname: 'JES2', procstep: '', cls: j.msgclass, lines: [`${hhmmss()} ${j.id}  $HASP890 JOB(${j.name}) CANCELLED BY ${j.owner}`] }];
      this.log(`$HASP890 JOB(${j.name}) CANCELLED`);
      this.save();
    }
    return true;
  }

  hold(id) { const j = this.get(id); if (j && j.status === 'INPUT') { j.status = 'HELD'; this.save(); } return !!j; }
  release(id) { const j = this.get(id); if (j && j.status === 'HELD') { j.status = 'INPUT'; this.save(); setTimeout(() => this.dispatch(), 50); } return !!j; }
}
