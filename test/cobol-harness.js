// Small helper for tests: compile and run COBOL source in memory.
import { compile } from '../src/cobol/compiler.js';
import { CobolProgram } from '../src/cobol/runtime.js';

export function runCobol(src, { sysin = [], files = {}, db = null, copy = {}, parm, programs = {} } = {}) {
  const lines = Array.isArray(src) ? src : src.split('\n');
  const c = compile(lines, (n) => copy[n] || null);
  if (!c.program) return { rc: c.rc, compileRc: c.rc, listing: c.listing, diags: c.diags, out: [] };
  const out = [];
  const written = {};
  const env = {
    display: (t) => out.push(t),
    acceptLine: () => (sysin.length ? sysin.shift() : null),
    openFile: (dd, mode) => {
      if (mode === 'INPUT') {
        if (!files[dd]) return null;
        const recs = [...files[dd]];
        return { read: () => (recs.length ? recs.shift() : null), close() {} };
      }
      written[dd] = written[dd] || [];
      return { write: (r) => written[dd].push(r.replace(/\s+$/, '')), close() {} };
    },
    db,
    loadProgram: (n) => {
      if (!programs[n]) return null;
      return compile(programs[n].split('\n'), () => null).program;
    },
    counter: { n: 0 },
    maxSteps: 200000,
    programs: new Map(),
    parm,
  };
  const p = new CobolProgram(c.program, env);
  try {
    const rc = p.run();
    return { rc, out, written, diags: c.diags, listing: c.listing };
  } catch (e) {
    return { abend: e.code, reason: e.reason, line: e.line, out, written, diags: c.diags, listing: c.listing, error: e };
  }
}

/** Indent free-form lines into fixed format (column 8). */
export function fixed(text) {
  return text.split('\n').filter((l, i, a) => !(i === 0 && !l.trim())).map((l) => {
    if (l.startsWith('*')) return '      ' + l;
    return '       ' + l;
  });
}
