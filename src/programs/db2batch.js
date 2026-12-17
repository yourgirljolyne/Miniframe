// DSNTEP2-style batch SQL: statements from SYSIN, formatted report to SYSPRINT.
import { splitSql, fmtVal } from '../storage/db2.js';

export function sqlReport(db, text) {
  const out = [];
  let rc = 0;
  let page = 1;
  out.push(`1${' '.repeat(60)}PAGE ${String(page).padStart(4)}`);
  for (const stmt of splitSql(text)) {
    out.push('***INPUT STATEMENT:');
    for (const ln of stmt.split('\n')) for (let i = 0; i < Math.max(1, ln.length); i += 72) out.push(' ' + ln.slice(i, i + 72));
    try {
      const r = db.execute(stmt);
      if (r.rows) {
        const widths = r.columns.map((c, i) => Math.min(40, Math.max(c.length, ...r.rows.map((row) => fmtVal(row[i]).length))));
        const sep = '+' + widths.map((w) => '-'.repeat(w + 2)).join('+') + '+';
        out.push(sep);
        out.push('|' + r.columns.map((c, i) => ' ' + c.padEnd(widths[i]) + ' ').join('|') + '|');
        out.push(sep);
        r.rows.forEach((row, n) => out.push('|' + row.map((v, i) => ' ' + (typeof v === 'number' ? fmtVal(v).padStart(widths[i]) : fmtVal(v).padEnd(widths[i]).slice(0, widths[i])) + ' ').join('|') + `| ${n + 1}`));
        out.push(sep);
        if (r.rows.length) out.push(`SUCCESSFUL RETRIEVAL OF ${String(r.rows.length).padStart(10)} ROW(S)`);
        else { out.push('SQLCODE = 100, NOT FOUND: ROW NOT FOUND FOR FETCH, UPDATE OR DELETE'); rc = Math.max(rc, 4); }
      } else {
        if (r.changes === 0 && /^(UPDATE|DELETE)/i.test(stmt)) { out.push('SQLCODE = 100, NOT FOUND: ROW NOT FOUND FOR FETCH, UPDATE OR DELETE, OR THE RESULT OF A QUERY IS AN EMPTY TABLE'); rc = Math.max(rc, 4); }
        else out.push(`RESULT OF SQL STATEMENT:\nDSNT400I SQLCODE = 000,  SUCCESSFUL EXECUTION${r.changes ? `  - ${r.changes} ROW(S) AFFECTED` : ''}`.split('\n').join('\n '));
      }
    } catch (e) {
      out.push(`DSNT408I SQLCODE = ${e.sqlcode ?? -901}, ERROR:  ${String(e.message).toUpperCase()}`);
      out.push(`DSNT418I SQLSTATE   = ${e.sqlstate || '58004'} SQLSTATE RETURN CODE`);
      rc = Math.max(rc, 8);
    }
    out.push('');
  }
  out.push(`SUCCESSFUL END OF RUN. MAXIMUM RETURN CODE = ${rc}`);
  return { lines: out.flatMap((l) => l.split('\n')), rc };
}

export function dsntep2(ctx) {
  const sysin = ctx.read('SYSIN') || [];
  const text = sysin.map((l) => l.slice(0, 72)).filter((l) => !/^\s*--/.test(l)).join('\n');
  const { lines, rc } = sqlReport(ctx.db, text);
  ctx.print('SYSPRINT', lines);
  return rc;
}
