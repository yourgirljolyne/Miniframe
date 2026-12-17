// The "machine": catalog + SQL database + JES2, wired together.
import fs from 'node:fs';
import path from 'node:path';
import { Catalog } from './storage/catalog.js';
import { Db2 } from './storage/db2.js';
import { Jes2 } from './jes/jes2.js';
import { seedSystem, seedUser, seedDatabase } from './seed/seed.js';

export function createSystem(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const sys = {};
  sys.dataDir = dataDir;
  sys.catalog = new Catalog(dataDir);
  sys.db = new Db2(path.join(dataDir, 'db2.sqlite'));
  sys.jes = new Jes2(dataDir, sys);
  sys.ipl = new Date();
  if (seedSystem(sys.catalog)) sys.jes.log('IEA101A START SYSTEM - INITIAL PROGRAM LOAD COMPLETE', 'MASTER');
  if (seedDatabase(sys.db)) sys.jes.log('DSN9022I DB2A DSNYASCP START DB2 NORMAL COMPLETION - SAMPLE TABLES CREATED', 'DB2A');
  sys.ensureUser = (user) => {
    const created = seedUser(sys.catalog, user);
    if (created) sys.jes.log(`IKJ56455I ${user} NEW USER - STARTER DATASETS ALLOCATED`, 'TSO');
    return created;
  };
  sys.jes.log('$HASP426 SPECIFY OPTIONS - JES2 READY', 'JES2');
  return sys;
}
