       IDENTIFICATION DIVISION.
       PROGRAM-ID. CALC.
      *----------------------------------------------------------------*
      * CALC - SUBPROGRAM: COMPOUND INTEREST                           *
      *   CALL 'CALC' USING PRINCIPAL RATE YEARS RESULT                *
      * WORKING-STORAGE KEEPS ITS VALUES BETWEEN CALLS, SO WS-CALLS    *
      * COUNTS HOW OFTEN WE HAVE BEEN CALLED.                          *
      *----------------------------------------------------------------*
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01  WS-YEAR                 PIC 99.
       01  WS-CALLS                PIC 9(4) VALUE ZERO.
       LINKAGE SECTION.
       01  LK-PRINCIPAL            PIC 9(7)V99.
       01  LK-RATE                 PIC 9V9(4).
       01  LK-YEARS                PIC 99.
       01  LK-RESULT               PIC 9(9)V99.
       PROCEDURE DIVISION USING LK-PRINCIPAL LK-RATE LK-YEARS
                                LK-RESULT.
           ADD 1 TO WS-CALLS
           MOVE LK-PRINCIPAL TO LK-RESULT
           PERFORM VARYING WS-YEAR FROM 1 BY 1
                   UNTIL WS-YEAR > LK-YEARS
              COMPUTE LK-RESULT ROUNDED = LK-RESULT * (1 + LK-RATE)
           END-PERFORM
           DISPLAY '  (CALC HAS BEEN CALLED ' WS-CALLS ' TIME(S))'
           GOBACK.
