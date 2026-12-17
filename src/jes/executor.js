// Job execution: expands JCL into steps, allocates datasets, runs programs, writes JES2 spool.
import { parseStatements, parseOperands, substitute, first, subParams, evalIf, JclError } from './jcl.js';
import { Abend, SYSNAME, VOLSER, hhmmss, longDate, julian, parseDsn, validDsn, z2, pad, lpad } from '../util.js';
import { CobolProgram } from '../cobol/runtime.js';
import { fromRecords } from '../cobol/compiler.js';
import { PROGRAMS } from '../programs/index.js';

const EXEC_PARAMS = new Set(['PGM', 'PROC', 'PARM', 'COND', 'REGION', 'TIME', 'ACCT', 'ADDRSPC', 'DPRTY', 'PERFORM', 'RD', 'DYNAMNBR', 'CCSID', 'MEMLIMIT', 'TVSMSG', 'PARMDD']);
const MAX_SYSOUT = 100000;
const MAX_RECORDS = 200000;

export class JobRunner {
  constructor(job, sys) {
    this.job = job;
    this.sys = sys;
    this.cat = sys.catalog;
    this.spool = [];
    this.nextDsid = 101;
    this.temps = new Map(); // &&NAME -> real dsn
    this.passed = new Set();
    this.stepResults = [];
    this.now = new Date();
    this.msglg = this.addSpool('JESMSGLG', 'JES2', '', 2);
    this.jesjcl = this.addSpool('JESJCL', 'JES2', '', 3);
    this.sysmsg = this.addSpool('JESYSMSG', 'JES2', '', 4);
  }

  addSpool(ddname, stepname, procstep, id) {
    const s = { id: id ?? this.nextDsid++, ddname, stepname, procstep, cls: this.job.msgclass || 'A', lines: [] };
    this.spool.push(s);
    return s;
  }

  log(msg) { this.msglg.lines.push(`${hhmmss()} ${this.job.id}  ${msg}`); }
  msg(text) { this.sysmsg.lines.push(text); }

  // ------------------------------------------------------------------ expansion
  symbols() {
    const d = this.now;
    return {
      SYSUID: this.job.owner, SYSNAME: SYSNAME, JOBNAME: this.job.name,
      LYYMMDD: String(d.getFullYear()).slice(2) + z2(d.getMonth() + 1) + z2(d.getDate()),
      LYR4: String(d.getFullYear()), LYR2: String(d.getFullYear()).slice(2), LMON: z2(d.getMonth() + 1), LDAY: z2(d.getDate()),
      LHHMMSS: hhmmss(d, ''), LHR: z2(d.getHours()), LMIN: z2(d.getMinutes()), LSEC: z2(d.getSeconds()),
    };
  }

  findProc(name, jcllib) {
    for (const lib of [...jcllib, 'SYS1.PROCLIB']) {
      if (this.cat.hasMember(lib, name)) return this.cat.read(lib, name);
    }
    return null;
  }

