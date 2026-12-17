// The dataset catalog: sequential (PS) and partitioned (PO) datasets, persisted on disk.
// Records are kept as an array of latin1 strings (one per record), stored as JSON so any byte survives.
import fs from 'node:fs';
import path from 'node:path';
import { VOLSER, validDsn, validMember, dsnPattern, ymd } from '../util.js';

export class CatalogError extends Error {
  constructor(code, msg) { super(msg); this.code = code; }
}

const now = () => new Date().toISOString();

export class Catalog {
  constructor(dir) {
    this.dir = dir;
    this.dsDir = path.join(dir, 'datasets');
    this.file = path.join(dir, 'catalog.json');
    fs.mkdirSync(this.dsDir, { recursive: true });
    this.entries = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
  }

  save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.entries));
    fs.renameSync(tmp, this.file);
  }

  // --- lookups ----------------------------------------------------------
  exists(dsn) { return !!this.entries[dsn]; }
  get(dsn) { return this.entries[dsn] || null; }
  isPds(dsn) { return this.entries[dsn]?.dsorg === 'PO'; }

  list(pattern, { includeTemp = false } = {}) {
    const match = dsnPattern(pattern);
    return Object.values(this.entries)
      .filter((e) => (includeTemp || !e.temp) && match(e.dsn))
      .sort((a, b) => a.dsn.localeCompare(b.dsn));
  }

  members(dsn) {
    const e = this.must(dsn);
    if (e.dsorg !== 'PO') throw new CatalogError('NOTPDS', `${dsn} IS NOT A PARTITIONED DATA SET`);
    return Object.entries(e.members || {})
      .map(([name, m]) => ({ name, ...m }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  hasMember(dsn, member) { return !!this.entries[dsn]?.members?.[member]; }

  must(dsn) {
    const e = this.entries[dsn];
    if (!e) throw new CatalogError('NOTFOUND', `DATA SET ${dsn} NOT FOUND`);
    return e;
  }

  // --- allocation ------------------------------------------------------
  allocate(dsn, attrs = {}) {
    dsn = dsn.toUpperCase();
    if (!validDsn(dsn)) throw new CatalogError('INVALID', `INVALID DATA SET NAME ${dsn}`);
    if (this.entries[dsn]) throw new CatalogError('DUPLICATE', `DATA SET ${dsn} ALREADY EXISTS`);
    const dsorg = (attrs.dsorg || 'PS').toUpperCase();
    const e = {
      dsn,
      dsorg: dsorg === 'PO' || dsorg === 'LIBRARY' ? 'PO' : 'PS',
      recfm: (attrs.recfm || 'FB').toUpperCase().replace(/\s+/g, ''),
      lrecl: Number(attrs.lrecl) || (attrs.recfm === 'U' ? 0 : 80),
      blksize: Number(attrs.blksize) || 27920,
      volser: attrs.volser || VOLSER,
      created: now(),
      changed: now(),
      referred: now(),
      owner: attrs.owner || '',
      temp: !!attrs.temp,
    };
    if (e.recfm === 'U') { e.lrecl = 0; e.blksize = 32760; }
    if (e.dsorg === 'PO') e.members = {};
    this.entries[dsn] = e;
    if (e.dsorg === 'PS') this.writeFile(this.dataPath(dsn), []);
    else fs.mkdirSync(this.dataPath(dsn), { recursive: true });
    this.save();
    return e;
  }

  delete(dsn) {
    this.must(dsn);
    fs.rmSync(this.dataPath(dsn), { recursive: true, force: true });
    delete this.entries[dsn];
    this.save();
  }

  rename(oldDsn, newDsn) {
    newDsn = newDsn.toUpperCase();
    const e = this.must(oldDsn);
    if (!validDsn(newDsn)) throw new CatalogError('INVALID', `INVALID DATA SET NAME ${newDsn}`);
    if (this.entries[newDsn]) throw new CatalogError('DUPLICATE', `DATA SET ${newDsn} ALREADY EXISTS`);
    const from = this.dataPath(oldDsn);
    this.entries[newDsn] = e;
    fs.renameSync(from, this.dataPath(newDsn));
    delete this.entries[oldDsn];
    e.dsn = newDsn;
    e.changed = now();
    this.save();
  }

  // --- data ------------------------------------------------------------
  dataPath(dsn, member) {
    const base = path.join(this.dsDir, dsn.replace(/[^A-Z0-9.#@$-]/g, '_'));
    return member ? path.join(base, member.replace(/[^A-Z0-9#@$]/g, '_') + '.json') : base + (this.entries[dsn]?.dsorg === 'PO' ? '' : '.json');
  }

  writeFile(file, records) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(records));
    fs.renameSync(tmp, file);
  }

  /** Read records of a PS dataset or a PDS member. */
  read(dsn, member) {
    const e = this.must(dsn);
    if (e.dsorg === 'PO') {
      if (!member) throw new CatalogError('NOMEMBER', `${dsn} IS PARTITIONED - MEMBER NAME REQUIRED`);
      if (!e.members[member]) throw new CatalogError('MEMBERNOTFOUND', `MEMBER ${member} NOT FOUND IN ${dsn}`);
      return JSON.parse(fs.readFileSync(this.dataPath(dsn, member), 'latin1'));
    }
    if (member) throw new CatalogError('NOTPDS', `${dsn} IS NOT A PARTITIONED DATA SET`);
    e.referred = now();
    return JSON.parse(fs.readFileSync(this.dataPath(dsn), 'latin1'));
  }

  /** Write (replace or append) records. Fixed-length records are truncated to LRECL. */
  write(dsn, member, records, { append = false, user = '' } = {}) {
    const e = this.must(dsn);
    const fit = (r) => {
      r = String(r);
      if (e.recfm.startsWith('F') && e.lrecl && r.length > e.lrecl) r = r.slice(0, e.lrecl);
      return r.replace(/\s+$/, (m) => (e.recfm === 'U' ? m : ''));
    };
    let recs = records.map(fit);
    if (e.dsorg === 'PO') {
      if (!member) throw new CatalogError('NOMEMBER', `${dsn} IS PARTITIONED - MEMBER NAME REQUIRED`);
      member = member.toUpperCase();
      if (!validMember(member)) throw new CatalogError('INVALID', `INVALID MEMBER NAME ${member}`);
      const old = e.members[member];
      if (append && old) recs = JSON.parse(fs.readFileSync(this.dataPath(dsn, member), 'latin1')).concat(recs);
      this.writeFile(this.dataPath(dsn, member), recs);
      const vv = old ? old.vv : 1;
      const mm = old ? Math.min(old.mm + 1, 99) : 0;
      e.members[member] = {
        vv, mm,
        created: old?.created || now(),
        changed: now(),
        size: recs.length,
        init: old?.init ?? recs.length,
        user: user || old?.user || '',
      };
    } else {
      if (member) throw new CatalogError('NOTPDS', `${dsn} IS NOT A PARTITIONED DATA SET`);
      if (append) recs = JSON.parse(fs.readFileSync(this.dataPath(dsn), 'latin1')).concat(recs);
      this.writeFile(this.dataPath(dsn), recs);
      e.records = recs.length;
    }
    e.changed = now();
    this.save();
  }

  deleteMember(dsn, member) {
    const e = this.must(dsn);
    if (!e.members?.[member]) throw new CatalogError('MEMBERNOTFOUND', `MEMBER ${member} NOT FOUND IN ${dsn}`);
    fs.rmSync(this.dataPath(dsn, member), { force: true });
    delete e.members[member];
    e.changed = now();
    this.save();
  }

  renameMember(dsn, oldName, newName) {
    const e = this.must(dsn);
    newName = newName.toUpperCase();
    if (!e.members?.[oldName]) throw new CatalogError('MEMBERNOTFOUND', `MEMBER ${oldName} NOT FOUND IN ${dsn}`);
    if (!validMember(newName)) throw new CatalogError('INVALID', `INVALID MEMBER NAME ${newName}`);
    if (e.members[newName]) throw new CatalogError('DUPLICATE', `MEMBER ${newName} ALREADY EXISTS`);
    fs.renameSync(this.dataPath(dsn, oldName), this.dataPath(dsn, newName));
    e.members[newName] = e.members[oldName];
    delete e.members[oldName];
    this.save();
  }

  /** Approximate space usage in tracks (56664 bytes per 3390 track). */
  usage(dsn) {
    const e = this.must(dsn);
    let bytes = 0;
    try {
      if (e.dsorg === 'PO') {
        for (const m of Object.keys(e.members)) bytes += fs.statSync(this.dataPath(dsn, m)).size;
      } else bytes = fs.statSync(this.dataPath(dsn)).size;
    } catch { /* ignore */ }
    const tracks = Math.max(1, Math.ceil(bytes / 56664));
    return { bytes, tracks, alloc: Math.max(15, tracks), pct: Math.min(100, Math.round((tracks / Math.max(15, tracks)) * 100)) };
  }

  describe(dsn) {
    const e = this.must(dsn);
    return { ...e, createdYmd: ymd(new Date(e.created)), changedYmd: ymd(new Date(e.changed)), ...this.usage(dsn) };
  }
}
