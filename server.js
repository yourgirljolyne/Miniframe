// MiniFrame: start the web terminal (HTTP) and the FTP server.
//   PORT (default 3270), FTP_PORT (default 2121), HOST (default 127.0.0.1), DATA_DIR (default ./data)
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSystem } from './src/system.js';
import { SessionManager } from './src/ispf/session.js';
import { createHandler } from './src/net/http.js';
import { createFtpServer } from './src/net/ftpd.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3270;
const FTP_PORT = Number(process.env.FTP_PORT) || 2121;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(here, 'data'));
const VERBOSE = !!process.env.VERBOSE;

const sys = createSystem(DATA_DIR);
const sessions = new SessionManager(sys);
const web = http.createServer(createHandler({ sys, sessions, ftpPort: FTP_PORT }));
const ftp = createFtpServer(sys, { host: HOST, log: VERBOSE ? (...a) => console.log(...a) : () => {} });

web.listen(PORT, HOST, () => {
  console.log(`MiniFrame is up.`);
  console.log(`  3270 terminal  http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/`);
  console.log(`  FTP            ftp://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${FTP_PORT}  (user = any TSO userid)`);
  console.log(`  REST           http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/zosmf/restjobs/jobs`);
  console.log(`  data           ${DATA_DIR}`);
});
ftp.listen(FTP_PORT, HOST);
ftp.on('error', (e) => console.error(`FTP server not started: ${e.message}`));

function shutdown() {
  console.log('MiniFrame shutting down.');
  sys.jes.save();
  sessions.close();
  web.close();
  ftp.close();
  setTimeout(() => process.exit(0), 200).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