  expand(records) {
    const { stmts, errors } = parseStatements(records);
    this.errors = errors.map((e) => e.message);
    const listing = this.jesjcl.lines;
    let num = 0;
    const list = (stmt, prefix = null) => {
      const recs = stmt.records;
      recs.forEach((r, i) => {
        const text = prefix ? prefix + r.slice(2) : r;
        const n = stmt.op === 'COMMENT' || stmt.op === 'JES2' || i > 0 ? '' : String(++num);
        listing.push(`${lpad(n, 9)} ${text}`);
      });
    };
    let symbols = this.symbols();
    const jcllib = [];
    const procs = {};
    const ifStack = [];
    const steps = [];
    let jobStmt = null;
    let curStep = null;
    let curProcSteps = null;
    let lastDD = null;
    let joblib = null;

    const newStep = (stepname, procstep, ops, stmt) => {
      const pgm = first(ops.kw.PGM);
      const step = {
        name: stepname, procstep, pgm, parm: ops.kw.PARM !== undefined ? flatParm(ops.kw.PARM) : '',
        cond: ops.kw.COND, ifs: ifStack.map((f) => ({ expr: f.expr, want: !f.inElse })),
        dds: [], ddMap: new Map(), stmt,
      };
      steps.push(step);
      return step;
    };

    const instreamOf = (stmt, ops, syms) => (stmt.instream && ops.kw.SYMBOLS ? stmt.instream.map((l) => substitute(l, syms)) : stmt.instream);
    const addDD = (step, name, stmt, ops, syms = symbols) => {
      const dd = { name, ops, instream: instreamOf(stmt, ops, syms), concat: [], stmt };
      step.dds.push(dd);
      step.ddMap.set(name, dd);
      return dd;
    };

    const expandProc = (execStmt, ops, procName, procRecs) => {
      const parsed = parseStatements(procRecs, { origin: procName });
      this.errors.push(...parsed.errors.map((e) => e.message));
      const pstmts = parsed.stmts;
      let defaults = {};
      const procStmt = pstmts.find((s) => s.op === 'PROC');
      if (procStmt) {
        const d = parseOperands(procStmt.operands);
        for (const [k, v] of Object.entries(d.kw)) defaults[k] = flatParm(v);
      }
      const overrides = {};
      for (const [k, v] of Object.entries(ops.kw)) if (!EXEC_PARAMS.has(k.split('.')[0])) overrides[k] = flatParm(v);
      const psyms = { ...symbols, ...defaults, ...overrides };
      const produced = [];
      let pstep = null;
      let plast = null;
      for (const ps of pstmts) {
        if (ps.op === 'PROC') { list(ps, 'XX'); continue; }
        if (ps.op === 'PEND') { list(ps, 'XX'); break; }
        if (ps.op === 'COMMENT') { list(ps, 'XX'); continue; }
        list(ps, 'XX');
        const subst = substitute(ps.operands || '', psyms);
        if (subst !== ps.operands && ps.op !== 'COMMENT') listing.push(`          IEFC653I SUBSTITUTION JCL - ${subst}`.slice(0, 132));
        if (ps.op === 'SET') { Object.assign(psyms, flatKw(parseOperands(subst).kw)); continue; }
        const pops = parseOperands(subst);
        if (ps.op === 'EXEC') {
          if (!pops.kw.PGM) { this.errors.push('IEFC611I NESTED PROCEDURES ARE NOT SUPPORTED'); continue; }
          pstep = newStep(execStmt.name, ps.name, pops, ps);
          produced.push(pstep);
        } else if (ps.op === 'DD') {
          if (!pstep) { this.errors.push('IEFC601I DD STATEMENT BEFORE EXEC IN PROCEDURE ' + procName); continue; }
          if (!ps.name && plast) plast.concat.push({ ops: pops, instream: instreamOf(ps, pops, psyms), stmt: ps });
          else plast = addDD(pstep, ps.name, ps, pops, psyms);
        }
      }
      // EXEC-level parameters for the procedure steps
      produced.forEach((s, i) => {
        for (const [k, v] of Object.entries(ops.kw)) {
          const [key, qual] = k.split('.');
          if (key === 'PARM' && ((qual && qual === s.procstep) || (!qual && i === 0))) s.parm = flatParm(v);
          if (key === 'COND' && (!qual || qual === s.procstep)) s.cond = v;
        }
      });
      if (!produced.length) this.errors.push(`IEFC607I PROCEDURE ${procName} HAS NO STEPS`);
      return produced;
    };

    for (let i = 0; i < stmts.length; i++) {
      const stmt = stmts[i];
      if (stmt.op === 'NULL') { list(stmt); break; }
      if (stmt.op === 'COMMENT' || stmt.op === 'JES2') { list(stmt); continue; }
      if (stmt.op === 'BAD') { list(stmt); continue; }
      if (!jobStmt && stmt.op !== 'JOB') {
        this.errors.push('IEFC601I INVALID JCL STATEMENT - JOB STATEMENT MUST BE FIRST');
        list(stmt);
        jobStmt = { op: 'JOB' };
        continue;
      }
      if (stmt.op === 'PROC') {
        // in-stream procedure: collect until PEND
        const body = [];
        list(stmt);
        let j = i + 1;
        while (j < stmts.length && stmts[j].op !== 'PEND') { body.push(...stmts[j].records); if (stmts[j].instream) body.push(...stmts[j].instream, '/*'); list(stmts[j]); j++; }
        if (j < stmts.length) list(stmts[j]);
        procs[stmt.name] = [...stmt.records, ...body];
        i = j;
        continue;
      }
      list(stmt);
      const text = substitute(stmt.operands || '', symbols);
      switch (stmt.op) {
        case 'JOB': {
          jobStmt = stmt;
          const ops = parseOperands(text);
          this.jobOps = ops;
          this.job.programmer = typeof ops.pos[1] === 'string' ? ops.pos[1] : '';
          if (ops.kw.CLASS) this.job.cls = String(first(ops.kw.CLASS));
          if (ops.kw.MSGCLASS) this.job.msgclass = String(first(ops.kw.MSGCLASS));
          if (ops.kw.NOTIFY) this.job.notify = String(first(ops.kw.NOTIFY));
          if (ops.kw.TYPRUN) this.job.typrun = String(first(ops.kw.TYPRUN));
          if (ops.kw.TIME) this.job.time = ops.kw.TIME;
          this.job.jobCond = ops.kw.COND;
          break;
        }
        case 'SET': Object.assign(symbols, flatKw(parseOperands(text).kw)); break;
        case 'JCLLIB': {
          const o = parseOperands(text).kw.ORDER;
          for (const l of [].concat(o || [])) jcllib.push(String(l));
          break;
        }
        case 'INCLUDE': {
          const m = String(first(parseOperands(text).kw.MEMBER || ''));
          const lib = jcllib.find((l) => this.cat.hasMember(l, m));
          if (!lib) { this.errors.push(`IEFC612I INCLUDE MEMBER ${m} NOT FOUND`); break; }
          const inc = parseStatements(this.cat.read(lib, m));
          stmts.splice(i + 1, 0, ...inc.stmts);
          break;
        }
        case 'EXEC': {
          const ops = parseOperands(text);
          lastDD = null;
          if (ops.kw.PGM) {
            curStep = newStep(stmt.name, '', ops, stmt);
            curProcSteps = null;
          } else {
            const pname = String(first(ops.kw.PROC || ops.pos[0] || ''));
            const recs = procs[pname] || this.findProc(pname, jcllib);
            if (!recs) { this.errors.push(`IEFC612I PROCEDURE ${pname} WAS NOT FOUND`); curStep = null; curProcSteps = null; break; }
            curProcSteps = expandProc(stmt, ops, pname, recs);
            curStep = curProcSteps[curProcSteps.length - 1] || null;
          }
          break;
        }
        case 'DD': {
          const ops = parseOperands(text);
          if (!stmt.name) {
            if (!lastDD) { this.errors.push('IEFC621I CONCATENATED DD STATEMENT HAS NO PREDECESSOR'); break; }
            lastDD.concat.push({ ops, instream: instreamOf(stmt, ops, symbols), stmt });
            break;
          }
          if (!curStep) {
            if (stmt.name === 'JOBLIB' || stmt.name === 'JOBCAT') { joblib = lastDD = { name: stmt.name, ops, concat: [], stmt }; break; }
            this.errors.push(`IEFC601I DD STATEMENT ${stmt.name} PRECEDES THE FIRST EXEC STATEMENT`);
            break;
          }
          if (stmt.name.includes('.')) {
            const [ps, ddn] = stmt.name.split('.');
            const target = (curProcSteps || []).find((s) => s.procstep === ps);
            if (!target) { this.errors.push(`IEFC609I OVERRIDDEN STEP ${ps} NOT FOUND IN PROCEDURE`); break; }
            const existing = target.ddMap.get(ddn);
            if (existing) {
              existing.ops = mergeOverride(existing.ops, ops);
              if (stmt.instream || ops.pos[0] === 'DUMMY') existing.instream = instreamOf(stmt, ops, symbols);
              existing.concat = [];
              existing.overridden = true;
              lastDD = existing;
            } else lastDD = addDD(target, ddn, stmt, ops);
            break;
          }
          const target = curProcSteps ? curProcSteps[0] : curStep;
          lastDD = addDD(target, stmt.name, stmt, ops);
          break;
        }
        case 'IF': ifStack.push({ expr: stmt.operands, inElse: false }); break;
        case 'ELSE': if (ifStack.length) ifStack[ifStack.length - 1].inElse = true; else this.errors.push('IEFC019I ELSE WITHOUT IF'); break;
        case 'ENDIF': if (!ifStack.pop()) this.errors.push('IEFC019I ENDIF WITHOUT IF'); break;
        case 'PEND': break;
        default: break;
      }
    }
    if (ifStack.length) this.errors.push('IEFC018I IF STATEMENT HAS NO MATCHING ENDIF');
    if (!steps.length && !this.errors.length) this.errors.push('IEFC607I JOB HAS NO STEPS');
    for (const s of steps) if (s.dds.filter((d) => d.name === 'STEPLIB').length > 1) this.errors.push(`IEFC624I DUPLICATE STEPLIB IN STEP ${s.name}`);
    this.joblib = joblib;
    return steps;
  }

