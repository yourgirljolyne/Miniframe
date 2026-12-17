//#USER#B JOB (ACCT),'BACKUP PDS',CLASS=A,MSGCLASS=X,NOTIFY=&SYSUID
//*----------------------------------------------------------------*
//* BACK UP YOUR COBOL LIBRARY WITH IEBCOPY.                       *
//*----------------------------------------------------------------*
//DELETE   EXEC PGM=IDCAMS
//SYSPRINT DD SYSOUT=*
//SYSIN    DD *,SYMBOLS=JCLONLY
  DELETE &SYSUID..COBOL.BACKUP PURGE
  SET MAXCC = 0
/*
//COPY     EXEC PGM=IEBCOPY
//SYSPRINT DD SYSOUT=*
//IN       DD DSN=&SYSUID..COBOL,DISP=SHR
//OUT      DD DSN=&SYSUID..COBOL.BACKUP,DISP=(NEW,CATLG,DELETE),
//            SPACE=(TRK,(5,5,20)),DCB=(RECFM=FB,LRECL=80)
//SYSIN    DD *
  COPY OUTDD=OUT,INDD=IN
/*
