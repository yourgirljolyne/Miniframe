// IEFBR14, IEBGENER, IEBCOPY
import { ymd, pad } from '../util.js';
import { splitTopLevel } from '../util.js';

export function iefbr14() { return 0; }

export function iebgener(ctx) {
  const head = `DATA SET UTILITY - GENERATE${' '.repeat(54)}PAGE 0001`;
  const out = [head];
  const sysin = ctx.read('SYSIN') || [];
  const ctl = sysin.filter((l) => l.trim() && !l.startsWith('*'));
  for (const l of ctl) out.push(' ' + l);
  if (!ctx.has('SYSUT1')) { out.push('IEB311I CONFLICTING PARAMETERS IN INPUT DCB - SYSUT1 NOT DEFINED'); ctx.print('SYSPRINT', out); return 12; }
  if (!ctx.has('SYSUT2')) { out.push('IEB311I CONFLICTING PARAMETERS IN OUTPUT DCB - SYSUT2 NOT DEFINED'); ctx.print('SYSPRINT', out); return 12; }
  const recs = ctx.read('SYSUT1');
  const h = ctx.open('SYSUT2', 'OUTPUT');
  for (const r of recs) h.write(r);
  h.close();
  out.push('PROCESSING ENDED AT EOD');
  ctx.print('SYSPRINT', out);
  return 0;
}

/** Parse IEBCOPY control statements. */
function parseCopyControl(lines) {
  const stmts = [];
  let cur = '';
  for (const raw of lines) {
    const l = raw.slice(0, 71).replace(/\s+$/, '');
    if (!l.trim() || l.trim().startsWith('*')) continue;
    if (cur) cur += l.trim(); else cur = l.trim();
    if (!cur.endsWith(',')) { stmts.push(cur); cur = ''; }
  }
  if (cur) stmts.push(cur);
  return stmts.map((s) => {
    const m = /^(?:[A-Z0-9#@$]+\s+)?(COPY|C|SELECT|S|EXCLUDE|E|COPYMOD|CM)\s+(.*)$/i.exec(s);
    if (!m) return { verb: 'BAD', text: s };
    let verb = m[1].toUpperCase();
    verb = { C: 'COPY', S: 'SELECT', E: 'EXCLUDE', CM: 'COPY', COPYMOD: 'COPY' }[verb] || verb;
    const params = {};
    for (const part of splitTopLevel(m[2].replace(/\s+.*$/, ''))) {
      const eq = part.indexOf('=');
      if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1);
    }
    return { verb, params, text: s };
  });
}

function listItems(v) {
  if (!v) return [];
  let s = v.trim();
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1);
  return splitTopLevel(s).map((x) => {
    x = x.trim();
    if (x.startsWith('(')) {
      const parts = x.slice(1, -1).split(',');
      return { name: parts[0].toUpperCase(), newname: (parts[1] || '').toUpperCase() || null, replace: /R/i.test(parts[2] || '') };
    }
    return { name: x.toUpperCase(), newname: null, replace: false };
  });
}

export function iebcopy(ctx) {
  const out = [`${pad('IEBCOPY MESSAGES AND CONTROL STATEMENTS', 70)}PAGE    1`];
  const stmts = parseCopyControl(ctx.read('SYSIN') || []);
  let rc = 0;
  const groups = [];
  for (const s of stmts) {
    out.push(`         ${s.text}`);
    if (s.verb === 'COPY') groups.push({ copy: s, select: [], exclude: [] });
    else if (s.verb === 'SELECT' && groups.length) groups[groups.length - 1].select.push(...listItems(s.params.MEMBER || s.params.M));
    else if (s.verb === 'EXCLUDE' && groups.length) groups[groups.length - 1].exclude.push(...listItems(s.params.MEMBER || s.params.M).map((x) => x.name));
    else { out.push('IEB1099E INVALID CONTROL STATEMENT'); rc = 8; }
  }
  if (!groups.length) { out.push('IEB1140W NO COPY STATEMENT FOUND'); ctx.print('SYSPRINT', out); return Math.max(rc, 4); }
  for (const g of groups) {
    const outdd = (g.copy.params.OUTDD || g.copy.params.O || '').toUpperCase();
    const indds = listItems(g.copy.params.INDD || g.copy.params.I).map((x) => ({ dd: x.name, replace: x.replace || /,R\)?$/.test(g.copy.params.INDD || '') }));
    const oe = ctx.entryOf(outdd);
    if (!oe || oe.kind !== 'DSN' || !ctx.catalog.isPds(oe.dsn)) { out.push(`IEB120I ${outdd} VALIDATION ERROR - OUTPUT DD MISSING OR NOT PARTITIONED`); rc = Math.max(rc, 8); continue; }
    for (const ind of indds) {
      const ie = ctx.entryOf(ind.dd);
      if (!ie || ie.kind !== 'DSN' || !ctx.catalog.isPds(ie.dsn)) { out.push(`IEB120I ${ind.dd} VALIDATION ERROR - INPUT DD MISSING OR NOT PARTITIONED`); rc = Math.max(rc, 8); continue; }
      out.push(`IEB167I FOLLOWING MEMBER(S) COPIED FROM INPUT DATA SET REFERENCED BY ${ind.dd}`);
      const members = ctx.catalog.members(ie.dsn).map((m) => m.name);
      const wanted = g.select.length ? g.select : members.map((name) => ({ name, newname: null, replace: false }));
      for (const w of wanted) {
        if (g.exclude.includes(w.name)) continue;
        if (!members.includes(w.name)) { out.push(`IEB177I ${w.name} WAS SELECTED BUT NOT FOUND`); rc = Math.max(rc, 4); continue; }
        const target = w.newname || w.name;
        if (ctx.catalog.hasMember(oe.dsn, target) && !(w.replace || ind.replace)) {
          out.push(`IEB153I ${pad(target, 8)} HAS NOT BEEN COPIED BECAUSE OF DUPLICATE NAME (USE R TO REPLACE)`);
          rc = Math.max(rc, 4);
          continue;
        }
        ctx.catalog.write(oe.dsn, target, ctx.catalog.read(ie.dsn, w.name), { user: ctx.owner });
        out.push(`IEB154I ${pad(target, 8)} HAS BEEN SUCCESSFULLY ${ctx.catalog.hasMember(oe.dsn, target) && (w.replace || ind.replace) ? 'COPIED AND IS A NEW NAME OR REPLACED' : 'COPIED'}`);
      }
    }
    out.push(`IEB144I THERE ARE 12 UNUSED TRACKS IN OUTPUT DATA SET REFERENCED BY ${outdd}`);
  }
  out.push(`IEB147I END OF JOB - ${rc} WAS HIGHEST SEVERITY CODE`);
  ctx.print('SYSPRINT', out);
  return rc;
}

export { ymd };
