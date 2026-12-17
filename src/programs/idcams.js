// IDCAMS subset: DELETE, REPRO, LISTCAT, PRINT, ALTER NEWNAME, SET MAXCC/LASTCC, IF-THEN-ELSE.
import { parseDsn, pad, ymd, julian, hhmmss, VOLSER } from '../util.js';

/** Join continuation lines ('-' or '+') and strip comments; returns command strings. */
export function idcamsCommands(lines) {
  const out = [];
  let cur = '';
  let text = lines.map((l) => l.slice(0, 72)).join('\n');
  text = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  for (let l of text.split('\n')) {
    l = l.replace(/\s+$/, '');
    if (!l.trim()) continue;
    const cont = /[-+]$/.test(l);
    if (cont) l = l.slice(0, -1);
    cur += ' ' + l.trim();
    if (!cont) { out.push(cur.trim()); cur = ''; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function tokenize(cmd) {
  const toks = [];
  const re = /\s*([A-Z0-9#@$.*'&-]+(?:\((?:[^()]|\([^()]*\))*\))?|\S)/giy;
  let m;
  while ((m = re.exec(cmd))) toks.push(m[1]);
  return toks;
}

function kwArg(toks, ...names) {
  for (const t of toks) {
    const m = /^([A-Z]+)\((.*)\)$/i.exec(t);
    if (m && names.includes(m[1].toUpperCase())) return m[2].trim();
  }
  return null;
}

const hasWord = (toks, ...w) => toks.some((t) => w.includes(t.toUpperCase()));

export function idcams(ctx) {
  const out = [];
  const title = `IDCAMS  SYSTEM SERVICES${' '.repeat(40)}TIME: ${hhmmss(new Date(), ':')}        ${ymd(new Date(), '/')}     PAGE      1`;
  out.push(title, '');
  let maxcc = 0;
  let lastcc = 0;
  const cmds = idcamsCommands(ctx.read('SYSIN') || []);
  const run = (cmd) => {
    const toks = tokenize(cmd);
    const verb = (toks[0] || '').toUpperCase();
    const cc = (n) => { lastcc = n; maxcc = Math.max(maxcc, n); };
    switch (verb) {
      case 'IF': {
        const m = /^IF\s+(LASTCC|MAXCC)\s*(=|EQ|NE|¬=|>|GT|<|LT|>=|GE|<=|LE)\s*(\d+)\s+THEN\s+(.*?)(?:\s+ELSE\s+(.*))?$/i.exec(cmd);
        if (!m) { out.push('IDC3203I ITEM IF DOES NOT ADHERE TO RESTRICTIONS'); cc(12); return; }
        const v = m[1].toUpperCase() === 'LASTCC' ? lastcc : maxcc;
        const n = Number(m[3]);
        const op = m[2].toUpperCase();
        const t = { '=': v === n, EQ: v === n, NE: v !== n, '¬=': v !== n, '>': v > n, GT: v > n, '<': v < n, LT: v < n, '>=': v >= n, GE: v >= n, '<=': v <= n, LE: v <= n }[op];
        if (t) { if (m[4].trim() && !/^DO$/i.test(m[4].trim())) run(m[4].trim()); }
        else if (m[5]) run(m[5].trim());
        return;
      }
      case 'SET': {
        const m = /^SET\s+(MAXCC|LASTCC)\s*=\s*(\d+)/i.exec(cmd);
        if (m) { if (/MAXCC/i.test(m[1])) maxcc = Number(m[2]); else lastcc = Number(m[2]); }
        return;
      }
      case 'DELETE': case 'DEL': {
        let names = [];
        const arg = toks[1] || '';
        if (arg.startsWith('(')) names = arg.slice(1, -1).split(/[\s,]+/).filter(Boolean);
        else names = [arg];
        let rc = 0;
        for (const n of names) {
          const { dsn, member } = parseDsn(n);
          if (/[*%]/.test(dsn)) {
            const hits = ctx.catalog.list(dsn.replace(/\.\*\*$/, '.**'));
            if (!hits.length) { out.push(`IDC3012I ENTRY ${dsn} NOT FOUND`); out.push('IDC3009I ** VSAM CATALOG RETURN CODE IS 8 - REASON CODE IS IGG0CLEG-42'); rc = Math.max(rc, 8); }
            for (const h of hits) { ctx.catalog.delete(h.dsn); out.push(`IDC0550I ENTRY (A) ${h.dsn} DELETED`); }
            continue;
          }
          if (!ctx.catalog.exists(dsn)) {
            out.push(`IDC3012I ENTRY ${dsn}${member ? '(' + member + ')' : ''} NOT FOUND`);
            out.push('IDC3009I ** VSAM CATALOG RETURN CODE IS 8 - REASON CODE IS IGG0CLEG-42');
            out.push(`IDC0551I ** ENTRY ${dsn} NOT DELETED`);
            rc = Math.max(rc, 8);
            continue;
          }
          if (member) {
            if (!ctx.catalog.hasMember(dsn, member)) { out.push(`IDC3012I ENTRY ${dsn}(${member}) NOT FOUND`); rc = Math.max(rc, 8); continue; }
            ctx.catalog.deleteMember(dsn, member);
            out.push(`IDC0550I ENTRY (A) ${dsn}(${member}) DELETED`);
          } else {
            ctx.catalog.delete(dsn);
            out.push(`IDC0550I ENTRY (A) ${dsn} DELETED`);
          }
        }
        cc(rc);
        return;
      }
      case 'REPRO': {
        const inDd = kwArg(toks, 'INFILE', 'IFILE');
        const inDs = kwArg(toks, 'INDATASET', 'IDS');
        const outDd = kwArg(toks, 'OUTFILE', 'OFILE');
        const outDs = kwArg(toks, 'OUTDATASET', 'ODS');
        const skip = Number(kwArg(toks, 'SKIP') || 0);
        const count = kwArg(toks, 'COUNT');
        let recs;
        try {
          if (inDd) { recs = ctx.read(inDd.split(/\s/)[0]); if (!recs) { out.push(`IDC3311I ** OPEN ERROR - DDNAME ${inDd} NOT FOUND`); cc(12); return; } }
          else if (inDs) { const p = parseDsn(inDs); recs = ctx.catalog.read(p.dsn, p.member); }
          else { out.push('IDC3202I ABOVE TEXT BYPASSED UNTIL NEXT COMMAND. CONDITION CODE IS 12'); cc(12); return; }
        } catch (e) { out.push(`IDC3300I ERROR OPENING ${inDs || inDd} - ${e.message}`); cc(12); return; }
        recs = recs.slice(skip, count ? skip + Number(count) : undefined);
        if (outDd) {
          if (!ctx.write(outDd, recs)) { out.push(`IDC3311I ** OPEN ERROR - DDNAME ${outDd} NOT FOUND`); cc(12); return; }
        } else if (outDs) {
          const p = parseDsn(outDs);
          if (!ctx.catalog.exists(p.dsn)) { out.push(`IDC3012I ENTRY ${p.dsn} NOT FOUND`); cc(12); return; }
          ctx.catalog.write(p.dsn, p.member, recs, { append: !hasWord(toks, 'REPLACE', 'REP'), user: ctx.owner });
        } else { out.push('IDC3202I OUTFILE OR OUTDATASET REQUIRED'); cc(12); return; }
        out.push(`IDC0005I NUMBER OF RECORDS PROCESSED WAS ${recs.length}`);
        cc(0);
        return;
      }
      case 'LISTCAT': case 'LISTC': {
        const ent = kwArg(toks, 'ENTRIES', 'ENT', 'ENTRY');
        const lvl = kwArg(toks, 'LEVEL', 'LVL');
        const all = hasWord(toks, 'ALL');
        let list;
        if (ent) list = ent.split(/[\s,]+/).map((e) => parseDsn(e).dsn).filter((d) => ctx.catalog.exists(d)).map((d) => ctx.catalog.get(d));
        else list = ctx.catalog.list(lvl ? parseDsn(lvl).dsn : ctx.owner);
        out.push(`LISTCAT ${ent ? 'ENTRIES(' + ent + ')' : 'LEVEL(' + (lvl || ctx.owner) + ')'}${all ? ' ALL' : ''}`);
        out.push(`${' '.repeat(26)}LISTING FROM CATALOG -- CATALOG.MASTER.MF01`);
        out.push('');
        for (const e of list) {
          out.push(`NONVSAM ------- ${e.dsn}`);
          out.push('     IN-CAT --- CATALOG.MASTER.MF01');
          if (all) {
            const d = new Date(e.created);
            out.push('     HISTORY');
            out.push(`       DATASET-OWNER-----${pad(e.owner || '(NULL)', 10)} CREATION--------${julian(d).replace(/^(\d\d)\./, '20$1.')}`);
            out.push(`       RELEASE----------------2     EXPIRATION------0000.000`);
            out.push('     SMSDATA');
            out.push('       STORAGECLASS ----STANDARD     MANAGEMENTCLASS---(NULL)');
            out.push('       DATACLASS --------(NULL)     LBACKUP ---0000.000.0000');
            out.push('     VOLUMES');
            out.push(`       VOLSER------------${VOLSER}     DEVTYPE------X'3010200F'     FSEQN------------------0`);
            out.push(`     ATTRIBUTES  DSORG(${e.dsorg}) RECFM(${e.recfm}) LRECL(${e.lrecl})`);
          }
        }
        if (ent && !list.length) { out.push(`IDC3012I ENTRY ${ent} NOT FOUND`); cc(4); }
        out.push('');
        out.push(`${' '.repeat(10)}THE NUMBER OF ENTRIES PROCESSED WAS:`);
        out.push(`${' '.repeat(20)}NONVSAM ---------------${list.length}`);
        out.push(`${' '.repeat(20)}TOTAL ------------------${list.length}`);
        if (!ent || list.length) cc(0);
        return;
      }
      case 'PRINT': {
        const inDd = kwArg(toks, 'INFILE', 'IFILE');
        const inDs = kwArg(toks, 'INDATASET', 'IDS');
        const count = kwArg(toks, 'COUNT');
        const skip = Number(kwArg(toks, 'SKIP') || 0);
        const fmt = hasWord(toks, 'HEX') ? 'HEX' : hasWord(toks, 'DUMP') ? 'DUMP' : 'CHAR';
        let recs, name;
        try {
          if (inDd) { recs = ctx.read(inDd); name = ctx.entryOf(inDd)?.dsn || inDd; }
          else if (inDs) { const p = parseDsn(inDs); recs = ctx.catalog.read(p.dsn, p.member); name = inDs; }
        } catch (e) { out.push(`IDC3300I ERROR OPENING ${inDs || inDd} - ${e.message}`); cc(12); return; }
        if (!recs) { out.push(`IDC3311I ** OPEN ERROR - ${inDd}`); cc(12); return; }
        recs = recs.slice(skip, count ? skip + Number(count) : undefined);
        out.push(`LISTING OF DATA SET -${name}`);
        recs.forEach((r, i) => {
          out.push(`RECORD SEQUENCE NUMBER - ${skip + i + 1}`);
          if (fmt === 'CHAR') out.push(r);
          else {
            const hex = Buffer.from(r, 'latin1').toString('hex').toUpperCase();
            for (let k = 0; k < hex.length; k += 64) out.push(`${(k / 2).toString(16).toUpperCase().padStart(6, '0')}  ${hex.slice(k, k + 64).replace(/(.{8})/g, '$1 ')}${fmt === 'DUMP' ? ' *' + r.slice(k / 2, k / 2 + 32) + '*' : ''}`);
          }
          out.push('');
        });
        out.push(`IDC0005I NUMBER OF RECORDS PROCESSED WAS ${recs.length}`);
        cc(0);
        return;
      }
      case 'ALTER': {
        const { dsn } = parseDsn(toks[1] || '');
        const nn = kwArg(toks, 'NEWNAME', 'NEWNM');
        if (!ctx.catalog.exists(dsn)) { out.push(`IDC3012I ENTRY ${dsn} NOT FOUND`); cc(8); return; }
        if (nn) {
          try { ctx.catalog.rename(dsn, parseDsn(nn).dsn); out.push(`IDC0531I ENTRY ${dsn} ALTERED`); cc(0); }
          catch (e) { out.push(`IDC3014I ${e.message}`); cc(12); }
        } else { out.push(`IDC0531I ENTRY ${dsn} ALTERED`); cc(0); }
        return;
      }
      case 'DEFINE': case 'DEF':
        out.push('IDC3009I ** VSAM CLUSTERS ARE NOT SUPPORTED BY THIS SYSTEM - USE A SEQUENTIAL DATA SET');
        cc(12);
        return;
      default:
        out.push(`IDC3211I KEYWORD ${verb} IS IMPROPER`);
        out.push('IDC3202I ABOVE TEXT BYPASSED UNTIL NEXT COMMAND. CONDITION CODE IS 12');
        cc(12);
    }
  };
  for (const cmd of cmds) {
    out.push(`  ${cmd}`);
    run(cmd);
    out.push(`IDC0001I FUNCTION COMPLETED, HIGHEST CONDITION CODE WAS ${lastcc}`);
    out.push('');
  }
  out.push(`IDC0002I IDCAMS PROCESSING COMPLETE. MAXIMUM CONDITION CODE WAS ${maxcc}`);
  ctx.print('SYSPRINT', out);
  return maxcc;
}
