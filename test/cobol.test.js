import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCobol, fixed } from './cobol-harness.js';
import { editNumber } from '../src/cobol/picture.js';
import { parseDec, mul, decToString } from '../src/cobol/decimal.js';
import { Db2 } from '../src/storage/db2.js';
import { seedDatabase } from '../src/seed/seed.js';

const prog = (data, proc) => fixed(`IDENTIFICATION DIVISION.
PROGRAM-ID. T.
DATA DIVISION.
WORKING-STORAGE SECTION.
${data}
PROCEDURE DIVISION.
${proc}
    STOP RUN.`);

test('decimal arithmetic is exact', () => {
  assert.equal(Number(decToString(mul(parseDec('1.15'), parseDec('100')))), 115);
  assert.equal(decToString(mul(parseDec('0.1'), parseDec('0.2'))), '0.02');
});

test('edited pictures', () => {
  const ed = (pic, v) => editNumber(pic, parseDec(v));

  assert.equal(ed('ZZ,ZZ9.99', '1234.5'), ' 1,234.50');
  assert.equal(ed('$$$,$$9.99', '42'), '    $42.00');
  assert.equal(ed('ZZ9.99CR', '-5'), '  5.00CR');
  assert.equal(ed('ZZ9.99CR', '5'), '  5.00  ');
  assert.equal(ed('***9', '12'), '**12');
  assert.equal(ed('-ZZ9', '-7'), '-  7');
});

test('control flow, strings and tables', () => {
  const r = runCobol(prog(`
01 WS-I     PIC 99.
01 WS-TOT   PIC 9(5) VALUE 0.
01 WS-NAME  PIC X(20) VALUE 'GRACE HOPPER'.
01 WS-CNT   PIC 99 VALUE 0.
01 WS-OUT   PIC X(30) VALUE SPACES.
01 WS-T.
   05 WS-E OCCURS 5 PIC 9(3).
01 WS-CODE  PIC X VALUE 'B'.
   88 IS-B  VALUE 'B'.`, `
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > 5
       COMPUTE WS-E(WS-I) = WS-I * WS-I
       ADD WS-E(WS-I) TO WS-TOT
    END-PERFORM
    DISPLAY 'TOTAL ' WS-TOT
    INSPECT WS-NAME TALLYING WS-CNT FOR ALL 'P'
    DISPLAY 'PS ' WS-CNT
    STRING WS-NAME(1:5) DELIMITED BY SIZE '-'
       FUNCTION UPPER-CASE('ok') DELIMITED BY SIZE
       INTO WS-OUT
    DISPLAY WS-OUT
    EVALUATE TRUE
      WHEN IS-B DISPLAY 'IT IS B'
      WHEN OTHER DISPLAY 'NOT B'
    END-EVALUATE`));
  assert.equal(r.rc, 0, JSON.stringify(r.diags));
  assert.deepEqual(r.out.map((l) => l.trimEnd()), ['TOTAL 00055', 'PS 02', 'GRACE-OK', 'IT IS B']);
});

test('COMPUTE inside IF with spaced minus (regression)', () => {
  const r = runCobol(prog(`
01 H PIC 9(3)V9 VALUE 45.5.
01 O PIC 9(3)V9.
01 E PIC ZZ9.9.`, `
    IF H > 40
       COMPUTE O = H - 40
    END-IF
    MOVE O TO E
    DISPLAY E`));
  assert.deepEqual(r.out, ['  5.5']);
});

test('bad numeric data abends S0C7', () => {
  const r = runCobol(prog(`
01 A PIC X(3) VALUE '1A3'.
01 N REDEFINES A PIC 999.
01 T PIC 9(5) VALUE 0.`, `
    ADD N TO T`));
  assert.equal(r.abend, 'S0C7');
});

test('divide by zero abends S0CB unless ON SIZE ERROR', () => {
  const r1 = runCobol(prog(`01 A PIC 9 VALUE 0.\n01 B PIC 9 VALUE 5.`, `    DIVIDE A INTO B`));
  assert.equal(r1.abend, 'S0CB');
  const r2 = runCobol(prog(`01 A PIC 9 VALUE 0.\n01 B PIC 9 VALUE 5.`, `    DIVIDE A INTO B ON SIZE ERROR DISPLAY 'CAUGHT' END-DIVIDE`));
  assert.deepEqual(r2.out, ['CAUGHT']);
});

test('file I/O with FILE STATUS and EOF', () => {
  const src = fixed(`IDENTIFICATION DIVISION.
PROGRAM-ID. COPYF.
ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT IN-F ASSIGN TO INDD FILE STATUS IS WS-ST.
    SELECT OUT-F ASSIGN TO OUTDD.
DATA DIVISION.
FILE SECTION.
FD IN-F.
01 IN-R PIC X(10).
FD OUT-F.
01 OUT-R PIC X(12).
WORKING-STORAGE SECTION.
01 WS-ST PIC XX.
01 WS-N  PIC 9 VALUE 0.
PROCEDURE DIVISION.
    OPEN INPUT IN-F OUTPUT OUT-F
    PERFORM UNTIL WS-ST = '10'
       READ IN-F
         AT END CONTINUE
         NOT AT END ADD 1 TO WS-N
            MOVE IN-R TO OUT-R
            WRITE OUT-R
       END-READ
    END-PERFORM
    DISPLAY 'COPIED ' WS-N ' STATUS ' WS-ST
    CLOSE IN-F OUT-F
    STOP RUN.`);
  const r = runCobol(src, { files: { INDD: ['ALPHA', 'BETA'] } });
  assert.deepEqual(r.out, ['COPIED 2 STATUS 10']);
  assert.deepEqual(r.written.OUTDD, ['ALPHA', 'BETA']);
});

test('embedded SQL: SELECT INTO and SQLCODE', () => {
  const db = new Db2(':memory:');
  seedDatabase(db);
  const src = fixed(`IDENTIFICATION DIVISION.
PROGRAM-ID. SQLT.
DATA DIVISION.
WORKING-STORAGE SECTION.
01 WS-CNT PIC S9(4) COMP.
01 WS-D   PIC -9999.
    EXEC SQL INCLUDE SQLCA END-EXEC.
PROCEDURE DIVISION.
    EXEC SQL SELECT COUNT(*) INTO :WS-CNT FROM EMP END-EXEC
    DISPLAY 'EMPS ' WS-CNT
    EXEC SQL SELECT COUNT(*) INTO :WS-CNT FROM NOSUCH END-EXEC
    MOVE SQLCODE TO WS-D
    DISPLAY 'SQLCODE ' WS-D
    STOP RUN.`);
  const r = runCobol(src, { db });
  assert.deepEqual(r.out, ['EMPS 0012', 'SQLCODE -0204']);
});

test('compile errors give RC 12 and a listing message', () => {
  const r = runCobol(prog('01 A PIC 9.', '    MOVE 1 TO NOSUCH-FIELD'));
  assert.ok(r.compileRc >= 8);
  assert.ok(r.listing.some((l) => /==\d+==>/.test(l)));
});