  // ------------------------------------------------------------------ main
  run() {
    const job = this.job;
    const startClock = Date.now();
    this.msglg.lines.push(`                    J E S 2  J O B  L O G  --  S Y S T E M  ${SYSNAME.split('').join(' ')}  --  N O D E  M I N I F R A M E`);
    this.msglg.lines.push('');
    this.msglg.lines.push(`${hhmmss()} ${job.id} ---- ${longDate()} ----`);
    let steps = [];
    try {
      steps = this.expand(job.jcl);
    } catch (e) {
      this.errors = (this.errors || []).concat([`IEFC690I JCL PROCESSING ERROR - ${e.message}`]);
    }
    if (this.errors.length) {
      for (const e of this.errors) { this.jesjcl.lines.push(`  ${e}`); this.msg(e); }
      this.log(`IEFC452I ${job.name} - JOB NOT RUN - JCL ERROR`);
      this.log(`$HASP395 ${pad(job.name, 8)} ENDED - JCL ERROR`);
      job.maxcc = 'JCL ERROR';
      return this.finish(startClock);
    }
    if (job.typrun === 'SCAN') {
      this.log(`$HASP395 ${pad(job.name, 8)} ENDED - TYPRUN=SCAN - NO ERRORS DETECTED`);
      job.maxcc = 'CC 0000';
      return this.finish(startClock);
    }
    this.log(`$HASP373 ${pad(job.name, 8)} STARTED - INIT 1    - CLASS ${job.cls || 'A'}        - SYS ${SYSNAME}`);
    this.log(`-                                         --TIMINGS (MINS.)--            ----PAGING COUNTS---`);
    this.log(`-JOBNAME  STEPNAME PROCSTEP    RC   EXCP    TCB    SRB  CLOCK   SERV  PG   PAGE   SWAP    VIO SWAPS`);
    let abended = false;
    let jclError = false;
    let maxRc = 0;
    let abendCode = null;
    for (const step of steps) {
      const label = `${pad(job.name, 8)} ${pad(step.name, 8)} ${pad(step.procstep, 8)}`;
      const decision = this.shouldRun(step, abended);
      if (!decision.run) {
        this.stepResults.push({ name: step.name, procstep: step.procstep, ran: false });
        this.msg(`${decision.msg.replace('#', `${job.name} ${step.name}${step.procstep ? ' ' + step.procstep : ''}`)}`);
        this.log(`-${label}  FLUSH      0    .00    .00     .0      0   0      0      0      0     0`);
        continue;
      }
      const t0 = Date.now();
      let alloc;
      try {
        alloc = this.allocate(step);
      } catch (e) {
        if (!(e instanceof JclError)) throw e;
        this.msg(e.message);
        this.msg(`IEF272I ${job.name} ${step.name}${step.procstep ? ' ' + step.procstep : ''} - STEP WAS NOT EXECUTED.`);
        this.log(`IEF453I ${job.name} - JOB FAILED - JCL ERROR - TIME=${hhmmss()}`);
        jclError = true;
        break;
      }
      let rc = 0, abend = null;
      try {
        rc = this.runProgram(step, alloc) ?? 0;
      } catch (e) {
        if (e instanceof Abend) {
          abend = e.code;
          this.reportAbend(step, alloc, e);
        } else {
          abend = 'S0C4';
          this.reportAbend(step, alloc, new Abend('S0C4', `PROGRAM CHECK - ${e.message}`));
          console.error(e);
        }
      }
      this.closeAll(alloc);
      const cpu = ((Date.now() - t0) / 60000).toFixed(2).slice(1);
      if (abend) {
        abended = true;
        abendCode = abendCode || abend;
        this.msg(`IEF450I ${label.replace(/\s+/g, ' ').trim()} - ABEND=${abend.startsWith('S') ? abend : 'S000'} ${abend.startsWith('U') ? abend : 'U0000'} REASON=00000000`);
        this.log(`-${label} *${abend.startsWith('S') ? abend.slice(1) : abend}  ${lpad(alloc.excp, 5)}  ${cpu}    .00     .0     ${lpad(alloc.excp * 7, 3)}   0      0      0      0     0`);
      } else {
        maxRc = Math.max(maxRc, rc);
        this.msg(`IEF142I ${label.replace(/\s+/g, ' ').trim()} - STEP WAS EXECUTED - COND CODE ${String(rc).padStart(4, '0')}`);
        this.log(`-${label}  ${lpad(String(rc).padStart(2, '0'), 4)}  ${lpad(alloc.excp, 5)}  ${cpu}    .00     .0     ${lpad(alloc.excp * 7, 3)}   0      0      0      0     0`);
      }
      this.disposition(alloc, !!abend);
      const ts = julian(new Date()).replace('.', '');
      this.msg(`IEF373I STEP/${pad(step.name, 8)}/START 20${ts}.${hhmmss(new Date(t0), '').slice(0, 4)}`);
      this.msg(`IEF032I STEP/${pad(step.name, 8)}/STOP  20${ts}.${hhmmss(new Date(), '').slice(0, 4)}`);
      this.msg(`        CPU:     0 HR  00 MIN  ${((Date.now() - t0) / 1000).toFixed(2).padStart(5, '0')} SEC    SRB:     0 HR  00 MIN  00.00 SEC`);
      this.stepResults.push({ name: step.name, procstep: step.procstep, ran: true, rc: abend ? 0 : rc, abend, alloc });
      if (!abend && this.jobCondHit(rc)) {
        this.msg(`IEF201I ${job.name} - JOB TERMINATED BECAUSE OF CONDITION CODES`);
        break;
      }
    }
    this.cleanupTemps();
    const name = pad(job.name, 8);
    if (jclError) { job.maxcc = 'JCL ERROR'; this.log(`$HASP395 ${name} ENDED - JCL ERROR`); }
    else if (abendCode) { job.maxcc = `ABEND ${abendCode}`; this.log(`$HASP395 ${name} ENDED - ABEND=${abendCode}`); }
    else { job.maxcc = `CC ${String(maxRc).padStart(4, '0')}`; this.log(`$HASP395 ${name} ENDED - RC=${String(maxRc).padStart(4, '0')}`); }
    return this.finish(startClock);
  }

