//#USER#H JOB (ACCT),'HELLO WORLD',CLASS=A,MSGCLASS=X,
//             NOTIFY=&SYSUID
//*----------------------------------------------------------------*
//* COMPILE, LINK-EDIT AND RUN THE HELLO PROGRAM IN ONE JOB.       *
//* TYPE  SUB  ON THE EDIT COMMAND LINE, THEN LOOK AT  =S;ST       *
//*----------------------------------------------------------------*
//HELLO    EXEC IGYWCLG
//COBOL.SYSIN DD DSN=&SYSUID..COBOL(HELLO),DISP=SHR
