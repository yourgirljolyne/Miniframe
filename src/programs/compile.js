// IGYCRCTL (COBOL compiler), the binder (IEWL/HEWL), and a pass-through DB2 precompiler.
import { compile, toRecords, fromRecords, recordKind } from '../cobol/compiler.js';
import { hhmmss, ymd, pad } from '../util.js';

/** Copybook resolver over the SYSLIB concatenation. */
function syslibResolver(ctx, dd = 'SYSLIB') {
  const a = ctx.dd(dd);
  const libs = a ? a.entries.filter((e) => e.kind === 'DSN').map((e) => e.dsn) : [];
  return (name) => {
    for (const lib of libs) if (ctx.catalog.isPds(lib) && ctx.catalog.hasMember(lib, name)) return ctx.catalog.read(lib, name);
    return null;
  };
}

export function igycrctl(ctx) {
  const src = ctx.read('SYSIN');
  if (!src) {
    ctx.print('SYSPRINT', [' IGYOS4003-E THE "SYSIN" DATA SET COULD NOT BE OPENED. COMPILATION WAS TERMINATED.']);
    return 16;
  }
  const res = compile(src, syslibResolver(ctx), { options: ctx.parm });
  ctx.print('SYSPRINT', res.listing);
  if (res.program && ctx.has('SYSLIN')) ctx.write('SYSLIN', toRecords('MFOBJ', res.program));
  return res.rc;
}

export function binder(ctx) {
  const out = [];
  const d = new Date();
  out.push(`1MiniFrame Binder V1R1     ${ymd(d)} ${hhmmss(d, ':')}`);
  out.push(` IEW2278I B352 INVOCATION PARAMETERS - ${ctx.parm || 'LIST,XREF,MAP'}`);
  const syslin = ctx.read('SYSLIN');
  if (!syslin) { out.push(' IEW2302E 1031 THE PRIMARY INPUT DATA SET SYSLIN COULD NOT BE OPENED.'); ctx.print('SYSPRINT', out); return 12; }
  // split into decks and control statements
  const decks = [];
  const controls = [];
  let cur = null;
  for (const r of syslin) {
    if (/^(MFOBJ|MFLOAD) V1 /.test(r)) { cur = [r]; decks.push(cur); continue; }
    if (/^\s+(NAME|INCLUDE|ENTRY|MODE|ALIAS|SETCODE|LIBRARY|ORDER|CHANGE|REPLACE|SETOPT)\b/i.test(r)) { cur = null; controls.push(r.trim()); continue; }
    if (cur) cur.push(r);
  }
  let rc = 0;
  let name = null;
  const includes = [];
  for (const c of controls) {
    out.push(` IEW2322I 1220  1    ${c}`);
    let m;
    if ((m = /^NAME\s+([A-Z0-9#@$]+)/i.exec(c))) name = m[1].toUpperCase();
    else if ((m = /^INCLUDE\s+([A-Z0-9#@$]+)\(([^)]+)\)/i.exec(c))) for (const mem of m[2].split(',')) includes.push({ dd: m[1].toUpperCase(), mem: mem.trim().toUpperCase() });
  }
  const programs = decks.map((dk) => fromRecords(dk)).filter(Boolean);
  for (const inc of includes) {
    const a = ctx.dd(inc.dd);
    let found = null;
    for (const e of a?.entries || []) {
      if (e.kind === 'DSN' && ctx.catalog.hasMember(e.dsn, inc.mem)) { found = fromRecords(ctx.catalog.read(e.dsn, inc.mem)); if (found) break; }
    }
    if (!found) { out.push(` IEW2454W 9203 SYMBOL ${inc.mem} UNRESOLVED.  MEMBER COULD NOT BE INCLUDED FROM THE DESIGNATED CALL LIBRARY.`); rc = Math.max(rc, 4); continue; }
    programs.push(found);
  }
  if (!programs.length) { out.push(' IEW2456E 9207 NO OBJECT MODULES OR LOAD MODULES WERE FOUND IN THE INPUT.'); ctx.print('SYSPRINT', out); return 12; }
  const main = programs[0];
  const statics = { ...(main.statics || {}) };
  for (const p of programs.slice(1)) { statics[p.id] = p; Object.assign(statics, p.statics || {}); delete p.statics; }
  const mod = { ...main, statics };
  const lm = ctx.entryOf('SYSLMOD');
  if (!lm || lm.kind !== 'DSN') { out.push(' IEW2735S DDNAME SYSLMOD IS NOT ALLOCATED.'); ctx.print('SYSPRINT', out); return 12; }
  const member = name || lm.member;
  if (!member) { out.push(' IEW2735S 5150 MEMBER NAME FOR SYSLMOD WAS NOT SPECIFIED.'); ctx.print('SYSPRINT', out); return 12; }
  if (!ctx.catalog.isPds(lm.dsn)) { out.push(` IEW2735S SYSLMOD ${lm.dsn} IS NOT A LIBRARY.`); ctx.print('SYSPRINT', out); return 12; }
  ctx.catalog.write(lm.dsn, member, toRecords('MFLOAD', mod), { user: ctx.owner });
  const unresolved = findCalls(main).filter((c) => !statics[c]);
  for (const u of unresolved) out.push(` IEW2454W 9203 SYMBOL ${u} UNRESOLVED (RESOLVED DYNAMICALLY AT RUN TIME).`);
  if (unresolved.length) rc = Math.max(rc, 0);
  out.push('');
  out.push('                         *** M O D U L E  M A P ***');
  out.push(`  ${pad('CLASS  B_TEXT', 40)} LENGTH = ${String(main.wsSize.toString(16).toUpperCase()).padStart(8, '0')}`);
  for (const p of [main, ...Object.values(statics)]) out.push(`           ${pad(p.id, 8)}     CSECT     ${String(p.wsSize).padStart(8, '0')}`);
  out.push('');
  out.push(' SAVE OPERATION SUMMARY:');
  out.push(`  MEMBER NAME         ${member}`);
  out.push(`  LOAD LIBRARY        ${lm.dsn}`);
  out.push('  PROGRAM TYPE        LOAD MODULE');
  out.push('  AUTHORIZATION CODE  0');
  out.push('  AMODE               31');
  out.push('  RMODE               ANY');
  out.push(` IEW2008I 0F03 PROCESSING COMPLETED.  RETURN CODE =  ${rc}.`);
  ctx.print('SYSPRINT', out);
  return rc;
}

function findCalls(prog) {
  const found = new Set();
  const walk = (x) => {
    if (!x || typeof x !== 'object') return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.op === 'CALL' && x.prog?.k === 'str') found.add(x.prog.s.trim().toUpperCase());
    for (const v of Object.values(x)) if (typeof v === 'object') walk(v);
  };
  walk(prog.paras);
  return [...found];
}

export function dsnhpc(ctx) {
  const src = ctx.read('SYSIN') || [];
  ctx.print('SYSPRINT', [
    '1MiniFrame SQL precompiler',
    ' DSNH000I PRECOMPILE NOT REQUIRED - EXEC SQL IS TRANSLATED BY THE COBOL COMPILER.',
    ` DSNH001I ${src.length} SOURCE RECORDS PASSED THROUGH TO SYSCIN.`,
  ]);
  if (ctx.has('SYSCIN')) ctx.write('SYSCIN', src);
  const dbrm = ctx.entryOf('DBRMLIB');
  if (dbrm?.kind === 'DSN' && dbrm.member) ctx.catalog.write(dbrm.dsn, dbrm.member, ['DBRM PLACEHOLDER - SQL IS BOUND AT RUN TIME'], { user: ctx.owner });
  return 0;
}

export { recordKind };
