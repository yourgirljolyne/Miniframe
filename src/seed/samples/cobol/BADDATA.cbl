       IDENTIFICATION DIVISION.
       PROGRAM-ID. BADDATA.
      *----------------------------------------------------------------*
      * BADDATA - ADDS UP AMOUNTS READ FROM SYSIN.                     *
      * ONE OF THE INPUT RECORDS IS NOT NUMERIC, SO THE ADD FAILS      *
      * WITH THE MOST FAMOUS ABEND OF THEM ALL: S0C7 DATA EXCEPTION.   *
      *                                                                *
      * EXERCISE: GUARD THE ADD WITH                                   *
      *     IF WS-AMOUNT IS NUMERIC ... ELSE ... END-IF                *
      * RECOMPILE AND THE JOB WILL END WITH CC 0000.                   *
      *----------------------------------------------------------------*
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01  WS-INPUT.
           05 WS-AMOUNT-X          PIC X(5).
           05 WS-AMOUNT REDEFINES WS-AMOUNT-X
                                   PIC 9(3)V99.
       01  WS-TOTAL                PIC 9(7)V99 VALUE ZERO.
       01  WS-TOTAL-OUT            PIC Z,ZZZ,ZZ9.99.
       01  WS-RECORDS              PIC 99 VALUE ZERO.
       PROCEDURE DIVISION.
           PERFORM 4 TIMES
              ACCEPT WS-INPUT
              ADD 1 TO WS-RECORDS
              DISPLAY 'RECORD ' WS-RECORDS ': ' WS-AMOUNT-X
              ADD WS-AMOUNT TO WS-TOTAL
           END-PERFORM
           MOVE WS-TOTAL TO WS-TOTAL-OUT
           DISPLAY 'TOTAL: ' WS-TOTAL-OUT
           STOP RUN.
