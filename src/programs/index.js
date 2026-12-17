// System program registry. Each program is (ctx) => return code (may throw Abend).
import { iefbr14, iebgener, iebcopy } from './utilities.js';
import { idcams } from './idcams.js';
import { sort } from './sort.js';
import { igycrctl, binder, dsnhpc } from './compile.js';
import { dsntep2 } from './db2batch.js';
import { ikjeft01 } from './tsobatch.js';

export const PROGRAMS = {
  IEFBR14: iefbr14,
  IEBGENER: iebgener,
  ICEGENER: iebgener,
  IEBCOPY: iebcopy,
  IDCAMS: idcams,
  SORT: sort,
  ICEMAN: sort,
  DFSORT: sort,
  SYNCSORT: sort,
  IGYCRCTL: igycrctl,
  IEWL: binder,
  HEWL: binder,
  IEWBLINK: binder,
  HEWLH096: binder,
  IEWBLODI: binder,
  DSNHPC: dsnhpc,
  DSNTEP2: dsntep2,
  DSNTEP4: dsntep2,
  DSNTIAD: dsntep2,
  IKJEFT01: ikjeft01,
  IKJEFT1A: ikjeft01,
  IKJEFT1B: ikjeft01,
};

export const PROGRAM_HELP = {
  IEFBR14: 'Does nothing. Used to allocate or delete datasets through DD statements.',
  IEBGENER: 'Copies SYSUT1 to SYSUT2.',
  IEBCOPY: 'Copies or merges partitioned dataset members (COPY OUTDD=,INDD=).',
  IDCAMS: 'Access method services: DELETE, REPRO, LISTCAT, PRINT, ALTER, SET MAXCC.',
  SORT: 'Sort/merge/copy: SORT FIELDS, INCLUDE/OMIT COND, INREC/OUTREC BUILD, SUM.',
  IGYCRCTL: 'COBOL compiler. SYSIN source, SYSLIB copybooks, SYSLIN object, SYSPRINT listing.',
  IEWL: 'Binder. SYSLIN object deck(s) to SYSLMOD load library member.',
  DSNTEP2: 'Batch SQL processor. SQL statements in SYSIN, report in SYSPRINT.',
  IKJEFT01: 'TSO in batch. Commands in SYSTSIN, output in SYSTSPRT. Supports DSN RUN.',
};
