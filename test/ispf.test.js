import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempSystem, Terminal, wait } from './ispf-harness.js';

let env, t;
before(() => {
  env = tempSystem();
  t = new Terminal(env.sys);
  t.send('ENTER', { userid: 'user01' });
  t.enter();
});
after(() => { t.close(); env.cleanup(); });

const prefixOf = (n) => t.fieldsLike('p:').find((f) => f.text === String(n).padStart(6, '0'));
const textRows = () => t.fieldsLike('t:').map((f) => f.text);

test('logon reaches the primary option menu', () => {
  assert.ok(t.has('ISPF Primary Option Menu'));
  assert.ok(t.has('User ID . : USER01'));
});

test('3.4 lists the starter data sets', () => {
  t.cmd('=3.4').enter();
  assert.ok(t.has('DSLIST - Data Sets Matching USER01'));
  for (const d of ['USER01.COBOL', 'USER01.JCL', 'USER01.LOAD']) assert.ok(t.has(d));
});

test('editor: insert, repeat, delete, copy and change', () => {
  t.cmd('=2').send('ENTER', { group: 'JCL', member: 'NEWMEM' });
  assert.ok(t.has('EDIT      USER01.JCL(NEWMEM)'));
  const first = t.fieldsLike('t:')[0];
  t.send('ENTER', { [t.nameOf(first)]: 'LINE ONE' });
  t.send('ENTER', { [t.nameOf(prefixOf(1))]: 'R2' });
  assert.deepEqual(textRows().slice(0, 3), ['LINE ONE', 'LINE ONE', 'LINE ONE']);
  t.send('ENTER', { [t.nameOf(prefixOf(2))]: 'D' });
  assert.equal(textRows().filter((x) => x === 'LINE ONE').length, 2);
  t.cmd("C 'ONE' 'TWO' ALL");
  assert.ok(t.has('==CHG>'));
  assert.deepEqual(textRows().slice(0, 2), ['LINE TWO', 'LINE TWO']);
  t.cmd('reset');
  t.send('ENTER', { [t.nameOf(prefixOf(1))]: 'C', [t.nameOf(prefixOf(2))]: 'A' });
  assert.equal(textRows().filter((x) => x === 'LINE TWO').length, 3);
  t.cmd('save');
  assert.ok(t.has('Member NEWMEM saved'));
  assert.deepEqual(env.sys.catalog.read('USER01.JCL', 'NEWMEM'), ['LINE TWO', 'LINE TWO', 'LINE TWO']);
  t.pf(3);
});

test('editor FIND positions the cursor on the match', () => {
  t.cmd('=2').send('ENTER', { group: 'COBOL', member: 'PAYROLL' });
  t.cmd('f overtime first');
  assert.ok(t.has("CHARS 'OVERTIME' found"));
  const row = t.rows()[t.scr.cursor.r];
  assert.match(row.slice(t.scr.cursor.c), /^OVERTIME/i);
  t.cmd('can');
});

test('submit from the editor and see the job in SDSF', async () => {
  t.cmd('=2').send('ENTER', { group: 'JCL', member: 'HELLO' });
  t.cmd('sub');
  assert.match(t.text(), /IKJ56250I JOB USER01H\(JOB\d{5}\) SUBMITTED/);
  await wait(1500);
  t.enter();
  assert.match(t.text(), /\$HASP165 USER01H\s+ENDED AT MF01 MAXCC=0000/);
  t.enter();
  t.cmd('=s.st');
  assert.ok(t.has('SDSF STATUS DISPLAY'));
  assert.match(t.text(), /USER01H\s+JOB\d{5}\s+USER01.*PRINT.*CC 0000/);
  const np = t.fieldsLike('np:')[0];
  t.send('ENTER', { [t.nameOf(np)]: '?' });
  assert.ok(t.has('JESMSGLG'));
  t.pf(3);
  t.send('ENTER', { [t.nameOf(t.fieldsLike('np:')[0])]: 's' });
  assert.ok(t.has('SDSF OUTPUT DISPLAY USER01H'));
  t.cmd('m', 'PF8');
  assert.ok(t.has('Bottom of Data'));
  t.pf(3);
});

test('TSO commands from option 6', () => {
  t.cmd('=6').cmd('listds jcl members');
  assert.ok(t.has('USER01.JCL'));
  assert.ok(t.has('PAYROLL'));
  t.enter();
});

test('SQL panel runs a query', () => {
  t.cmd('=d').enter();
  assert.ok(t.has('SUCCESSFUL RETRIEVAL OF'));
  t.pf(3);
});

test('X leaves ISPF for TSO READY, and ISPF comes back', () => {
  t.cmd('=x');
  assert.ok(t.has('READY'));
  t.send('ENTER', { line: 'time' });
  assert.ok(t.has('IKJ56650I TIME-'));
  t.send('ENTER', { line: 'ispf' });
  assert.ok(t.has('ISPF Primary Option Menu'));
});
