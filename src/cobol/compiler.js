// COBOL compiler driver: preprocess, tokenize, parse, and produce a listing + object deck.
import zlib from 'node:zlib';
import { preprocess, tokenize } from './lexer.js';
import { CobolParser, ParseError } from './parser.js';
import { hhmmss, ymd } from '../util.js';

export const COMPILER_NAME = 'MiniFrame COBOL Compiler V1R1';
const SEV_RC = { I: 0, W: 4, E: 8, S: 12, U: 16 };
const SEV_ID = { I: 'I', W: 'W', E: 'E', S: 'S', U: 'U' };

/**
 * Compile COBOL source.
 * @param {string[]} source records
 * @param {(name:string)=>string[]|null} getCopy copybook resolver (SYSLIB)
 * @returns {{ rc:number, program:object|null, listing:string[], diags:object[] }}
 */
export function compile(source, getCopy = () => null, { options = '' } = {}) {
  const diags = [];
  const pre = preprocess(source, getCopy);
  diags.push(...pre.errors);
  let program = null;
  let parser = null;
  try {
    const toks = tokenize(pre.lines, diags);
    parser = new CobolParser(toks, diags);
    program = parser.parseProgram();
  } catch (e) {
    if (e instanceof ParseError) diags.push({ line: e.line, sev: 'U', msg: e.message + ' Compilation was terminated.' });
    else diags.push({ line: 0, sev: 'U', msg: `Internal compiler error: ${e.message}` });
  }
  let rc = 0;
  for (const d of diags) rc = Math.max(rc, SEV_RC[d.sev] ?? 12);
  if (program) program.compiled = new Date().toISOString();
  const listing = makeListing(source, pre.lines, diags, program, parser, rc, options);
  return { rc, program: rc >= 12 ? null : program, listing, diags };
}

function msgId(d, i) {
  const n = 1000 + ((d.msg.length * 7 + i) % 9000);
  return `MFC${String(n).padStart(4, '0')}-${SEV_ID[d.sev] || 'S'}`;
}

function makeListing(source, lines, diags, program, parser, rc, options) {
  const out = [];
  const date = ymd();
  const time = hhmmss(new Date(), ':');
  const head = (title) => `1${COMPILER_NAME.padEnd(40)}${(program?.id || '').padEnd(10)}${title.padEnd(30)}Date ${date} Time ${time}`;
  out.push(head(''));
  out.push(' Invocation parameters:');
  out.push(`  ${options || 'RENT,APOST,MAP,XREF(SHORT)'}`);
  out.push(' Options in effect:');
  out.push('    NOADV  APOST  ARITH(COMPAT)  NODYNAM  LIB  NOSSRANGE  TRUNC(STD)');
  out.push('');
  out.push(head('Source listing'));
  out.push('   LineID  PL SL  ----+-*A-1-B--+----2----+----3----+----4----+----5----+----6----+----7-|--+----8');
  let n = 0;
  const byLine = new Map();
  diags.forEach((d, i) => {
    if (!byLine.has(d.line)) byLine.set(d.line, []);
    byLine.get(d.line).push({ ...d, id: msgId(d, i) });
  });
  const printed = new Set();
  for (const l of lines) {
    n++;
    const tag = l.copy ? 'C' : ' ';
    out.push(`   ${String(n).padStart(6, '0')}${tag}    ${l.text.replace(/\s+$/, '')}`);
    if (!l.copy && byLine.has(l.src) && !printed.has(l.src)) {
      printed.add(l.src);
      for (const d of byLine.get(l.src)) out.push(`==${String(n).padStart(6, '0')}==> ${d.id} ${d.msg}`);
    }
  }
  out.push('');
  if (program) {
    out.push(head('Data Division Map'));
    out.push(' Data Definition Attribute codes: G=Group  X=Alphanumeric  9=Numeric  E=Numeric-edited');
    out.push('   Source   Hierarchy and                         Base       Displ     Asmblr Data       Data Def');
    out.push('   LineID   Data Name                             Locator    Structure Definition        Attributes');
    for (const it of program.items) {
      if (it.level === 88 || it.isIndex) continue;
      const indent = ' '.repeat(Math.min(10, it.level === 1 || it.level === 77 ? 0 : Math.round(it.level / 5) * 2));
      const name = `${indent}${String(it.level).padStart(2, '0')}  ${it.name}`.padEnd(42);
      const base = it.section === 'LK' ? 'BLL=0001' : it.fd ? 'BLF=0000' : 'BLW=0000';
      const disp = String((it.rootOff ?? 0) + it.off).padStart(9, '0');
      const def = it.cat === 'G' ? `DS 0CL${it.size}` : `DS ${it.size}C`;
      out.push(`          ${name}${base}   ${disp.slice(-9)} ${def.padEnd(18)}${it.cat || ''}${it.occurs ? ' O' : ''}`);
    }
    out.push('');
  }
  out.push(head('Messages'));
  if (!diags.length) out.push(' No messages were issued.');
  else {
    out.push('   Message    Message ID        Message Text');
    out.push('    LineID');
    diags.forEach((d, i) => out.push(`   ${String(d.line).padStart(6, '0')}     ${msgId(d, i)}       ${d.msg}`));
  }
  const counts = { I: 0, W: 0, E: 0, S: 0, U: 0 };
  for (const d of diags) counts[d.sev] = (counts[d.sev] || 0) + 1;
  out.push('');
  out.push(` Messages    Total    Informational    Warning    Error    Severe    Terminating`);
  out.push(` Printed:  ${String(diags.length).padStart(6)}  ${String(counts.I).padStart(15)}  ${String(counts.W).padStart(9)}  ${String(counts.E).padStart(7)}  ${String(counts.S).padStart(8)}  ${String(counts.U).padStart(13)}`);
  out.push(`* Statistics for COBOL program ${program?.id || '?'}:`);
  out.push(`*    Source records = ${source.length}`);
  out.push(`*    Data Division statements = ${parser?.stats.data ?? 0}`);
  out.push(`*    Procedure Division statements = ${parser?.stats.proc ?? 0}`);
  out.push(`* End of compilation 1,  program ${program?.id || '?'},  highest severity ${rc}.`);
  out.push(`  Return code ${rc}`);
  return out;
}

// ----------------------------------------------------------------------- object / load module format
// The program is JSON, deflated, base64'd and chopped into 80 byte records, so browsing a
// load library shows something suitably unreadable.

export function toRecords(kind, program) {
  const json = JSON.stringify(program);
  const b64 = zlib.deflateSync(Buffer.from(json, 'utf8')).toString('base64');
  const recs = [`${kind} V1 ${program.id.padEnd(8)} ${new Date().toISOString()}`];
  for (let i = 0; i < b64.length; i += 80) recs.push(b64.slice(i, i + 80));
  return recs;
}

export function fromRecords(recs) {
  if (!recs?.length) return null;
  const head = recs[0];
  if (!/^(MFOBJ|MFLOAD) V1 /.test(head)) return null;
  try {
    const b64 = recs.slice(1).join('');
    return JSON.parse(zlib.inflateSync(Buffer.from(b64, 'base64')).toString('utf8'));
  } catch {
    return null;
  }
}

export function recordKind(recs) {
  return /^(MFOBJ|MFLOAD) V1 /.exec(recs?.[0] || '')?.[1] || null;
}
