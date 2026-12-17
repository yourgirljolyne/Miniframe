# MiniFrame

**A z/OS-flavoured mainframe you can run in a browser tab.** Log on to a 3270 terminal, edit COBOL in an
ISPF editor, submit JCL to JES2, read your output in SDSF, query a DB2-style database, and move files
in and out over FTP. It is all written from scratch in plain Node.js, with no runtime dependencies.

![ISPF editor with COBOL syntax colouring](docs/screenshots/04-edit-cobol.png)

> MiniFrame is a personal learning and portfolio project. It is a simulator, not an emulator of real
> IBM hardware, and it runs none of IBM's software. It is not affiliated with or endorsed by IBM.
> z/OS, ISPF, SDSF, JES2, DB2 and CICS are trademarks of IBM.

## What's inside

| Area | What you get |
|---|---|
| **3270 terminal** | Browser 3270 client: fields, protected and unprotected areas, insert mode, autoskip, PF1–24, PA1, Clear, point-and-shoot, four colour themes, 24/32/43-row models |
| **ISPF** | Primary Option Menu, Edit/View/Browse, member lists, 3.4 DSLIST, 3.2 allocate/rename/delete, 3.3 move/copy, option 4 foreground compile, option 6 TSO command shell, settings, tutorial, `=x.y` jumps, `TSO` and `SDSF` from any command line |
| **ISPF editor** | Line commands `I D R C M A B CC MM DD RR > < UC LC COLS`; primary commands `FIND`, `CHANGE ALL`, `RFIND`, `LOCATE`, `SAVE`, `CANCEL`, `SUBMIT`, `CAPS`, `HILITE`; COBOL, JCL and SQL highlighting |
| **JCL and JES2** | `JOB`/`EXEC`/`DD`, cataloged procedures with overrides (`IGYWCL`, `IGYWCLG`), symbolics, `&&TEMP` data sets, `DISP`, `COND=`, `IF/THEN/ELSE/ENDIF` (including `ABEND` and `RUN`), `NOTIFY=`, in-stream data, `$HASP`/`IEF` messages, held classes |
| **COBOL** | A compiler with a real listing and diagnostics, plus a runtime with fixed-point decimal maths: `PIC` editing, `REDEFINES`, `OCCURS`, 88-levels, `EVALUATE`, `PERFORM VARYING`, `STRING`/`UNSTRING`/`INSPECT`, `CALL ... USING`, `COPY`, sequential file I/O with `FILE STATUS`, intrinsic functions, embedded `EXEC SQL` with cursors, and abends such as **S0C7** and **S0CB** |
| **Utilities** | `IEFBR14`, `IEBGENER`, `IEBCOPY`, `IDCAMS`, `SORT` (`INCLUDE`/`OMIT`, `INREC`/`OUTREC`, `SUM`), `IGYCRCTL`, `IEWL`, `DSNTEP2`, `IKJEFT01` |
| **SDSF** | `ST`, `DA`, `I`, `O`, `H` and `LOG` panels; `PREFIX`/`OWNER` filters; NP commands `S ? SJ P C H A`; browsing output and the system log |
| **Data sets** | A catalog of sequential and partitioned data sets with RECFM, LRECL and member statistics, persisted to disk |
| **SQL** | A DB2-flavoured SQL panel and batch `DSNTEP2`, backed by SQLite, with seeded `EMP` and `DEPT` tables |
| **File transfer** | An FTP server that behaves like z/OS FTP (MVS listings, PDS directories, `SITE FILETYPE=JES` to submit jobs and fetch output), IND$FILE-style upload and download in the browser, and a REST API modelled on z/OSMF |
| **TSO** | `LISTDS`, `LISTCAT`, `ALLOC`, `DELETE`, `RENAME`, `SUBMIT`, `STATUS`, `CANCEL`, `OUTPUT`, `CALL`, `SEND`, `TIME`, `PROFILE` and more, plus TSO READY outside ISPF |

## Quick start

You need **Node.js 22.13 or later**. There is nothing else to install.

```sh
git clone https://github.com/yourgirljolyne/Miniframe.git
cd Miniframe
npm start
```

