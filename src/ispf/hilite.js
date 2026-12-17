// Editor syntax colouring in the style of ISPF HILITE.
// Colours: g green (default), r red (keywords), w white (literals), t turquoise (comments),
// y yellow (special characters), b blue (sequence areas), p pink (labels / paragraph names).

const COBOL_WORDS = new Set(`
ACCEPT ACCESS ADD ADVANCING AFTER ALL ALPHABETIC ALSO ALTER AND ANY ARE AREA ASCENDING ASSIGN AT AUTHOR
BEFORE BINARY BLANK BLOCK BOTTOM BY CALL CANCEL CHARACTER CHARACTERS CLOSE COMP COMP-3 COMP-4 COMP-5 COMPUTATIONAL
COMPUTATIONAL-3 COMPUTE CONFIGURATION CONTAINS CONTENT CONTINUE CONVERTING COPY CORR CORRESPONDING COUNT DATA
DATE DATE-COMPILED DATE-WRITTEN DAY DAY-OF-WEEK DECLARATIVES DELETE DELIMITED DELIMITER DEPENDING DESCENDING
DISPLAY DIVIDE DIVISION DOWN DUPLICATES DYNAMIC ELSE END END-ADD END-CALL END-COMPUTE END-DELETE END-DIVIDE
END-EVALUATE END-EXEC END-IF END-MULTIPLY END-PERFORM END-READ END-RETURN END-REWRITE END-SEARCH END-START
END-STRING END-SUBTRACT END-UNSTRING END-WRITE ENVIRONMENT EOP EQUAL ERROR EVALUATE EXCEPTION EXEC EXIT EXTEND
EXTERNAL FALSE FD FILE FILE-CONTROL FILLER FIRST FOR FROM FUNCTION GIVING GLOBAL GO GOBACK GREATER HIGH-VALUE
HIGH-VALUES I-O I-O-CONTROL IDENTIFICATION IF IN INDEX INDEXED INITIAL INITIALIZE INPUT INPUT-OUTPUT INSPECT
INSTALLATION INTO INVALID IS JUST JUSTIFIED KEY LABEL LEADING LESS LINAGE LINE LINES LINKAGE LOCAL-STORAGE LOW-VALUE
LOW-VALUES MERGE MODE MOVE MULTIPLY NEGATIVE NEXT NO NOT NUMERIC OBJECT-COMPUTER OCCURS OF OFF OMITTED ON OPEN
OPTIONAL OR ORDER ORGANIZATION OTHER OUTPUT OVERFLOW PACKED-DECIMAL PADDING PAGE PERFORM PIC PICTURE POINTER
POSITIVE PROCEDURE PROCEED PROGRAM PROGRAM-ID QUOTE QUOTES RANDOM READ RECORD RECORDING RECORDS REDEFINES
REFERENCE RELATIVE RELEASE REMAINDER REPLACING RETURN RETURN-CODE REWRITE ROUNDED RUN SEARCH SECTION SECURITY SELECT
SENTENCE SEPARATE SEQUENCE SEQUENTIAL SET SIGN SIZE SORT SOURCE SOURCE-COMPUTER SPACE SPACES SPECIAL-NAMES STANDARD
START STATUS STOP STRING SUBTRACT SYNC SYNCHRONIZED TALLYING TEST THAN THEN THROUGH THRU TIME TIMES TO TOP TRAILING
TRUE UNSTRING UNTIL UP UPON USAGE USING VALUE VALUES VARYING WHEN WITH WORKING-STORAGE WRITE ZERO ZEROES ZEROS
SQL INCLUDE DECLARE CURSOR FETCH SELECT WHERE ORDER GROUP HAVING INSERT UPDATE INTO VALUES WHENEVER SQLERROR SQLWARNING
`.trim().split(/\s+/));

const JCL_OPS = new Set(['JOB', 'EXEC', 'DD', 'PROC', 'PEND', 'SET', 'IF', 'THEN', 'ELSE', 'ENDIF', 'INCLUDE', 'JCLLIB', 'OUTPUT', 'CNTL', 'ENDCNTL', 'EXPORT', 'XMIT', 'COMMAND']);

const SQL_WORDS = new Set(`
SELECT FROM WHERE AND OR NOT IN IS NULL LIKE BETWEEN ORDER BY GROUP HAVING DISTINCT AS ON JOIN INNER LEFT RIGHT OUTER
FULL CROSS UNION ALL EXCEPT INTERSECT INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE VIEW INDEX DROP ALTER ADD
PRIMARY KEY FOREIGN REFERENCES UNIQUE CHECK DEFAULT CHAR CHARACTER VARCHAR INTEGER INT SMALLINT BIGINT DECIMAL DEC
NUMERIC DATE TIME TIMESTAMP COUNT SUM AVG MIN MAX CASE WHEN THEN ELSE END FETCH FIRST ROWS ROW ONLY WITH UR COMMIT
ROLLBACK ASC DESC LIMIT EXISTS COALESCE VALUE CURRENT SUBSTR UPPER LOWER TRIM LENGTH
`.trim().split(/\s+/));

