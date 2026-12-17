      *----------------------------------------------------------------*
      * EMPREC - EMPLOYEE MASTER RECORD (LRECL 80)                     *
      *----------------------------------------------------------------*
       01  EMP-RECORD.
           05 EMP-ID               PIC X(6).
           05 EMP-NAME             PIC X(20).
           05 EMP-DEPT             PIC X(3).
           05 EMP-HOURS            PIC 9(3)V9.
           05 EMP-RATE             PIC 9(3)V99.
           05 FILLER               PIC X(42).
