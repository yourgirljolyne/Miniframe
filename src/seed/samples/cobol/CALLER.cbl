       IDENTIFICATION DIVISION.
       PROGRAM-ID. CALLER.
      *----------------------------------------------------------------*
      * CALLER - DRIVES THE CALC SUBPROGRAM FROM A TABLE OF SCENARIOS  *
      *----------------------------------------------------------------*
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01  SCENARIO-DATA.
           05 FILLER PIC X(14) VALUE '00010000050010'.
           05 FILLER PIC X(14) VALUE '00025000042520'.
           05 FILLER PIC X(14) VALUE '00100000070030'.
       01  SCENARIO-TABLE REDEFINES SCENARIO-DATA.
           05 SCENARIO OCCURS 3 TIMES INDEXED BY SX.
              10 SC-PRINCIPAL      PIC 9(7).
              10 SC-RATE           PIC 9V9(4).
              10 SC-YEARS          PIC 99.
       01  WS-PRINCIPAL            PIC 9(7)V99.
       01  WS-RATE                 PIC 9V9(4).
       01  WS-YEARS                PIC 99.
       01  WS-RESULT               PIC 9(9)V99.
       01  WS-PROGRAM              PIC X(8) VALUE 'CALC'.
       01  OUT-PRINCIPAL           PIC $$,$$$,$$9.
       01  OUT-RATE                PIC Z9.99.
       01  OUT-RESULT              PIC $$$,$$$,$$9.99.
       PROCEDURE DIVISION.
           DISPLAY 'COMPOUND INTEREST SCENARIOS'
           DISPLAY '==========================='
           PERFORM VARYING SX FROM 1 BY 1 UNTIL SX > 3
              MOVE SC-PRINCIPAL(SX) TO WS-PRINCIPAL
              MOVE SC-RATE(SX)      TO WS-RATE
              MOVE SC-YEARS(SX)     TO WS-YEARS
              CALL WS-PROGRAM USING WS-PRINCIPAL WS-RATE WS-YEARS
                                    WS-RESULT
                 ON EXCEPTION
                    DISPLAY 'CALC NOT FOUND - CHECK STEPLIB'
                    MOVE 12 TO RETURN-CODE
                    STOP RUN
              END-CALL
              MOVE WS-PRINCIPAL TO OUT-PRINCIPAL
              COMPUTE OUT-RATE = WS-RATE * 100
              MOVE WS-RESULT TO OUT-RESULT
              DISPLAY OUT-PRINCIPAL ' AT ' OUT-RATE '% FOR '
                      WS-YEARS ' YEARS = ' OUT-RESULT
           END-PERFORM
           STOP RUN.
