// First-start system datasets, DB2 sample tables, and the per-user starter kit.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = (dir, name) => fs.readFileSync(path.join(here, 'samples', dir, name), 'utf8').replace(/\r/g, '').replace(/\n$/, '').split('\n');

// id(6) name(20) dept(3) hours 9(3)V9 rate 9(3)V99  -- all names are fictional
const EMPLOYEES = [
  ['100010', 'HARRIET VOSS', 'D01', '0400', '06275'],
  ['100020', 'MILO ACKERLY', 'D11', '0455', '05850'],
  ['100030', 'PRIYA RAMSDEN', 'D11', '0400', '11240'],
  ['100040', 'OSCAR TELLWRIGHT', 'D21', '0380', '03990'],
  ['100050', 'GRETA LINDQVIST', 'D11', '0420', '10525'],
  ['100060', 'TOBIAS NAKAMURA', 'E01', '0400', '04410'],
  ['100070', 'ADELINE FERREIRA', 'D21', '0500', '03725'],
  ['100080', 'CORMAC DELANEY', 'D01', '0400', '08890'],
  ['100090', 'SUNNIVA HOLT', 'E01', '0350', '04160'],
  ['100100', 'RAFAEL OKONKWO', 'D21', '0410', '04050'],
  ['100110', 'BEATRIX KOWALCZYK', 'D11', '0400', '12780'],
  ['100120', 'LEOPOLD ASHGROVE', 'E01', '0445', '03980'],
];

export function employeeRecords() {
  return EMPLOYEES.map(([id, name, dept, hours, rate]) => id + name.padEnd(20) + dept + hours + rate);
}

const SQL_SEED = `
CREATE TABLE IF NOT EXISTS DEPT (
  DEPTNO   CHAR(3)     NOT NULL PRIMARY KEY,
  DEPTNAME VARCHAR(30) NOT NULL,
  MGRNO    CHAR(6),
  LOCATION VARCHAR(20)
);
CREATE TABLE IF NOT EXISTS EMP (
  EMPNO    CHAR(6)     NOT NULL PRIMARY KEY,
  FIRSTNME VARCHAR(12) NOT NULL,
  LASTNAME VARCHAR(15) NOT NULL,
  WORKDEPT CHAR(3)     REFERENCES DEPT(DEPTNO),
  JOB      CHAR(8),
  HIREDATE DATE,
  SALARY   DECIMAL(9,2),
  BONUS    DECIMAL(9,2)
);
CREATE TABLE IF NOT EXISTS PROJECT (
  PROJNO   CHAR(6)     NOT NULL PRIMARY KEY,
  PROJNAME VARCHAR(24) NOT NULL,
  DEPTNO   CHAR(3)     REFERENCES DEPT(DEPTNO),
  RESPEMP  CHAR(6)     REFERENCES EMP(EMPNO),
  PRSTDATE DATE,
  PRENDATE DATE
);
INSERT INTO DEPT VALUES
 ('D01','ADMINISTRATION','100010','HEAD OFFICE'),
 ('D11','SYSTEMS PROGRAMMING','100110','DATA CENTER'),
 ('D21','OPERATIONS','100070','DATA CENTER'),
 ('E01','CUSTOMER SUPPORT','100060','REMOTE');
INSERT INTO EMP VALUES
 ('100010','HARRIET','VOSS','D01','MANAGER','2009-03-02',130500.00,5000.00),
 ('100020','MILO','ACKERLY','D11','ANALYST','2018-07-16',121700.00,1200.00),
 ('100030','PRIYA','RAMSDEN','D11','SYSPROG','2012-01-09',233800.00,3000.00),
 ('100040','OSCAR','TELLWRIGHT','D21','OPERATOR','2020-10-05',83000.00,500.00),
 ('100050','GRETA','LINDQVIST','D11','SYSPROG','2015-05-18',218900.00,2500.00),
 ('100060','TOBIAS','NAKAMURA','E01','MANAGER','2011-11-28',91700.00,2000.00),
 ('100070','ADELINE','FERREIRA','D21','MANAGER','2008-04-21',77500.00,1500.00),
 ('100080','CORMAC','DELANEY','D01','ANALYST','2016-09-12',184900.00,1000.00),
 ('100090','SUNNIVA','HOLT','E01','CLERK','2022-02-14',86500.00,300.00),
 ('100100','RAFAEL','OKONKWO','D21','OPERATOR','2019-06-03',84200.00,400.00),
 ('100110','BEATRIX','KOWALCZYK','D11','MANAGER','2006-08-30',265800.00,6000.00),
 ('100120','LEOPOLD','ASHGROVE','E01','CLERK','2023-01-23',82800.00,250.00);
INSERT INTO PROJECT VALUES
 ('MF1000','JCL MODERNISATION','D11','100030','2026-01-05','2026-09-30'),
 ('MF1010','BATCH WINDOW TUNING','D21','100070','2026-03-01',NULL),
 ('MF1020','PAYROLL REWRITE','D01','100080','2025-11-10','2026-12-31'),
 ('MF1030','HELP DESK PORTAL','E01','100060','2026-06-15',NULL);
`;

