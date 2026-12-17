// IKJEFT01: TSO in batch, including the DSN command processor (DSN SYSTEM / RUN PROGRAM / END).
import { TsoSession, tsoTokens } from '../tso/commands.js';
import { fromRecords } from '../cobol/compiler.js';
import { parseDsn } from '../util.js';
import { PROGRAMS } from './index.js';

function joinContinuations(lines) {
  const out = [];
  let cur = '';
  for (const raw of lines) {
    let l = raw.slice(0, 72).replace(/\s+$/, '');
    const cont = /[-+]$/.test(l);
    if (cont) l = l.slice(0, -1);
    cur += (cur ? ' ' : '') + l.trim();
    if (!cont) { if (cur.trim()) out.push(cur.trim()); cur = ''; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function ikjeft01(ctx) {
  const out = [];
  const tso = new TsoSession(ctx.sys, ctx.owner);
  let maxrc = 0;
  let dsn = false;
  const cmds = joinContinuations(ctx.read('SYSTSIN') || []);
  out.push('READY');
  for (const cmd of cmds) {
    out.push(`  ${cmd}`);
    const toks = tsoTokens(cmd);
    const verb = (toks[0] || '').toUpperCase();
    if (!dsn && verb === 'DSN') { dsn = true; out.push('DSN'); continue; }
    if (dsn) {
      if (verb === 'END') { dsn = false; out.push('READY'); continue; }
      if (verb === 'RUN') {
        const arg = (n) => { const t = toks.find((x) => new RegExp(`^${n}\\(`, 'i').test(x)); return t ? t.slice(t.indexOf('(') + 1, -1) : null; };
        const pgm = (arg('PROGRAM') || arg('PROG') || arg('PGM') || '').replace(/'/g, '').toUpperCase();
        const lib = arg('LIBRARY') || arg('LIB');
        const parms = (arg('PARMS') || arg('PARM') || '').replace(/^'|'$/g, '');
        if (PROGRAMS[pgm] && !(lib && ctx.catalog.hasMember(parseDsn(lib).dsn, pgm))) {
          const rc = PROGRAMS[pgm](ctx);
          maxrc = Math.max(maxrc, rc);
          out.push('DSN');
          continue;
        }
        let prog = null;
        if (lib) {
          const l = parseDsn(lib).dsn;
          if (ctx.catalog.hasMember(l, pgm)) prog = fromRecords(ctx.catalog.read(l, pgm));
        }
        if (!prog) prog = ctx.loadModule(pgm);
        if (!prog) {
          out.push(`DSNE104I PROGRAM ${pgm} NOT FOUND IN ${lib || 'STEPLIB'}`);
          maxrc = Math.max(maxrc, 12);
          out.push('DSN');
          continue;
        }
        const rc = ctx.runCobol(prog, { db2: true, parm: parms });
        if (rc) out.push(`DSN2004I PROGRAM ${pgm} ENDED WITH RETURN CODE ${rc}`);
        maxrc = Math.max(maxrc, rc);
        out.push('DSN');
        continue;
      }
      if (verb === 'BIND' || verb === 'FREE' || verb === 'REBIND') { out.push(`DSNT254I DSNTBCM2 ${verb} OPTIONS ACCEPTED - SQL IS BOUND DYNAMICALLY`); out.push('DSN'); continue; }
      out.push(`DSNE118E ${verb} NOT VALID COMMAND`);
      maxrc = Math.max(maxrc, 8);
      out.push('DSN');
      continue;
    }
    if (verb === 'END') break;
    const r = tso.run(cmd);
    out.push(...r.lines);
    maxrc = Math.max(maxrc, r.rc);
    out.push('READY');
  }
  if (dsn) out.push('READY');
  out.push('END');
  ctx.print('SYSTSPRT', out);
  return maxrc;
}
