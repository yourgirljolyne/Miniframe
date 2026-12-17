// A DB2-flavoured SQL engine on top of Node's built-in SQLite.
// Translates common DB2 syntax and maps SQLite errors onto DB2 style SQLCODEs.
import { DatabaseSync } from 'node:sqlite';

export class SqlError extends Error {
  constructor(sqlcode, sqlstate, msg) {
    super(msg);
    this.sqlcode = sqlcode;
    this.sqlstate = sqlstate;
  }
}

/** Map a SQLite error message to a DB2 SQLCODE / SQLSTATE. */
export function mapError(e) {
  const m = String(e.message || e);
  const t = [
    [/no such table/i, -204, '42704'],
    [/no such column/i, -206, '42703'],
    [/UNIQUE constraint failed/i, -803, '23505'],
    [/NOT NULL constraint failed/i, -407, '23502'],
    [/FOREIGN KEY constraint failed/i, -530, '23503'],
    [/CHECK constraint failed/i, -545, '23513'],
    [/already exists/i, -601, '42710'],
    [/syntax error|incomplete input|unrecognized token/i, -104, '42601'],
    [/datatype mismatch/i, -408, '42821'],
    [/no such function/i, -440, '42884'],
    [/ambiguous column/i, -203, '42702'],
  ];
  for (const [re, code, state] of t) if (re.test(m)) return new SqlError(code, state, m);
  return new SqlError(-901, '58004', m);
}

