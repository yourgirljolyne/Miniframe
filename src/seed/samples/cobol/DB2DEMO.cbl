       IDENTIFICATION DIVISION.
       PROGRAM-ID. DB2DEMO.
      *----------------------------------------------------------------*
      * DB2DEMO - EMBEDDED SQL DEMONSTRATION                           *
      *   1. SELECT INTO  : HEADCOUNT AND AVERAGE SALARY               *
      *   2. CURSOR       : EMPLOYEE LIST JOINED TO DEPARTMENTS        *
      *   3. UPDATE       : 3% RAISE FOR THE DEPARTMENT IN THE PARM    *
      * RUN UNDER IKJEFT01 WITH  RUN PROGRAM(DB2DEMO) PARMS('D21')     *
      *----------------------------------------------------------------*
       DATA DIVISION.
       WORKING-STORAGE SECTION.
           EXEC SQL INCLUDE SQLCA END-EXEC.
       01  HV-EMPNO                PIC X(6).
       01  HV-FIRSTNME             PIC X(12).
       01  HV-LASTNAME             PIC X(15).
       01  HV-DEPTNAME             PIC X(30).
       01  HV-SALARY               PIC S9(7)V99 COMP-3.
       01  HV-COUNT                PIC S9(9)    COMP.
       01  HV-AVG                  PIC S9(7)V99 COMP-3.
       01  HV-DEPT                 PIC X(3).
       01  WS-SAL-OUT              PIC ZZZ,ZZ9.99.
       01  WS-COUNT-OUT            PIC ZZ9.
       01  WS-CODE-OUT             PIC -(8)9.
       01  WS-ROWS                 PIC 9(4) VALUE 0.
       01  WS-LINE                 PIC X(72).
           EXEC SQL DECLARE EMPCUR CURSOR FOR
                SELECT E.EMPNO, E.FIRSTNME, E.LASTNAME,
                       D.DEPTNAME, E.SALARY
                  FROM EMP E
                  JOIN DEPT D ON E.WORKDEPT = D.DEPTNO
                 ORDER BY D.DEPTNAME, E.LASTNAME
           END-EXEC.
       LINKAGE SECTION.
       01  PARM-AREA.
           05 PARM-LENGTH          PIC S9(4) COMP.
           05 PARM-DEPT            PIC X(3).
       PROCEDURE DIVISION USING PARM-AREA.
       0000-MAIN.
           EXEC SQL WHENEVER SQLERROR GO TO 9999-SQL-ERROR END-EXEC
           PERFORM 1000-STATISTICS
           PERFORM 2000-LIST-EMPLOYEES
           IF PARM-LENGTH > 0
              PERFORM 3000-GIVE-RAISE
           END-IF
           GOBACK.
      *
       1000-STATISTICS.
           EXEC SQL
                SELECT COUNT(*), AVG(SALARY)
                  INTO :HV-COUNT, :HV-AVG
                  FROM EMP
           END-EXEC
           MOVE HV-COUNT TO WS-COUNT-OUT
           MOVE HV-AVG   TO WS-SAL-OUT
           DISPLAY 'EMPLOYEES ON FILE: ' WS-COUNT-OUT
                   '   AVERAGE SALARY: ' WS-SAL-OUT
           DISPLAY ' '.
      *
       2000-LIST-EMPLOYEES.
           DISPLAY 'EMPNO  NAME                        '
                   'DEPARTMENT                SALARY'
           DISPLAY '------ --------------------------- '
                   '---------------------- ----------'
           EXEC SQL OPEN EMPCUR END-EXEC
           PERFORM UNTIL SQLCODE NOT = 0
              EXEC SQL
                   FETCH EMPCUR
                    INTO :HV-EMPNO, :HV-FIRSTNME, :HV-LASTNAME,
                         :HV-DEPTNAME, :HV-SALARY
              END-EXEC
              IF SQLCODE = 0
                 ADD 1 TO WS-ROWS
                 MOVE HV-SALARY TO WS-SAL-OUT
                 MOVE SPACES TO WS-LINE
                 STRING HV-FIRSTNME DELIMITED BY SPACE
                        ' '         DELIMITED BY SIZE
                        HV-LASTNAME DELIMITED BY SIZE
                        INTO WS-LINE
                 DISPLAY HV-EMPNO ' ' WS-LINE(1:27) ' '
                         HV-DEPTNAME(1:22) ' ' WS-SAL-OUT
              END-IF
           END-PERFORM
           EXEC SQL CLOSE EMPCUR END-EXEC
           DISPLAY WS-ROWS ' ROWS FETCHED'.
      *
       3000-GIVE-RAISE.
           MOVE PARM-DEPT TO HV-DEPT
           EXEC SQL
                UPDATE EMP
                   SET SALARY = SALARY * 1.03
                 WHERE WORKDEPT = :HV-DEPT
           END-EXEC
           IF SQLCODE = 100
              DISPLAY 'NO EMPLOYEES IN DEPARTMENT ' HV-DEPT
           ELSE
              MOVE SQLERRD(3) TO WS-COUNT-OUT
              DISPLAY 'RAISE APPLIED TO ' WS-COUNT-OUT
                      ' EMPLOYEE(S) IN DEPARTMENT ' HV-DEPT
              EXEC SQL COMMIT END-EXEC
           END-IF.
      *
       9999-SQL-ERROR.
           MOVE SQLCODE TO WS-CODE-OUT
           DISPLAY 'SQL ERROR, SQLCODE=' WS-CODE-OUT
           DISPLAY SQLERRMC
           MOVE 12 TO RETURN-CODE
           GOBACK.
