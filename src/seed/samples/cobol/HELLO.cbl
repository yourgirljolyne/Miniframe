      *================================================================*
      * HELLO     - YOUR FIRST PROGRAM ON MINIFRAME                    *
      *             DISPLAYS A GREETING, THE DATE AND A FEW SQUARES.   *
      *================================================================*
       IDENTIFICATION DIVISION.
       PROGRAM-ID. HELLO.
       AUTHOR. MINIFRAME.
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01  WS-DATE-TIME.
           05 WS-YEAR              PIC 9(4).
           05 WS-MONTH             PIC 99.
           05 WS-DAY               PIC 99.
           05 WS-HOUR              PIC 99.
           05 WS-MINUTE            PIC 99.
           05 FILLER               PIC X(11).
       01  WS-COUNTER              PIC 99     VALUE ZERO.
       01  WS-SQUARE               PIC ZZZ9.
       01  WS-NAME                 PIC X(20)  VALUE 'MAINFRAMER'.
       PROCEDURE DIVISION.
       0000-MAIN.
           MOVE FUNCTION CURRENT-DATE TO WS-DATE-TIME
           DISPLAY '*****************************************'
           DISPLAY '*   HELLO FROM MINIFRAME COBOL!         *'
           DISPLAY '*****************************************'
           DISPLAY 'WELCOME, ' FUNCTION TRIM(WS-NAME) '.'
           DISPLAY 'TODAY IS ' WS-YEAR '-' WS-MONTH '-' WS-DAY
                   ' AND THE TIME IS ' WS-HOUR ':' WS-MINUTE
           PERFORM VARYING WS-COUNTER FROM 1 BY 1
                   UNTIL WS-COUNTER > 5
               COMPUTE WS-SQUARE = WS-COUNTER ** 2
               DISPLAY 'THE SQUARE OF ' WS-COUNTER ' IS ' WS-SQUARE
           END-PERFORM
           STOP RUN.