  finish(startClock) {
    const ts = julian(this.now).replace('.', '');
    this.msg(`IEF375I  JOB/${pad(this.job.name, 8)}/START 20${ts}.${hhmmss(this.now, '').slice(0, 4)}`);
    this.msg(`IEF033I  JOB/${pad(this.job.name, 8)}/STOP  20${ts}.${hhmmss(new Date(), '').slice(0, 4)}`);
    const sysout = this.spool.reduce((n, s) => n + s.lines.length, 0);
    this.msglg.lines.push('------ JES2 JOB STATISTICS ------');
    this.msglg.lines.push(`  ${longDate(this.now).replace(/^\w+, /, '')} JOB EXECUTION DATE`);
    this.msglg.lines.push(`${lpad(this.job.jcl.length, 13)} CARDS READ`);
    this.msglg.lines.push(`${lpad(sysout, 13)} SYSOUT PRINT RECORDS`);
    this.msglg.lines.push(`${lpad(0, 13)} SYSOUT PUNCH RECORDS`);
    this.msglg.lines.push(`${lpad(Math.max(1, Math.ceil(sysout * 133 / 1024)), 13)} SYSOUT SPOOL KBYTES`);
    this.msglg.lines.push(`${lpad(((Date.now() - startClock) / 60000).toFixed(2), 13)} MINUTES EXECUTION TIME`);
    this.job.spool = this.spool.map((s) => ({ ...s, lines: s.lines.map((l) => String(l)) }));
    this.job.steps = this.stepResults.map(({ alloc, ...r }) => r);
    return this.job;
  }

  jobCondHit(rc) {
    const c = this.job.jobCond;
    if (!c) return false;
    const tests = Array.isArray(c) && Array.isArray(c[0]) ? c : [c];
    return tests.some((t) => Array.isArray(t) && condTest(Number(t[0]), String(t[1]), rc));
  }

  shouldRun(step, abended) {
    const condList = normalizeCond(step.cond);
    const even = condList.some((c) => c === 'EVEN');
    const only = condList.some((c) => c === 'ONLY');
    const ifUsesAbend = step.ifs.some((f) => /ABEND/i.test(f.expr));
    if (abended && !even && !only && !ifUsesAbend) return { run: false, msg: 'IEF272I # - STEP WAS NOT EXECUTED.' };
    if (!abended && only) return { run: false, msg: 'IEF202I # - STEP WAS NOT RUN BECAUSE OF CONDITION CODES' };
    for (const c of condList) {
      if (!Array.isArray(c)) continue;
      const [code, op, stepname] = c;
      const targets = this.stepResults.filter((r) => r.ran && !r.abend && (!stepname || r.name === stepname || r.procstep === stepname));
      if (targets.some((r) => condTest(Number(code), String(op), r.rc))) return { run: false, msg: 'IEF202I # - STEP WAS NOT RUN BECAUSE OF CONDITION CODES' };
    }
    for (const f of step.ifs) {
      let v;
      try { v = evalIf(f.expr, (s, p) => this.lookupStep(s, p)); } catch { v = false; }
      if (v !== f.want) return { run: false, msg: 'IEF206I # - STEP WAS NOT EXECUTED.' };
    }
    return { run: true };
  }

