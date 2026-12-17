import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempSystem } from './ispf-harness.js';

let env;
before(() => { env = tempSystem(); env.sys.ensureUser('USER01'); });
after(() => env.cleanup());

function run(records) {
  const job = env.sys.jes.submit(records, 'USER01');
  return new Promise((resolve) => {
    const t = setInterval(() => { if (job.status === 'OUTPUT') { clearInterval(t); resolve(job); } }, 25);
  });
}
const member = (m) => env.sys.catalog.read('USER01.JCL', m);
const dd = (job, name, step) => job.spool.find((s) => s.ddname === name && (!step || s.stepname === step))?.lines || [];

for (const [m, cc] of [['HELLO', 'CC 0000'], ['ALLOC', 'CC 0000'], ['CONDDEMO', 'CC 0004'], ['COMPILE', 'CC 0000'],
  ['PAYROLL', 'CC 0000'], ['DB2RUN', 'CC 0000'], ['SQLBATCH', 'CC 0000'], ['SORTDEMO', 'CC 0000'],
  ['IDCAMS', 'CC 0000'], ['ABEND', 'ABEND S0C7'], ['CALLDEMO', 'CC 0000'], ['BACKUP', 'CC 0000']]) {
  test(`sample job ${m} ends ${cc}`, async () => {
    const job = await run(member(m));
    assert.equal(job.maxcc, cc, dd(job, 'JESMSGLG').join('\n'));
  });
}

test('PAYROLL writes a register with department totals', async () => {
  const job = await run(member('PAYROLL'));
  const rpt = dd(job, 'RPTFILE').join('\n');
  assert.match(rpt, /WEEKLY PAYROLL REGISTER/);
  assert.match(rpt, /DEPT\s+D11 TOTAL:\s+4 EMPLOYEES/);
});

test('IF on a step that did not run is false', async () => {
  const job = await run([
    '//T1 JOB (A),CLASS=A',
    '//S0 EXEC PGM=IEFBR14',
    '//S1 EXEC PGM=IEFBR14,COND=(0,LE)',
    '//   IF (S1.RC = 0) THEN',
    '//S2 EXEC PGM=IEFBR14',
    '//   ENDIF',
  ]);
  const log = dd(job, 'JESMSGLG').join('\n');
  assert.match(log, /S2\s+FLUSH/);
});

test('JCL error for unknown program gives S806', async () => {
  const job = await run(['//T2 JOB (A),CLASS=A', '//S1 EXEC PGM=NOSUCH']);
  assert.equal(job.maxcc, 'ABEND S806');
});

test('missing data set is a JCL error', async () => {
  const job = await run(['//T3 JOB (A),CLASS=A', '//S1 EXEC PGM=IEFBR14', "//DD1 DD DSN=USER01.NOT.THERE,DISP=SHR"]);
  assert.equal(job.maxcc, 'JCL ERROR');
});
