       IDENTIFICATION DIVISION.
       PROGRAM-ID. PAYROLL.
      *----------------------------------------------------------------*
      * WEEKLY PAYROLL REPORT WITH DEPARTMENT CONTROL BREAKS.          *
      *   INPUT : EMPFILE - EMPLOYEE RECORDS SORTED BY DEPARTMENT      *
      *   OUTPUT: RPTFILE - PRINTED PAYROLL REPORT                     *
      *           SUMFILE - ONE SUMMARY RECORD PER DEPARTMENT          *
      * OVERTIME ABOVE 40 HOURS IS PAID AT TIME AND A HALF.            *
      *----------------------------------------------------------------*
       ENVIRONMENT DIVISION.
       INPUT-OUTPUT SECTION.
       FILE-CONTROL.
           SELECT EMP-FILE ASSIGN TO EMPFILE
                  FILE STATUS IS WS-EMP-STATUS.
           SELECT RPT-FILE ASSIGN TO RPTFILE.
           SELECT SUM-FILE ASSIGN TO SUMFILE.
       DATA DIVISION.
       FILE SECTION.
       FD  EMP-FILE
           RECORDING MODE IS F.
           COPY EMPREC.
       FD  RPT-FILE.
       01  RPT-LINE                PIC X(80).
       FD  SUM-FILE.
       01  SUM-RECORD.
           05 SUM-DEPT             PIC X(3).
           05 SUM-COUNT            PIC 9(5).
           05 SUM-GROSS            PIC 9(9)V99.
           05 SUM-NET              PIC 9(9)V99.
           05 FILLER               PIC X(50).
       WORKING-STORAGE SECTION.
       01  WS-EMP-STATUS           PIC XX.
           88 EMP-OK                         VALUE '00'.
           88 EMP-EOF                        VALUE '10'.
       01  WS-PREV-DEPT            PIC X(3)  VALUE SPACES.
       01  WS-CALC.
           05 WS-REG-HOURS         PIC 9(3)V9.
           05 WS-OT-HOURS          PIC 9(3)V9.
           05 WS-GROSS             PIC 9(7)V99.
           05 WS-TAX               PIC 9(7)V99.
           05 WS-NET               PIC 9(7)V99.
       01  WS-TOTALS.
           05 WS-DEPT-COUNT        PIC 9(5)    VALUE 0.
           05 WS-DEPT-GROSS        PIC 9(9)V99 VALUE 0.
           05 WS-DEPT-NET          PIC 9(9)V99 VALUE 0.
           05 WS-GRAND-COUNT       PIC 9(5)    VALUE 0.
           05 WS-GRAND-GROSS       PIC 9(9)V99 VALUE 0.
           05 WS-GRAND-NET         PIC 9(9)V99 VALUE 0.
       01  WS-TODAY.
           05 WS-YYYY              PIC 9(4).
           05 WS-MM                PIC 99.
           05 WS-DD                PIC 99.
       01  HDR-1.
           05 FILLER               PIC X(22)
                                   VALUE 'MINIFRAME CORPORATION'.
           05 FILLER               PIC X(30)
                                   VALUE 'WEEKLY PAYROLL REGISTER'.
           05 FILLER               PIC X(6)  VALUE 'DATE: '.
           05 HDR-DATE             PIC X(10).
       01  HDR-2.
           05 FILLER PIC X(40)
              VALUE 'EMP ID NAME                 DPT  HOURS '.
           05 FILLER PIC X(40)
              VALUE '  RATE      GROSS       TAX        NET  '.
       01  HDR-3                   PIC X(80) VALUE ALL '-'.
       01  DTL-LINE.
           05 DTL-ID               PIC X(6).
           05 FILLER               PIC X     VALUE SPACE.
           05 DTL-NAME             PIC X(20).
           05 FILLER               PIC X     VALUE SPACE.
           05 DTL-DEPT             PIC X(3).
           05 FILLER               PIC X     VALUE SPACE.
           05 DTL-HOURS            PIC ZZ9.9.
           05 DTL-OT               PIC X     VALUE SPACE.
           05 DTL-RATE             PIC ZZ9.99.
           05 FILLER               PIC X     VALUE SPACE.
           05 DTL-GROSS            PIC ZZ,ZZ9.99.
           05 FILLER               PIC XX    VALUE SPACES.
           05 DTL-TAX              PIC Z,ZZ9.99.
           05 FILLER               PIC XX    VALUE SPACES.
           05 DTL-NET              PIC ZZ,ZZ9.99.
       01  BRK-LINE.
           05 FILLER               PIC X(9)  VALUE '   ** DEP'.
           05 FILLER               PIC X(2)  VALUE 'T '.
           05 BRK-DEPT             PIC X(3).
           05 FILLER               PIC X(8)  VALUE ' TOTAL: '.
           05 BRK-COUNT            PIC ZZ9.
           05 FILLER               PIC X(13) VALUE ' EMPLOYEES   '.
           05 BRK-GROSS            PIC $$$$,$$9.99.
           05 FILLER               PIC X(9)  VALUE SPACES.
           05 BRK-NET              PIC $$$$,$$9.99.
       01  TOT-LINE.
           05 FILLER               PIC X(16) VALUE '   ** GRAND TOTA'.
           05 FILLER               PIC X(8)  VALUE 'L:      '.
           05 TOT-COUNT            PIC ZZ9.
           05 FILLER               PIC X(13) VALUE ' EMPLOYEES   '.
           05 TOT-GROSS            PIC $$$$,$$9.99.
           05 FILLER               PIC X(9)  VALUE SPACES.
           05 TOT-NET              PIC $$$$,$$9.99.
       PROCEDURE DIVISION.
       0000-MAINLINE.
           PERFORM 1000-INITIALIZE
           PERFORM 2000-PROCESS-EMPLOYEE UNTIL EMP-EOF
           PERFORM 3000-FINISH
           STOP RUN.
      *
       1000-INITIALIZE.
           OPEN INPUT  EMP-FILE
                OUTPUT RPT-FILE SUM-FILE
           IF NOT EMP-OK
              DISPLAY 'PAYROLL: CANNOT OPEN EMPFILE, STATUS '
                      WS-EMP-STATUS
              MOVE 16 TO RETURN-CODE
              STOP RUN
           END-IF
           MOVE FUNCTION CURRENT-DATE(1:8) TO WS-TODAY
           STRING WS-YYYY '-' WS-MM '-' WS-DD DELIMITED BY SIZE
                  INTO HDR-DATE
           WRITE RPT-LINE FROM HDR-1
           WRITE RPT-LINE FROM HDR-2 AFTER ADVANCING 2 LINES
           WRITE RPT-LINE FROM HDR-3
           PERFORM 8000-READ-EMPLOYEE
           MOVE EMP-DEPT TO WS-PREV-DEPT.
      *
       2000-PROCESS-EMPLOYEE.
           IF EMP-DEPT NOT = WS-PREV-DEPT
              PERFORM 2500-DEPARTMENT-BREAK
           END-IF
           PERFORM 2100-CALCULATE-PAY
           MOVE EMP-ID     TO DTL-ID
           MOVE EMP-NAME   TO DTL-NAME
           MOVE EMP-DEPT   TO DTL-DEPT
           MOVE EMP-HOURS  TO DTL-HOURS
           MOVE EMP-RATE   TO DTL-RATE
           MOVE WS-GROSS   TO DTL-GROSS
           MOVE WS-TAX     TO DTL-TAX
           MOVE WS-NET     TO DTL-NET
           IF WS-OT-HOURS > ZERO
              MOVE '*' TO DTL-OT
           ELSE
              MOVE SPACE TO DTL-OT
           END-IF
           WRITE RPT-LINE FROM DTL-LINE
           ADD 1        TO WS-DEPT-COUNT
           ADD WS-GROSS TO WS-DEPT-GROSS
           ADD WS-NET   TO WS-DEPT-NET
           PERFORM 8000-READ-EMPLOYEE.
      *
       2100-CALCULATE-PAY.
           IF EMP-HOURS > 40
              MOVE 40 TO WS-REG-HOURS
              COMPUTE WS-OT-HOURS = EMP-HOURS - 40
           ELSE
              MOVE EMP-HOURS TO WS-REG-HOURS
              MOVE ZERO      TO WS-OT-HOURS
           END-IF
           COMPUTE WS-GROSS ROUNDED =
                   (WS-REG-HOURS * EMP-RATE) +
                   (WS-OT-HOURS * EMP-RATE * 1.5)
           EVALUATE TRUE
              WHEN WS-GROSS <= 1000
                 COMPUTE WS-TAX ROUNDED = WS-GROSS * 0.10
              WHEN WS-GROSS <= 3000
                 COMPUTE WS-TAX ROUNDED =
                         100 + (WS-GROSS - 1000) * 0.20
              WHEN OTHER
                 COMPUTE WS-TAX ROUNDED =
                         500 + (WS-GROSS - 3000) * 0.30
           END-EVALUATE
           SUBTRACT WS-TAX FROM WS-GROSS GIVING WS-NET.
      *
       2500-DEPARTMENT-BREAK.
           MOVE WS-PREV-DEPT  TO BRK-DEPT SUM-DEPT
           MOVE WS-DEPT-COUNT TO BRK-COUNT SUM-COUNT
           MOVE WS-DEPT-GROSS TO BRK-GROSS SUM-GROSS
           MOVE WS-DEPT-NET   TO BRK-NET SUM-NET
           WRITE RPT-LINE FROM BRK-LINE
           MOVE SPACES TO RPT-LINE
           WRITE RPT-LINE
           WRITE SUM-RECORD
           ADD WS-DEPT-COUNT TO WS-GRAND-COUNT
           ADD WS-DEPT-GROSS TO WS-GRAND-GROSS
           ADD WS-DEPT-NET   TO WS-GRAND-NET
           INITIALIZE WS-DEPT-COUNT WS-DEPT-GROSS WS-DEPT-NET
           MOVE EMP-DEPT TO WS-PREV-DEPT.
      *
       3000-FINISH.
           IF WS-DEPT-COUNT > 0
              PERFORM 2500-DEPARTMENT-BREAK
           END-IF
           MOVE WS-GRAND-COUNT TO TOT-COUNT
           MOVE WS-GRAND-GROSS TO TOT-GROSS
           MOVE WS-GRAND-NET   TO TOT-NET
           WRITE RPT-LINE FROM HDR-3
           WRITE RPT-LINE FROM TOT-LINE
           CLOSE EMP-FILE RPT-FILE SUM-FILE
           DISPLAY 'PAYROLL: ' WS-GRAND-COUNT ' EMPLOYEES PROCESSED'.
      *
       8000-READ-EMPLOYEE.
           READ EMP-FILE
              AT END SET EMP-EOF TO TRUE
           END-READ.