  lookupStep(stepname, procstep) {
    const ran = this.stepResults.filter((r) => r.ran);
    if (!stepname) {
      const rc = ran.filter((r) => !r.abend).reduce((m, r) => Math.max(m, r.rc), 0);
      const ab = ran.find((r) => r.abend);
      return { rc, abend: !!ab, abendcc: ab?.abend || '', run: true };
    }
    const r = this.stepResults.find((x) => (procstep ? x.name === stepname && x.procstep === procstep : (x.name === stepname || x.procstep === stepname)));
    if (!r) return { rc: 0, abend: false, abendcc: '', run: false };
    return { rc: r.rc ?? 0, abend: !!r.abend, abendcc: r.abend || '', run: !!r.ran };
  }

  // ------------------------------------------------------------------ allocation
  allocate(step) {
    const alloc = { step, dds: new Map(), toDelete: [], excp: 0, written: [] };
    const label = `${this.job.name} ${step.name}${step.procstep ? ' ' + step.procstep : ''}`;
    this.msg(`IEF236I ALLOC. FOR ${label}`);
    for (const dd of step.dds) {
      const entries = [dd, ...dd.concat].map((e) => this.allocOne(step, dd.name, e, label));
      const a = { name: dd.name, entries, kind: entries[0].kind };
      alloc.dds.set(dd.name, a);
      for (const e of entries) {
        if (e.kind === 'SYSOUT') this.msg(`IEF237I JES2 ALLOCATED TO ${dd.name}`);
        else if (e.kind === 'DUMMY') this.msg(`IEF237I DMY  ALLOCATED TO ${dd.name}`);
        else if (e.kind === 'INSTREAM') this.msg(`IEF237I JES2 ALLOCATED TO ${dd.name}`);
        else this.msg(`IEF237I ${VOLSER} ALLOCATED TO ${dd.name}`);
      }
    }
    return alloc;
  }

  resolveDsnName(raw, label, ddname) {
    let name = String(raw);
    if (name.startsWith('*.')) {
      const parts = name.slice(2).split('.');
      const ddn = parts.pop();
      const stepRef = parts.join('.');
      const r = [...this.stepResults].reverse().find((x) => x.alloc && (!stepRef || x.name === stepRef || x.procstep === stepRef || `${x.name}.${x.procstep}` === stepRef));
      const e = r?.alloc?.dds.get(ddn)?.entries[0];
      if (!e || !e.dsn) throw new JclError('IEF645I', `${label} ${ddname} - INVALID REFERBACK ${name}`);
      return { dsn: e.dsn, member: e.member, temp: e.temp };
    }
    const p = parseDsn(name);
    if (p.dsn.startsWith('&&')) {
      const key = p.dsn.slice(2);
      if (!this.temps.has(key)) {
        const d = this.now;
        this.temps.set(key, `SYS${julian(d).replace('.', '')}.T${hhmmss(d, '')}.RA000.${this.job.name}.${key.slice(0, 8)}`.replace(/\.\./g, '.'));
      }
      return { dsn: this.temps.get(key), member: p.member, temp: true };
    }
    return { dsn: p.dsn, member: p.member, temp: false };
  }

  allocOne(step, ddname, e, label) {
    const o = e.ops;
    const pos0 = o.pos[0];
    if (e.instream) return { kind: 'INSTREAM', records: e.instream };
    if (pos0 === 'DUMMY' || first(o.kw.DSN ?? o.kw.DSNAME) === 'NULLFILE') return { kind: 'DUMMY' };
    if (o.kw.SYSOUT !== undefined) {
      const sv = o.kw.SYSOUT;
      const cls = String(first(sv) || '*');
      const intrdr = Array.isArray(sv) && sv.includes('INTRDR');
      if (intrdr) return { kind: 'INTRDR', records: [] };
      const sp = this.addSpool(ddname, step.name, step.procstep);
      sp.cls = cls === '*' ? (this.job.msgclass || 'A') : cls;
      return { kind: 'SYSOUT', spool: sp };
    }
    const dsnRaw = o.kw.DSN ?? o.kw.DSNAME;
    const disp = [].concat(o.kw.DISP ?? []).map((x) => (x === '' ? '' : String(x)));
    let status = disp[0] || 'NEW';
    if (dsnRaw === undefined) {
      // no DSN: an unnamed temporary dataset
      if (status !== 'NEW' && status !== 'MOD') throw new JclError('IEF212I', `${label} ${ddname} - DATA SET NOT FOUND`);
    }
    const { dsn, member, temp } = dsnRaw === undefined ? this.resolveDsnName(`&&U${String(this.nextDsid++).slice(-5)}`, label, ddname) : this.resolveDsnName(first(dsnRaw), label, ddname);
    if (!validDsn(dsn)) throw new JclError('IEFC662I', `${label} ${ddname} - INVALID DATA SET NAME ${dsn}`);
    const exists = this.cat.exists(dsn);
    let normal = disp[1] || '';
    let abnormal = disp[2] || '';
    let created = false;
    if (status === 'MOD' && !exists) { status = 'NEW'; }
    if (status === 'NEW') {
      if (exists) throw new JclError('IEF253I', `${label} ${ddname} - DUPLICATE NAME ON DIRECT ACCESS VOLUME ${dsn}`);
      const dcb = subParams(o.kw.DCB);
      const like = o.kw.LIKE ? this.cat.get(String(first(o.kw.LIKE))) : null;
      const space = [].concat(o.kw.SPACE ?? []);
      const prim = Array.isArray(space[1]) ? space[1] : [];
      const dsorg = String(first(o.kw.DSORG) || dcb.DSORG || like?.dsorg || ((prim[2] && Number(prim[2]) > 0) || first(o.kw.DSNTYPE) === 'LIBRARY' || first(o.kw.DSNTYPE) === 'PDS' || member ? 'PO' : 'PS'));
      const recfm = String(first(o.kw.RECFM) || dcb.RECFM || like?.recfm || (ddname === 'SYSLMOD' ? 'U' : 'FB'));
      const lrecl = Number(first(o.kw.LRECL) || dcb.LRECL || like?.lrecl || (recfm === 'U' ? 0 : 80));
      this.cat.allocate(dsn, { dsorg, recfm, lrecl, blksize: Number(first(o.kw.BLKSIZE) || dcb.BLKSIZE || 0) || undefined, owner: this.job.owner, temp });
      created = true;
      if (!normal) normal = temp ? 'PASS' : 'DELETE';
      if (!abnormal) abnormal = normal === 'PASS' ? 'DELETE' : normal;
    } else {
      if (!exists) {
        throw new JclError('IEF212I', `${label} ${ddname} - DATA SET NOT FOUND`);
      }
      if (!normal) normal = temp ? 'PASS' : 'KEEP';
      if (!abnormal) abnormal = normal === 'PASS' ? 'KEEP' : normal;
    }
    if (member && !this.cat.isPds(dsn)) throw new JclError('IEF283I', `${label} ${ddname} - ${dsn} IS NOT PARTITIONED; MEMBER ${member} INVALID`);
    return { kind: 'DSN', dsn, member, status, normal, abnormal, created, temp, mod: disp[0] === 'MOD' };
  }

