// HTTP: static web client, terminal session API, file transfer, and a REST API modeled on z/OSMF paths.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsoName, parseDsn, validDsn } from '../util.js';
import { CatalogError } from '../storage/catalog.js';
import { store, fetchData } from './transfer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(here, '..', '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
const MAX_BODY = 8 * 1024 * 1024;
const USERID = /^[A-Z#@$][A-Z0-9#@$]{0,6}$/;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'Request body too large (8 MB limit)')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const json = (res, status, obj) => {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
};
const text = (res, status, body, extra = {}) => {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(body);
};

function catalogStatus(e) {
  if (!(e instanceof CatalogError)) return 500;
  return { NOTFOUND: 404, MEMBERNOTFOUND: 404, DUPLICATE: 409 }[e.code] || 400;
}

export function createHandler({ sys, sessions, ftpPort }) {
  /** Who is calling: a logged-on terminal session, or HTTP Basic auth (password not checked). */
  function userOf(req, { required = true } = {}) {
    const sid = req.headers['x-session'];
    if (sid) {
      const s = sessions.get(String(sid));
      if (s?.user) return { user: s.user, prefix: s.prefix || s.user };
    }
    const auth = req.headers.authorization || '';
    const m = /^Basic\s+(.+)$/i.exec(auth);
    if (m) {
      const [u] = Buffer.from(m[1], 'base64').toString('utf8').split(':');
      const user = String(u || '').toUpperCase();
      if (USERID.test(user)) { sys.ensureUser(user); return { user, prefix: user }; }
    }
    if (required) throw new HttpError(401, 'Log on in the terminal first, or use HTTP Basic auth with your userid.');
    return null;
  }

  function serveStatic(req, res, urlPath) {
    let p = decodeURIComponent(urlPath);
    if (p === '/' || p === '') p = '/index.html';
    const file = path.resolve(PUBLIC, '.' + p);
    if (!file.startsWith(PUBLIC + path.sep)) return text(res, 403, 'Forbidden');
    fs.readFile(file, (err, data) => {
      if (err) return text(res, 404, 'Not found');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const q = url.searchParams;
    const method = req.method;

    // ---------------------------------------------------------------- terminal sessions
    if (p === '/api/info') return json(res, 200, { name: 'MiniFrame', ftpPort, system: 'MF01' });
    if (p === '/api/session' && method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      const s = sessions.create({ rows: Number(body.rows) || 24 });
      return json(res, 200, s.screen());
    }
    let m = /^\/api\/session\/([0-9a-f]{32})(\/aid|\/profile)?$/.exec(p);
    if (m) {
      const s = sessions.get(m[1]);
      if (!s) throw new HttpError(404, 'Session not found - it may have timed out.');
      if (!m[2] && method === 'GET') { s.lastUsed = Date.now(); return json(res, 200, s.screen()); }
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      if (m[2] === '/aid') return json(res, 200, s.handle(body));
      if (m[2] === '/profile') {
        if (['classic', 'ispf', 'amber', 'light'].includes(body.theme)) s.profile.theme = body.theme;
        return json(res, 200, { ok: true });
      }
    }

    // ---------------------------------------------------------------- IND$FILE-style transfer
    if (p === '/api/files/list' && method === 'GET') {
      const u = userOf(req);
      const list = sys.catalog.list(q.get('level') || u.prefix).map((e) => ({
        dsn: e.dsn, dsorg: e.dsorg, recfm: e.recfm, lrecl: e.lrecl,
        members: e.dsorg === 'PO' ? Object.keys(e.members || {}).sort() : undefined,
      }));
      return json(res, 200, list);
    }
    if (p === '/api/files/download' && method === 'GET') {
      const u = userOf(req);
      const n = tsoName(q.get('dsn') || '', u.prefix);
      const mode = q.get('mode') === 'binary' ? 'binary' : 'text';
      try {
        const { data } = fetchData(sys.catalog, n, mode);
        const name = (n.member || n.dsn.split('.').slice(-1)[0]).toLowerCase() + (mode === 'binary' ? '.bin' : '.txt');
        res.writeHead(200, { 'Content-Type': mode === 'binary' ? 'application/octet-stream' : 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
        return res.end(data);
      } catch (e) { throw new HttpError(catalogStatus(e), e.message); }
    }
    if (p === '/api/files/upload' && method === 'POST') {
      const u = userOf(req);
      const n = tsoName(q.get('dsn') || '', u.prefix);
      const body = await readBody(req);
      try {
        const r = store(sys.catalog, n, body, { mode: q.get('mode') === 'binary' ? 'binary' : 'text', recfm: (q.get('recfm') || 'FB').toUpperCase(), lrecl: Number(q.get('lrecl')) || 80, user: u.user, replace: q.get('replace') !== '0' });
        const where = n.member ? `${n.dsn}(${n.member})` : n.dsn;
        return text(res, 200, `IND$FILE: TRANSFER COMPLETE - ${r.records} records, ${body.length} bytes to ${where}${r.created ? ' (allocated)' : ''}${r.truncated ? `\nWARNING: ${r.truncated} record(s) longer than LRECL ${r.entry.lrecl} were truncated` : ''}`);
      } catch (e) { throw new HttpError(catalogStatus(e), e.message); }
    }

    // ---------------------------------------------------------------- REST: data sets
    if (p.startsWith('/zosmf/')) {
      const u = userOf(req);
      if (p === '/zosmf/info') return json(res, 200, { api_version: '1', zosmf_hostname: 'localhost', zos_version: 'MF 1.0', zosmf_full_version: 'MiniFrame' });
      if (p === '/zosmf/restfiles/ds' && method === 'GET') {
        const lvl = (q.get('dslevel') || u.prefix).toUpperCase();
        const items = sys.catalog.list(lvl).map((e) => ({ dsname: e.dsn, dsorg: e.dsorg, recfm: e.recfm, lrecl: String(e.lrecl), blksz: String(e.blksize), vol: e.volser, dev: '3390', cdate: e.created.slice(0, 10), rdate: (e.referred || e.changed).slice(0, 10) }));
        return json(res, 200, { items, returnedRows: items.length, totalRows: items.length, JSONversion: 1 });
      }
      m = /^\/zosmf\/restfiles\/ds\/([^/]+)(\/member)?$/.exec(p);
      if (m) {
        const n = parseDsn(decodeURIComponent(m[1]));
        if (!validDsn(n.dsn)) throw new HttpError(400, 'Invalid data set name');
        try {
          if (m[2]) {
            const items = sys.catalog.members(n.dsn).map((x) => ({ member: x.name, vers: x.vv, mod: x.mm, c4date: x.created?.slice(0, 10), m4date: x.changed?.slice(0, 10), mtime: x.changed?.slice(11, 16), cnorc: x.size, user: x.user }));
            return json(res, 200, { items, returnedRows: items.length, JSONversion: 1 });
          }
          const mode = /binary/i.test(String(req.headers['x-ibm-data-type'] || '')) ? 'binary' : 'text';
          if (method === 'GET') {
            const { data } = fetchData(sys.catalog, n, mode);
            res.writeHead(200, { 'Content-Type': mode === 'binary' ? 'application/octet-stream' : 'text/plain; charset=utf-8' });
            return res.end(mode === 'text' ? Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n')) : data);
          }
          if (method === 'PUT') {
            const r = store(sys.catalog, n, await readBody(req), { mode, user: u.user });
            res.writeHead(r.created ? 201 : 204);
            return res.end();
          }
          if (method === 'DELETE') {
            if (n.member) sys.catalog.deleteMember(n.dsn, n.member); else sys.catalog.delete(n.dsn);
            res.writeHead(204);
            return res.end();
          }
          if (method === 'POST') {
            const attrs = JSON.parse((await readBody(req)).toString() || '{}');
            sys.catalog.allocate(n.dsn, { dsorg: attrs.dsorg || 'PS', recfm: attrs.recfm || 'FB', lrecl: attrs.lrecl || 80, blksize: attrs.blksize, owner: u.user });
            res.writeHead(201);
            return res.end();
          }
        } catch (e) { throw new HttpError(catalogStatus(e), e.message); }
      }

      // ---------------------------------------------------------------- REST: jobs
      const jobJson = (j) => ({
        jobname: j.name, jobid: j.id, owner: j.owner, subsystem: 'JES2', type: 'JOB', class: j.cls,
        status: j.status, retcode: j.status === 'OUTPUT' ? j.maxcc : null,
        'phase-name': { INPUT: 'Job is queued for execution', HELD: 'Job is held', ACTIVE: 'Job is actively executing', OUTPUT: 'Job is on the hard copy queue' }[j.status],
        url: `/zosmf/restjobs/jobs/${j.name}/${j.id}`, 'files-url': `/zosmf/restjobs/jobs/${j.name}/${j.id}/files`,
      });
      if (p === '/zosmf/restjobs/jobs') {
        if (method === 'GET') {
          const owner = (q.get('owner') || u.user).toUpperCase();
          const prefix = (q.get('prefix') || '*').toUpperCase();
          return json(res, 200, sys.jes.list({ owner: owner === '*' ? null : owner, prefix: prefix === '*' ? null : prefix }).map(jobJson));
        }
        if (method === 'PUT') {
          const body = (await readBody(req)).toString('utf8');
          let recs;
          const ct = String(req.headers['content-type'] || '');
          if (ct.includes('json')) {
            const o = JSON.parse(body);
            const n = parseDsn(String(o.file || '').replace(/^\/\/'?|'$/g, ''));
            try { recs = sys.catalog.read(n.dsn, n.member); } catch (e) { throw new HttpError(catalogStatus(e), e.message); }
          } else recs = body.replace(/\r/g, '').split('\n').filter((l, i, a) => i < a.length - 1 || l !== '');
          const job = sys.jes.submit(recs, u.user, { source: 'INTRDR' });
          return json(res, 201, jobJson(job));
        }
      }
      m = /^\/zosmf\/restjobs\/jobs\/([^/]+)\/([^/]+)(\/files(?:\/(\d+|JCL)\/records)?)?$/.exec(p);
      if (m) {
        const job = sys.jes.get(m[2].toUpperCase());
        if (!job || job.name !== m[1].toUpperCase()) throw new HttpError(404, 'Job not found');
        if (!m[3]) {
          if (method === 'DELETE') { sys.jes.purge(job.id); return json(res, 200, { jobid: job.id, jobname: job.name, status: 0 }); }
          if (method === 'PUT') { sys.jes.cancel(job.id); return json(res, 200, { jobid: job.id, jobname: job.name, status: 0 }); }
          return json(res, 200, jobJson(job));
        }
        if (!m[4]) {
          return json(res, 200, (job.spool || []).map((d) => ({ jobname: job.name, jobid: job.id, ddname: d.ddname, stepname: d.stepname, procstep: d.procstep || null, id: d.id, class: d.cls, 'record-count': d.lines.length, 'records-url': `/zosmf/restjobs/jobs/${job.name}/${job.id}/files/${d.id}/records` })));
        }
        if (m[4] === 'JCL') return text(res, 200, job.jcl.join('\n') + '\n');
        const ds = (job.spool || []).find((d) => d.id === Number(m[4]));
        if (!ds) throw new HttpError(404, 'Spool file not found');
        return text(res, 200, ds.lines.join('\n') + '\n');
      }
      throw new HttpError(404, 'No such REST resource');
    }

    if (method === 'GET' || method === 'HEAD') return serveStatic(req, res, p);
    throw new HttpError(405, 'Method not allowed');
  }

  return async (req, res) => {
    try {
      await route(req, res);
    } catch (e) {
      const status = e.status || (e instanceof SyntaxError ? 400 : 500);
      if (status === 500) console.error(e);
      if (!res.headersSent) text(res, status, status === 500 ? 'Internal error' : e.message, status === 401 ? { 'WWW-Authenticate': 'Basic realm="MiniFrame"' } : {});
      else res.end();
    }
  };
}
