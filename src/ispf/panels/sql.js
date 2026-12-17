// Option D: interactive SQL, in the spirit of a SPUFI session.
import { Panel } from '../screen.js';
import { tsoName } from '../../util.js';
import { sqlReport } from '../../programs/db2batch.js';
import { EditPanel } from './edit.js';

const LINES = 8;
const EXAMPLE = [
  'SELECT E.EMPNO, E.LASTNAME, D.DEPTNAME, E.SALARY',
  '  FROM EMP E JOIN DEPT D ON D.DEPTNO = E.WORKDEPT',
  ' WHERE E.SALARY > 100000',
  ' ORDER BY E.SALARY DESC;',
];

export class SqlPanel extends Panel {
  constructor(ses) {
    super(ses);
    const saved = ses.profile.sql || EXAMPLE;
    this.values = { cmd: '', dsn: '' };
    for (let i = 0; i < LINES; i++) this.values['q' + i] = saved[i] || '';
    this.helpTopic = 'sql';
  }

  render(s) {
    this.header(s, 'SQL Query');
    this.commandLine(s, 1);
    s.text(3, 0, 'Enter SQL statements (end each with ;) and press ENTER to run them:', 'white');
    for (let i = 0; i < LINES; i++) {
      s.text(4 + i, 0, String(i + 1).padStart(2) + ' ==>', 'green');
      s.input(4 + i, 7, this.cols - 9, 'q' + i, this.values['q' + i], { hl: 'underline' });
    }
    s.text(13, 0, 'Or run statements from a data set:', 'white');
    s.text(14, 2, 'Input data set . .', 'green');
    s.input(14, 21, 46, 'dsn', this.values.dsn, { upper: true });
    const tables = this.sys.db.tables().map((t) => t.name);
    s.text(16, 0, 'Tables:', 'white');
    s.text(16, 8, tables.join('  ').slice(0, this.cols - 9), 'turquoise');
    s.text(18, 0, 'Commands:  TABLES  list tables     DESCRIBE name  show columns', 'blue');
    s.text(19, 0, '           CLEAR   empty the input  EXAMPLE        load a sample query', 'blue');
    s.text(20, 0, 'DB2 syntax such as FETCH FIRST n ROWS ONLY, WITH UR and CURRENT DATE is accepted.', 'blue');
    this.pfKeys(s, ' F1=Help    F3=Exit    F12=Cancel');
    s.cursor(this.values.cmd ? 'cmd' : 'q0');
  }

  input(ev) {
    if ((ev.key === 'END' || ev.key === 'CANCEL') && !ev.cmd) { this.saveText(); this.ses.pop(); return; }
    if (ev.key) return;
    const [verb, ...rest] = ev.cmd.split(/\s+/);
    const v = (verb || '').toUpperCase();
    const db = this.sys.db;
    if (v === 'CLEAR') { for (let i = 0; i < LINES; i++) this.values['q' + i] = ''; this.values.dsn = ''; return; }
    if (v === 'EXAMPLE') { for (let i = 0; i < LINES; i++) this.values['q' + i] = EXAMPLE[i] || ''; return; }
    if (v === 'TABLES') {
      const lines = ['TABLE / VIEW               TYPE    ROWS', '-------------------------  ------  --------'];
      for (const t of db.tables()) {
        let n = '';
        try { n = String(db.execute(`SELECT COUNT(*) FROM ${t.name}`).rows[0][0]); } catch { /* ignore */ }
        lines.push(`${t.name.padEnd(26)} ${t.type.toUpperCase().padEnd(7)} ${n.padStart(8)}`);
      }
      this.show('TABLES', lines);
      return;
    }
    if (v === 'DESCRIBE' || v === 'DESC') {
      const t = (rest[0] || '').toUpperCase();
      const cols = t ? db.columns(t) : [];
      if (!cols.length) { this.err('Table not found', `Table "${t}" does not exist. Type TABLES to list them.`); this.keep(ev.cmd); return; }
      const lines = [`TABLE ${t}`, '', 'COLUMN              TYPE             NULLS  KEY', '------------------  ---------------  -----  ---'];
      for (const c of cols) lines.push(`${String(c.name).padEnd(18)}  ${String(c.type).padEnd(15)}  ${c.notnull ? 'NO ' : 'YES'}    ${c.pk ? 'PK' : ''}`);
      this.show(`DESCRIBE ${t}`, lines);
      return;
    }
    if (v) { this.err('Invalid command', 'Use TABLES, DESCRIBE, CLEAR or EXAMPLE, or just press ENTER to run the SQL.'); this.keep(ev.cmd); return; }

    let text;
    let source = 'SQL INPUT';
    if (this.values.dsn.trim()) {
      const n = tsoName(this.values.dsn.trim(), this.ses.prefix);
      try { text = this.sys.catalog.read(n.dsn, n.member).map((l) => l.slice(0, 72)).filter((l) => !/^\s*--/.test(l)).join('\n'); }
      catch (e) { this.err('Cannot read input', e.message); return; }
      source = n.member ? `${n.dsn}(${n.member})` : n.dsn;
    } else {
      text = Array.from({ length: LINES }, (_, i) => this.values['q' + i]).join('\n');
    }
    if (!text.trim()) { this.err('No SQL', 'Type a statement on the input lines first.'); return; }
    this.saveText();
    const { lines, rc } = sqlReport(db, text);
    this.show(`SQL OUTPUT - ${source} - RC ${rc}`, lines.map((l) => (l.startsWith('1') && /PAGE/.test(l) ? ' ' + l.slice(1) : l)));
  }

  saveText() { this.ses.profile.sql = Array.from({ length: LINES }, (_, i) => this.values['q' + i]); }

  show(title, lines) {
    this.ses.push(new EditPanel(this.ses, { dsn: 'SQL.OUTPUT', mode: 'BROWSE', records: lines, lang: null, title: `BROWSE    ${title}` }));
  }
}