  disposition(alloc, abended) {
    for (const a of alloc.dds.values()) {
      for (const e of a.entries) {
        if (e.kind === 'INTRDR' && e.records.length) {
          const j = this.sys.jes.submit(e.records, this.job.owner, { source: 'INTRDR' });
          this.log(`$HASP100 ${pad(j.name, 8)} ON INTRDR                      FROM ${this.job.id} ${this.job.name}`);
          e.records = [];
        }
        if (e.kind === 'SYSOUT') {
          this.msg(`IEF285I   ${this.job.owner}.${this.job.name}.${this.job.id}.D${String(e.spool.id).padStart(7, '0')}.?          SYSOUT`);
          continue;
        }
        if (e.kind !== 'DSN') continue;
        const d = abended ? e.abnormal : e.normal;
        const shown = e.temp ? e.dsn : e.dsn;
        if (d === 'DELETE') {
          if (this.cat.exists(e.dsn)) this.cat.delete(e.dsn);
          this.msg(`IEF285I   ${pad(shown, 44)} DELETED`);
        } else if (d === 'PASS') {
          this.passed.add(e.dsn);
          this.msg(`IEF285I   ${pad(shown, 44)} PASSED`);
        } else if (d === 'CATLG' && e.created) {
          this.msg(`IEF285I   ${pad(shown, 44)} CATALOGED`);
        } else {
          this.msg(`IEF285I   ${pad(shown, 44)} ${e.created ? 'KEPT' : 'KEPT'}`);
        }
        this.msg(`IEF285I   VOL SER NOS= ${VOLSER}.`);
      }
    }
  }

  cleanupTemps() {
    for (const dsn of this.temps.values()) {
      if (this.cat.exists(dsn) && this.cat.get(dsn).temp) {
        this.cat.delete(dsn);
        this.msg(`IEF285I   ${pad(dsn, 44)} DELETED`);
      }
    }
  }

  // ------------------------------------------------------------------ data access for programs
  /** Open a DD for record I/O. Returns null when the DD is not allocated. */
  openFile(alloc, ddname, mode) {
    const a = alloc.dds.get(ddname);
    if (!a) return null;
    alloc.excp++;
    const e0 = a.entries[0];
    const self = this;
    if (mode === 'INPUT' || mode === 'I-O') {
      if (e0.kind === 'SYSOUT' || e0.kind === 'INTRDR') return null;
      let recs;
      if (mode === 'I-O') {
        if (e0.kind !== 'DSN') return null;
        recs = this.readEntry(e0, ddname);
        let pos = 0;
        return {
          read: () => (pos < recs.length ? recs[pos++] : null),
          rewrite: (r) => { if (pos === 0) return false; recs[pos - 1] = r; return true; },
          write: (r) => { recs.push(r); },
          close: () => { self.cat.write(e0.dsn, e0.member, recs, { user: self.job.owner }); },
        };
      }
      recs = a.entries.flatMap((e) => this.readEntry(e, ddname));
      let pos = 0;
      return { read: () => (pos < recs.length ? recs[pos++] : null), close() {} };
    }
    // OUTPUT / EXTEND
    if (e0.kind === 'DUMMY') return { write() {}, close() {} };
    if (e0.kind === 'INSTREAM') return null;
    if (e0.kind === 'SYSOUT') {
      return {
        write: (r) => {
          if (e0.spool.lines.length >= MAX_SYSOUT) throw new Abend('S722', `OUTPUT LIMIT EXCEEDED FOR ${ddname}`);
          e0.spool.lines.push(r.replace(/\s+$/, ''));
        },
        close() {},
      };
    }
    if (e0.kind === 'INTRDR') return { write: (r) => e0.records.push(r), close() {} };
    const append = mode === 'EXTEND' || e0.mod;
    const buf = [];
    let closed = false;
    const flush = () => {
      if (closed) return;
      closed = true;
      self.cat.write(e0.dsn, e0.member, buf, { append, user: self.job.owner });
    };
    alloc.written.push(flush);
    return {
      write: (r) => {
        if (buf.length >= MAX_RECORDS) throw new Abend('SB37', `END OF VOLUME - NO MORE SPACE FOR ${e0.dsn}`);
        buf.push(r);
      },
      close: flush,
    };
  }