Open **http://localhost:3270**. Type any user ID (for example `USER01`), press **Enter**, and you're
on. New user IDs get their own starter libraries with sample COBOL, JCL and data. There are no passwords.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3270` | Web terminal and REST API |
| `FTP_PORT` | `2121` | FTP server |
| `HOST` | `127.0.0.1` | Address to listen on (set `0.0.0.0` to expose it, at your own risk: there are no passwords) |
| `DATA_DIR` | `./data` | Where data sets, the database and the spool are kept |

## A first tour

1. **Option 2** (Edit): Group `COBOL`, Member `HELLO`. Try `F OVERTIME` in `PAYROLL`, or type `I` over a line number.
2. Go to `USER01.JCL(PAYROLL)` and type **`SUB`** on the command line. A few seconds later you get the
   `$HASP165 ... ENDED ... MAXCC=0000` notify.
3. Type **`=S.ST`** to open SDSF. Put **`?`** next to the job, then **`S`** next to `RPTFILE` to read the payroll register.
4. Submit **`ABEND`** to watch a data exception (**S0C7**) and the recovery step that runs because of `IF (ABEND)`.
5. **Option D** runs SQL against `EMP` and `DEPT`. **Option 4** compiles, links and runs a program in the foreground.
6. Press **F1** anywhere for help, or choose **T** on the main menu for the tutorial.

### Sample jobs (in `USER01.JCL`)

| Member | What it shows |
|---|---|
| `HELLO` | Compile, link and go with the `IGYWCLG` procedure |
| `PAYROLL` | A five-step batch: IDCAMS cleanup, compile and link, SORT, a COBOL report with control breaks, then print a summary |
| `DB2RUN` | COBOL with embedded SQL and a cursor |
| `SQLBATCH` | `DSNTEP2` batch SQL |
| `SORTDEMO` | `INCLUDE COND`, `OUTREC BUILD` and `SUM` |
| `IDCAMS` | `REPRO`, `PRINT`, `LISTCAT` |
| `CONDDEMO` | `COND=` and `IF/THEN/ELSE` steps that run or are skipped |
| `CALLDEMO` | A static `CALL` between two COBOL programs |
| `ABEND` | S0C7 data exception with CEE3207S, and an `IF (ABEND)` recovery step |
| `ALLOC`, `BACKUP` | `IEFBR14` allocation and `IEBCOPY` |

## Moving files in and out

### In the browser

Click **File transfer** in the top bar to upload a file to a data set or member, or download one
(text or binary). In DSLIST you can also type **`DL`** next to a data set to download it.

### FTP

The FTP server talks like z/OS FTP: data set names are qualified by your user ID unless you quote them,
and `CWD` into a PDS lists its members.

Text transfers need ASCII mode (`-B` in curl). Binary mode sends fixed-length records, just like the real thing.

```sh
curl -B ftp://user01:x@localhost:2121/                                  # list your data sets
curl -B ftp://user01:x@localhost:2121/COBOL/PAYROLL -o PAYROLL.cbl       # download a member
curl -B -T MYPROG.cbl ftp://user01:x@localhost:2121/COBOL/MYPROG         # upload a member
curl -Q "SITE FILETYPE=JES" -T myjob.jcl ftp://user01:x@localhost:2121/  # submit a job
```

Any FTP client that supports passive mode works, for example FileZilla, WinSCP or `lftp`.
After `SITE FILETYPE=JES`, `STOR` submits a job, `LIST` shows your jobs, and `RETR JOB00042` fetches the job's whole output.

### REST (z/OSMF-style)

Authenticate with HTTP Basic (any password) or an `X-Session` header from a logged-on terminal.

```sh
curl -u user01:x "http://localhost:3270/zosmf/restfiles/ds?dslevel=USER01"
curl -u user01:x "http://localhost:3270/zosmf/restfiles/ds/USER01.COBOL(HELLO)"
curl -u user01:x -X PUT --data-binary @MYPROG.cbl "http://localhost:3270/zosmf/restfiles/ds/USER01.COBOL(MYPROG)"
curl -u user01:x -X PUT -H "Content-Type: text/plain" --data-binary @myjob.jcl http://localhost:3270/zosmf/restjobs/jobs
curl -u user01:x "http://localhost:3270/zosmf/restjobs/jobs?owner=USER01"
curl -u user01:x "http://localhost:3270/zosmf/restjobs/jobs/USER01H/JOB00001/files"
```

## Keyboard

| Key | 3270 meaning |
|---|---|
| Enter | Enter (Ctrl+Enter is a new line) |
| F1–F12, Shift+F1–F12 | PF1–PF24 (F3 End, F7/F8 scroll, F12 Cancel) |
| Esc | PA1 / Attention |
| Tab, Shift+Tab | Next or previous input field |
| Insert | Toggle insert mode |
| Ctrl+End or Ctrl+K | Erase to the end of the field |
| Page Up, Page Down | PF7, PF8 |
| Double-click | Move the cursor there and press Enter (point-and-shoot) |

## Screenshots

| | |
|---|---|
| ![Logon](docs/screenshots/01-logon.png) TSO logon | ![Primary menu](docs/screenshots/03-primary-menu.png) ISPF Primary Option Menu |
| ![JCL](docs/screenshots/05-edit-jcl.png) JCL with highlighting | ![Member list](docs/screenshots/06-member-list.png) Member list |
| ![SDSF](docs/screenshots/08-sdsf-status.png) SDSF status display | ![Job data sets](docs/screenshots/09-sdsf-datasets.png) A job's output data sets |
| ![Payroll report](docs/screenshots/10-sdsf-payroll-report.png) COBOL payroll report | ![S0C7](docs/screenshots/11-sdsf-abend-s0c7.png) An S0C7 abend |
| ![SQL](docs/screenshots/13-sql-output.png) SQL results | ![Foreground](docs/screenshots/14-foreground-compile.png) Foreground compile and run (ISPF blue theme) |
| ![TSO](docs/screenshots/15-tso-command.png) TSO commands (amber theme) | ![File transfer](docs/screenshots/17-file-transfer.png) File transfer |

To retake them, run `node scripts/screenshots.mjs`. It starts a fresh system, drives the terminal in
headless Edge or Chrome through the DevTools protocol, and writes the PNGs to `docs/screenshots/`.

## How it works

```
 browser ──HTTP/JSON──▶ src/net/http.js ──▶ src/ispf/session.js ──▶ panels (menu, edit, dslist, sdsf, sql …)
 (public/app.js:                                  │
  a 3270 field model)                             ▼
 FTP client ──────────▶ src/net/ftpd.js ──▶ src/system.js ──▶ catalog · JES2 · DB2 · TSO
 curl / scripts ──────▶ /zosmf/* REST              │
                                                   ▼
                              src/jes  ──▶ src/programs (IDCAMS, SORT, IGYCRCTL, IEWL …) ──▶ src/cobol
```

- **The server owns the screen.** As on a real 3270, the browser is a dumb terminal. Each panel renders
  protected text and input fields into an 80-column screen. The client sends back the AID key, the
  modified fields and the cursor position, and the panel decides what happens next.
- **COBOL** is lexed with fixed-format column rules, parsed into an AST, compiled to an object deck
  (`IGYCRCTL`, with a numbered listing and `MFCnnnn` diagnostics flagged inline), and bound into a load module
  (`IEWL`). The runtime keeps working storage as real bytes, so `REDEFINES`, signed zoned decimal
  and S0C7 on bad data all behave as they should. Arithmetic uses BigInt fixed-point, not floats.
  `COMP` and `COMP-3` are accepted and compute correctly, but are held as zoned decimal rather than
  binary or packed bytes.
- **JES2** is a queue of jobs: JCL is parsed and converted (procedures, overrides, symbols),
  steps run with their `COND`/`IF` logic, DDs are allocated against the catalog, and SYSOUT goes to spool.
- **Storage** is a JSON catalog plus member files under `DATA_DIR`. The SQL engine is SQLite through
  Node's built-in `node:sqlite`.

```sh
npm test    # 38 tests: COBOL, JCL jobs, ISPF navigation and editing, FTP and REST
```

## Further reading

- IBM's own [z/OS samples and tools on GitHub](https://github.com/IBM/IBM-Z-zOS)
- The IBM Z Xplore learning platform, for practice on a real z/OS system

## License

[MIT](LICENSE)
