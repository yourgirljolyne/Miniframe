//IGYWC    PROC SYSLBLK=3200
//*----------------------------------------------------------------*
//*  COMPILE A COBOL PROGRAM                                       *
//*    //COBOL.SYSIN  DD  SOURCE                                   *
//*    //COBOL.SYSLIB DD  COPYBOOK LIBRARY (OPTIONAL)              *
//*----------------------------------------------------------------*
//COBOL    EXEC PGM=IGYCRCTL,REGION=0M
//SYSPRINT DD  SYSOUT=*
//SYSLIN   DD  DSNAME=&&LOADSET,DISP=(MOD,PASS),
//             SPACE=(CYL,(1,1)),DCB=(BLKSIZE=&SYSLBLK)
