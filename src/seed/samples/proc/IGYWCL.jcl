//IGYWCL   PROC SYSLBLK=3200,PGMLIB='&&GOSET',GOPGM=GO
//*----------------------------------------------------------------*
//*  COMPILE AND LINK-EDIT A COBOL PROGRAM                         *
//*    //COBOL.SYSIN   DD  SOURCE                                  *
//*    //LKED.SYSLMOD  DD  DSN=YOUR.LOAD(MEMBER),DISP=SHR          *
//*----------------------------------------------------------------*
//COBOL    EXEC PGM=IGYCRCTL,REGION=0M
//SYSPRINT DD  SYSOUT=*
//SYSLIN   DD  DSNAME=&&LOADSET,DISP=(MOD,PASS),
//             SPACE=(CYL,(1,1)),DCB=(BLKSIZE=&SYSLBLK)
//LKED     EXEC PGM=HEWL,COND=(8,LT,COBOL),REGION=0M
//SYSLIB   DD  DSNAME=SYS1.LINKLIB,DISP=SHR
//SYSPRINT DD  SYSOUT=*
//SYSLIN   DD  DSNAME=&&LOADSET,DISP=(OLD,DELETE)
//SYSLMOD  DD  DSNAME=&PGMLIB(&GOPGM),
//             SPACE=(CYL,(1,1,1)),DISP=(MOD,PASS)