/** Split a script into statements on ';' outside of quotes and comments. */
export function splitSql(text) {
  const out = [];
  let cur = '', q = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!q && c === '-' && text[i + 1] === '-') { while (i < text.length && text[i] !== '\n') i++; cur += ' '; continue; }
    if (q) { if (c === q) q = null; }
    else if (c === "'" || c === '"') q = c;
    else if (c === ';') { if (cur.trim()) out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Rewrite DB2 dialect constructs that SQLite does not understand. */
export function translate(sql) {
  let s = sql.replace(/\s+/g, ' ').trim();
  s = s.replace(/\bFETCH\s+FIRST\s+(\d+)\s+ROWS?\s+ONLY\b/gi, 'LIMIT $1');
  s = s.replace(/\bFETCH\s+FIRST\s+ROW\s+ONLY\b/gi, 'LIMIT 1');
  s = s.replace(/\bWITH\s+(UR|CS|RS|RR)\s*$/i, '');
  s = s.replace(/\bFOR\s+(FETCH|READ)\s+ONLY\b/gi, '');
  s = s.replace(/\bFOR\s+UPDATE(\s+OF\s+[\w\s,]+)?$/i, '');
  s = s.replace(/\bCURRENT\s+DATE\b/gi, 'CURRENT_DATE');
  s = s.replace(/\bCURRENT\s+TIMESTAMP\b/gi, 'CURRENT_TIMESTAMP');
  s = s.replace(/\bCURRENT\s+TIME\b/gi, 'CURRENT_TIME');
  s = s.replace(/\bVALUE\s*\(/gi, 'COALESCE(');
  s = s.replace(/\bSUBSTR\s*\(/gi, 'SUBSTR(');
  s = s.replace(/\bDECIMAL\s*\(([^,()]+),\s*\d+\s*,\s*\d+\s*\)/gi, 'CAST($1 AS REAL)');
  s = s.replace(/\bCHAR\s*\(\s*([^,()]+?)\s*\)(?!\s*(NOT|,|\)|PRIMARY|DEFAULT))/gi, (m, a) => (/^\d+$/.test(a) ? m : `CAST(${a} AS TEXT)`));
  s = s.replace(/\bINTEGER\s*\(\s*([^()]+?)\s*\)/gi, 'CAST($1 AS INTEGER)');
  s = s.replace(/\bSYSIBM\.SYSTABLES\b/gi, 'SYSIBM_SYSTABLES');
  s = s.replace(/\bSYSIBM\.SYSCOLUMNS\b/gi, 'SYSIBM_SYSCOLUMNS');
  s = s.replace(/\bSYSIBM\.SYSDUMMY1\b/gi, 'SYSIBM_SYSDUMMY1');
  // strip a schema qualifier on ordinary tables: USER01.EMP -> EMP
  s = s.replace(/\b(FROM|JOIN|INTO|UPDATE|TABLE)\s+[A-Z0-9_#@$]+\.([A-Z_][A-Z0-9_#@$]*)/gi, '$1 $2');
  return s;
}

export class Db2 {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL');
    this.db.exec('PRAGMA foreign_keys=ON');
    this.db.exec(`CREATE VIEW IF NOT EXISTS SYSIBM_SYSDUMMY1 AS SELECT 'Y' AS IBMREQD`);
    this.db.exec(`CREATE VIEW IF NOT EXISTS SYSIBM_SYSTABLES AS
      SELECT name AS NAME, 'SYSADM' AS CREATOR, CASE type WHEN 'table' THEN 'T' ELSE 'V' END AS TYPE
      FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'SYSIBM_%'`);
  }

  tables() {
    return this.db.prepare(`SELECT name, type FROM sqlite_master WHERE type IN ('table','view')
      AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'SYSIBM_%' ORDER BY name`).all();
  }

  columns(table) {
    return this.db.prepare(`SELECT * FROM pragma_table_info(?)`).all(table);
  }

  /**
   * Execute one statement. Returns { columns, rows } for queries,
   * or { changes } for everything else. Throws SqlError.
   */
  execute(sql, params = []) {
    const text = translate(sql);
    if (/^COMMIT\b/i.test(text) || /^ROLLBACK\b/i.test(text) || /^SET\s+CURRENT\b/i.test(text)) return { changes: 0, columns: null, rows: null };
    let st;
    try {
      st = this.db.prepare(text);
    } catch (e) { throw mapError(e); }
    try {
      const cols = st.columns();
      if (cols.length) {
        const rows = st.all(...params.map(normParam));
        return { columns: cols.map((c) => c.name.toUpperCase()), rows: rows.map((r) => Object.values(r)) };
      }
      const info = st.run(...params.map(normParam));
      return { changes: Number(info.changes), columns: null, rows: null };
    } catch (e) { throw mapError(e); }
  }

  /** Run a whole script, returning one result per statement (errors included). */
  script(text) {
    const out = [];
    for (const stmt of splitSql(text)) {
      try {
        const r = this.execute(stmt);
        out.push({ sql: stmt, ...r, sqlcode: r.rows ? (r.rows.length ? 0 : 100) : (r.changes === 0 && /^(UPDATE|DELETE)\b/i.test(stmt) ? 100 : 0) });
      } catch (e) {
        out.push({ sql: stmt, error: e.message, sqlcode: e.sqlcode ?? -901, sqlstate: e.sqlstate });
      }
    }
    return out;
  }
}

function normParam(p) {
  if (p === undefined) return null;
  if (typeof p === 'bigint') return Number(p);
  return p;
}

/** Format a result set as a fixed-width report like a batch SQL tool. */
export function formatResult(columns, rows, maxWidth = 40) {
  const widths = columns.map((c, i) => Math.min(maxWidth, Math.max(c.length, ...rows.map((r) => fmtVal(r[i]).length))));
  const line = (vals) => vals.map((v, i) => (typeof v === 'number' ? fmtVal(v).padStart(widths[i]) : fmtVal(v).padEnd(widths[i]).slice(0, widths[i]))).join('  ');
  const out = [line(columns), widths.map((w) => '-'.repeat(w)).join('  ')];
  for (const r of rows) out.push(line(r));
  return out;
}
export function fmtVal(v) {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'number' && !Number.isInteger(v)) return v.toFixed(2);
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex').toUpperCase();
  return String(v);
}