export function seedDatabase(db) {
  const has = db.tables().some((t) => t.name === 'EMP');
  if (has) return false;
  db.db.exec(SQL_SEED);
  return true;
}

const PROCS = ['IGYWC', 'IGYWCL', 'IGYWCLG'];

export function seedSystem(cat) {
  let created = false;
  if (!cat.exists('SYS1.PROCLIB')) { cat.allocate('SYS1.PROCLIB', { dsorg: 'PO', recfm: 'FB', lrecl: 80, owner: 'SYS1' }); created = true; }
  for (const p of PROCS) if (!cat.hasMember('SYS1.PROCLIB', p)) cat.write('SYS1.PROCLIB', p, sample('proc', `${p}.jcl`), { user: 'SYS1' });
  if (!cat.exists('SYS1.LINKLIB')) cat.allocate('SYS1.LINKLIB', { dsorg: 'PO', recfm: 'U', owner: 'SYS1' });
  if (!cat.exists('SYS1.SAMPLIB')) {
    cat.allocate('SYS1.SAMPLIB', { dsorg: 'PO', recfm: 'FB', lrecl: 80, owner: 'SYS1' });
    for (const f of fs.readdirSync(path.join(here, 'samples', 'cobol'))) cat.write('SYS1.SAMPLIB', f.replace(/\..*$/, ''), sample('cobol', f), { user: 'SYS1' });
  }
  if (!cat.exists('SYS1.PARMLIB')) {
    cat.allocate('SYS1.PARMLIB', { dsorg: 'PO', recfm: 'FB', lrecl: 80, owner: 'SYS1' });
    cat.write('SYS1.PARMLIB', 'IEASYS00', [
      '/* MINIFRAME SYSTEM PARAMETERS - FOR DISPLAY ONLY */',
      'SYSNAME=MF01,',
      'CLPA,',
      'MAXUSER=250,',
      'PROG=(00),',
      'SMF=00',
    ], { user: 'SYS1' });
  }
  return created;
}

/** Give a new user their starter datasets. Returns true when anything was created. */
export function seedUser(cat, user) {
  if (cat.exists(`${user}.JCL`)) return false;
  const own = { owner: user };
  cat.allocate(`${user}.JCL`, { dsorg: 'PO', recfm: 'FB', lrecl: 80, ...own });
  cat.allocate(`${user}.COBOL`, { dsorg: 'PO', recfm: 'FB', lrecl: 80, ...own });
  cat.allocate(`${user}.COPYLIB`, { dsorg: 'PO', recfm: 'FB', lrecl: 80, ...own });
  cat.allocate(`${user}.LOAD`, { dsorg: 'PO', recfm: 'U', ...own });
  cat.allocate(`${user}.DATA.EMPLOYEE`, { dsorg: 'PS', recfm: 'FB', lrecl: 80, ...own });
  for (const f of fs.readdirSync(path.join(here, 'samples', 'jcl'))) {
    const recs = sample('jcl', f).map((l) => l.replace(/#USER#/g, user));
    cat.write(`${user}.JCL`, f.replace(/\..*$/, ''), recs, { user });
  }
  for (const f of fs.readdirSync(path.join(here, 'samples', 'cobol'))) cat.write(`${user}.COBOL`, f.replace(/\..*$/, ''), sample('cobol', f), { user });
  for (const f of fs.readdirSync(path.join(here, 'samples', 'copy'))) cat.write(`${user}.COPYLIB`, f.replace(/\..*$/, ''), sample('copy', f), { user });
  cat.write(`${user}.DATA.EMPLOYEE`, null, employeeRecords(), { user });
  return true;
}
