//#USER#C JOB (ACCT),'COMPILE',CLASS=A,MSGCLASS=X,NOTIFY=&SYSUID
//*----------------------------------------------------------------*
//* COMPILE AND LINK ANY PROGRAM INTO YOUR LOAD LIBRARY.           *
//* CHANGE THE MEMBER NAME ON THE SET STATEMENT, THEN SUBMIT.      *
//*----------------------------------------------------------------*
//         SET MEM=HELLO
//CL       EXEC IGYWCL
//COBOL.SYSIN  DD DSN=&SYSUID..COBOL(&MEM),DISP=SHR
//COBOL.SYSLIB DD DSN=&SYSUID..COPYLIB,DISP=SHR
//LKED.SYSLMOD DD DSN=&SYSUID..LOAD(&MEM),DISP=SHR