  readEntry(e, ddname) {
    if (e.kind === 'INSTREAM') return e.records.map((r) => r);
    if (e.kind === 'DUMMY') return [];
    if (e.kind !== 'DSN') return [];
    const ent = this.cat.get(e.dsn);
    if (ent.dsorg === 'PO' && !e.member) {
      throw new Abend('S013', `IEC141I 013-${e.member ? '18' : '20'},IGG0191B,${this.job.name},${ddname},${e.dsn} - OPEN OF A PDS WITHOUT A MEMBER NAME`);
    }
    if (e.member && !this.cat.hasMember(e.dsn, e.member)) {
      throw new Abend('S013', `IEC141I 013-18,IGG0191B,${this.job.name},${ddname},${e.dsn}(${e.member}) - MEMBER NOT FOUND`);
    }
    return this.cat.read(e.dsn, e.member);
  }

  closeAll(alloc) { for (const f of alloc.written) f(); }

  /** Build the context object that utility programs receive. */
  context(step, alloc) {
    const self = this;
    return {
      sys: this.sys,
      catalog: this.cat,
      db: this.sys.db,
      jes: this.sys.jes,
      job: this.job,
      step,
      parm: step.parm || '',
      owner: this.job.owner,
      dd: (n) => alloc.dds.get(n) || null,
      has: (n) => alloc.dds.has(n),
      read: (n) => {
        const a = alloc.dds.get(n);
        if (!a) return null;
        alloc.excp++;
        return a.entries.flatMap((e) => self.readEntry(e, n));
      },
      open: (n, mode) => self.openFile(alloc, n, mode),
      /** Write records to a DD (replacing contents of a dataset unless DISP=MOD). */
      write: (n, recs) => {
        const h = self.openFile(alloc, n, 'OUTPUT');
        if (!h) return false;
        for (const r of recs) h.write(r);
        h.close();
        return true;
      },
      print: (n, lines) => {
        const h = self.openFile(alloc, n, 'OUTPUT');
        if (!h) return false;
        for (const l of [].concat(lines)) h.write(l);
        return true;
      },
      log: (m) => self.log(m),
      msg: (m) => self.msg(m),
      loadModule: (name) => self.loadModule(alloc, name),
      runCobol: (prog, opts = {}) => self.runCobol(step, alloc, prog, opts),
      entryOf: (n) => alloc.dds.get(n)?.entries[0] || null,
    };
  }

  loadModule(alloc, name) {
    const libs = [];
    const add = (a) => { if (a) for (const e of a.entries || []) if (e.kind === 'DSN') libs.push(e.dsn); };
    add(alloc.dds.get('STEPLIB'));
    if (!alloc.dds.get('STEPLIB') && this.joblib) {
      for (const e of [this.joblib, ...this.joblib.concat]) {
        const d = first(e.ops.kw.DSN ?? e.ops.kw.DSNAME);
        if (d) libs.push(parseDsn(String(d)).dsn);
      }
    }
    libs.push('SYS1.LINKLIB');
    for (const lib of libs) {
      if (this.cat.exists(lib) && this.cat.hasMember(lib, name)) {
        const prog = fromRecords(this.cat.read(lib, name));
        if (prog) return prog;
      }
    }
    return null;
  }

  runProgram(step, alloc) {
    const ctx = this.context(step, alloc);
    let pgm = String(step.pgm || '');
    if (pgm.startsWith('*.')) {
      const { dsn, member } = this.resolveDsnName(pgm, '', 'PGM');
      if (!member || !this.cat.hasMember(dsn, member)) throw new Abend('S806', `MODULE NOT FOUND - ${pgm}`);
      const prog = fromRecords(this.cat.read(dsn, member));
      if (!prog) throw new Abend('S706', `MODULE ${member} IS NOT EXECUTABLE`);
      return this.runCobol(step, alloc, prog);
    }
    const sysProg = PROGRAMS[pgm];
    if (sysProg) return sysProg(ctx);
    const prog = this.loadModule(alloc, pgm);
    if (!prog) {
      this.log(`CSV003I REQUESTED MODULE ${pgm} NOT FOUND`);
      this.log(`CSV028I ABEND806-04  JOBNAME=${this.job.name}  STEPNAME=${step.name}`);
      throw new Abend('S806', `MODULE ${pgm} NOT FOUND`);
    }
    return this.runCobol(step, alloc, prog);
  }