/** Guess the language from the data set name and content. */
export function langFor(dsn, records = []) {
  const quals = String(dsn || '').toUpperCase().split('.');
  const has = (...q) => quals.some((x) => q.includes(x));
  if (has('COBOL', 'CBL', 'COB', 'COPYLIB', 'COPY', 'SAMPLIB', 'SOURCE', 'SRC')) {
    if (records.some((r) => /^\/\/\S*\s+(JOB|EXEC|DD|PROC)\b/.test(r))) return 'JCL';
    return 'COBOL';
  }
  if (has('JCL', 'CNTL', 'PROCLIB', 'PROCS', 'JCLLIB')) return 'JCL';
  if (has('SQL', 'SPUFI', 'DDL')) return 'SQL';
  const head = records.slice(0, 30).join('\n');
  if (/^\/\/\S*\s+(JOB|EXEC|DD)\b/m.test(head)) return 'JCL';
  if (/\b(IDENTIFICATION|PROCEDURE)\s+DIVISION\b/i.test(head) || /^.{6}[ *].*\bPIC\b/m.test(head)) return 'COBOL';
  if (/^\s*(SELECT|CREATE|INSERT|UPDATE|DELETE)\b/im.test(head)) return 'SQL';
  return null;
}

function paint(arr, from, to, ch) {
  for (let i = from; i < to && i < arr.length; i++) arr[i] = ch;
}

/** Colour quoted literals in place; returns ranges so other rules skip them. */
function quotes(text, arr, startCol = 0) {
  const ranges = [];
  let i = startCol;
  while (i < text.length) {
    const c = text[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j++;
      paint(arr, i, Math.min(j + 1, text.length), 'w');
      ranges.push([i, j + 1]);
      i = j + 1;
    } else i++;
  }
  return ranges;
}

function words(text, from, to, arr, set, inRange, color = 'r') {
  const re = /[A-Za-z0-9#@$-]+/g;
  re.lastIndex = from;
  let m;
  while ((m = re.exec(text)) && m.index < to) {
    if (inRange(m.index)) continue;
    let w = m[0].toUpperCase();
    if (w.endsWith('-')) w = w.replace(/-+$/, '');
    if (set.has(w)) paint(arr, m.index, Math.min(m.index + m[0].length, to), color);
  }
}

function specials(text, from, to, arr, inRange, chars) {
  for (let i = from; i < to && i < text.length; i++) if (chars.includes(text[i]) && !inRange(i)) arr[i] = 'y';
}

export function hilite(lang, text) {
  const arr = new Array(text.length).fill('g');
  if (!lang) return arr.join('');
  if (lang === 'COBOL') {
    paint(arr, 0, 6, 'b');
    if (text.length > 72) paint(arr, 72, text.length, 'b');
    const ind = text[6];
    if (ind === '*' || ind === '/') { paint(arr, 6, Math.min(72, text.length), 't'); return arr.join(''); }
    if (ind === 'D' || ind === 'd') arr[6] = 'p';
    const area = text.slice(0, 72);
    const rs = quotes(area, arr, 7);
    const inR = (i) => rs.some(([a, b]) => i >= a && i < b);
    words(area, 7, area.length, arr, COBOL_WORDS, inR);
    specials(area, 7, area.length, arr, inR, '.()=+*/<>:,');
    // paragraph / section names in area A
    const m = /^.{7}([A-Za-z0-9][A-Za-z0-9-]*)(\s+SECTION)?\s*\.\s*$/i.exec(area);
    if (m && !COBOL_WORDS.has(m[1].toUpperCase())) paint(arr, 7, 7 + m[1].length, 'p');
    return arr.join('');
  }
  if (lang === 'JCL') {
    if (text.startsWith('//*')) {
      paint(arr, 0, Math.min(72, text.length), 't');
    } else if (text.startsWith('//')) {
      paint(arr, 0, 2, 'b');
      const m = /^\/\/(\S*)(\s+)(\S+)/.exec(text);
      if (m) {
        paint(arr, 2, 2 + m[1].length, 'p');
        const opAt = 2 + m[1].length + m[2].length;
        if (JCL_OPS.has(m[3].toUpperCase())) paint(arr, opAt, opAt + m[3].length, 'r');
        const restAt = opAt + m[3].length;
        const area = text.slice(0, 72);
        const rs = quotes(area, arr, restAt);
        const inR = (i) => rs.some(([a, b]) => i >= a && i < b);
        specials(area, restAt, area.length, arr, inR, '=,()&*.');
        // comments after the operands (text after the first blank outside quotes)
        let i = restAt;
        while (i < area.length && area[i] === ' ') i++;
        let q = false;
        for (; i < area.length; i++) {
          if (area[i] === "'") q = !q;
          if (!q && area[i] === ' ') { paint(arr, i, area.length, 't'); break; }
        }
      }
    } else if (text.startsWith('/*')) paint(arr, 0, text.length, 'b');
    if (text.length > 72) paint(arr, 72, text.length, 'b');
    return arr.join('');
  }
  if (lang === 'SQL') {
    const dash = text.indexOf('--');
    const end = dash >= 0 ? dash : text.length;
    const rs = quotes(text.slice(0, end), arr, 0);
    const inR = (i) => rs.some(([a, b]) => i >= a && i < b);
    words(text, 0, end, arr, SQL_WORDS, inR);
    specials(text, 0, end, arr, inR, '(),;=<>*.');
    if (dash >= 0 && !inR(dash)) paint(arr, dash, text.length, 't');
    return arr.join('');
  }
  return arr.join('');
}