  runCobol(step, alloc, prog, { db2 = false, parm } = {}) {
    const self = this;
    let sysin = null;
    let partial = '';
    const sysoutHandle = () => {
      if (!this._sysout || this._sysoutAlloc !== alloc) {
        this._sysoutAlloc = alloc;
        let h = this.openFile(alloc, 'SYSOUT', 'OUTPUT');
        if (!h) {
          const sp = this.addSpool('SYSOUT', step.name, step.procstep);
          alloc.dds.set('SYSOUT', { name: 'SYSOUT', entries: [{ kind: 'SYSOUT', spool: sp }] });
          h = this.openFile(alloc, 'SYSOUT', 'OUTPUT');
        }
        this._sysout = h;
      }
      return this._sysout;
    };
    const timeLimit = Number(first(this.job.time)) || 0;
    const env = {
      openFile: (dd, mode) => self.openFile(alloc, dd, mode),
      display: (text, upon, noAdv) => {
        if (upon === 'CONSOLE' || upon === 'SYSPUNCH') { self.log(`+${text}`); return; }
        partial += text;
        if (noAdv) return;
        sysoutHandle().write(partial);
        partial = '';
      },
      acceptLine: () => {
        if (!sysin) {
          const a = alloc.dds.get('SYSIN');
          sysin = a ? a.entries.flatMap((e) => self.readEntry(e, 'SYSIN')) : [];
        }
        return sysin.length ? sysin.shift() : null;
      },
      db: this.sys.db,
      loadProgram: (name) => prog.statics?.[name] || self.loadModule(alloc, name),
      counter: { n: 0 },
      maxSteps: timeLimit > 0 && timeLimit < 1440 ? Math.max(100000, timeLimit * 2000000) : 5000000,
      programs: new Map(),
      parm: parm ?? step.parm ?? '',
      db2,
    };
    const p = new CobolProgram(prog, env);
    try {
      return p.run();
    } finally {
      if (partial) sysoutHandle().write(partial);
    }
  }

  reportAbend(step, alloc, e) {
    const code = e.code;
    const sys = code.startsWith('S') ? code.slice(1) : null;
    const where = e.program ? `From compile unit ${e.program} at entry point ${e.program} at statement ${e.line} at compile unit offset +${(e.line * 22 + 0x100).toString(16).toUpperCase().padStart(8, '0')}.` : '';
    const leMsg = {
      '0C7': 'CEE3207S The system detected a data exception (System Completion Code=0C7).',
      '0CB': 'CEE3211S The system detected a decimal-divide exception (System Completion Code=0CB).',
      '0C4': 'CEE3204S The system detected a protection exception (System Completion Code=0C4).',
      '322': 'IEA995I TIME LIMIT EXCEEDED (System Completion Code=322).',
      '806': null,
    }[sys];
    let h = null;
    try { h = this.openFile(alloc, 'SYSOUT', 'OUTPUT') || this.openFile(alloc, 'CEEDUMP', 'OUTPUT'); } catch { h = null; }
    const lines = [];
    if (leMsg && e.program) lines.push(leMsg, `         ${where}`);
    else if (code.startsWith('U')) lines.push(`${e.reason}`, where ? `         ${where}` : '');
    else lines.push(`${code} ${e.reason}`);
    if (h) { for (const l of lines.filter(Boolean)) { try { h.write(l); } catch { /* ignore */ } } }
    if (sys) {
      this.log(`IEA995I SYMPTOM DUMP OUTPUT  ${e.reason ? '' : ''}`);
      this.log(`  SYSTEM COMPLETION CODE=${sys}  REASON CODE=00000000`);
      this.log(`   TIME=${hhmmss()}  SEQ=00042  CPU=0000  ASID=0029`);
      if (e.program) this.log(`   PSW AT TIME OF ERROR  078D1000   ${(0x10000000 + e.line * 22).toString(16).toUpperCase()}  ILC 6  INTC ${sys === '0C7' ? '07' : sys === '0CB' ? '0B' : '04'}`);
      if (e.program) this.log(`     ACTIVE LOAD MODULE           ADDRESS=00007000  OFFSET=${(e.line * 22).toString(16).toUpperCase().padStart(8, '0')}`);
      this.log(`     NAME=${e.program || step.pgm}`);
      this.log(`   ${e.reason}`.slice(0, 120));
    } else {
      this.log(`${e.reason}`.slice(0, 120));
    }
  }
}

function flatParm(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' && !Array.isArray(x) ? Object.entries(x).map(([k, y]) => `${k}=${y}`).join(',') : flatParm(x))).join(',');
  return String(v ?? '');
}

function flatKw(kw) {
  const o = {};
  for (const [k, v] of Object.entries(kw)) o[k] = flatParm(v);
  return o;
}

function mergeOverride(base, over) {
  const kw = { ...base.kw };
  for (const [k, v] of Object.entries(over.kw)) {
    if (v === '' || (Array.isArray(v) && v.length === 0)) delete kw[k];
    else kw[k] = v;
  }
  let pos = base.pos;
  if (over.pos.length && over.pos[0] !== '') pos = over.pos;
  if (over.kw.DSN || over.kw.DSNAME || over.kw.SYSOUT !== undefined) {
    pos = over.pos;
    if (over.kw.SYSOUT !== undefined) { delete kw.DSN; delete kw.DSNAME; delete kw.DISP; }
    if (over.kw.DSN || over.kw.DSNAME) delete kw.SYSOUT;
  }
  return { pos, kw };
}

function normalizeCond(c) {
  if (c === undefined || c === null || c === '') return [];
  if (!Array.isArray(c)) return [c];
  // COND=(4,LT) or COND=((4,LT),(8,EQ,STEP1)) or COND=EVEN / COND=((4,LT),EVEN)
  if (c.length && !Array.isArray(c[0]) && /^\d+$/.test(String(c[0]))) return [c];
  return c;
}

function condTest(code, op, rc) {
  switch (op) {
    case 'GT': return code > rc;
    case 'GE': return code >= rc;
    case 'EQ': return code === rc;
    case 'NE': return code !== rc;
    case 'LT': return code < rc;
    case 'LE': return code <= rc;
  }
  return false;
}
