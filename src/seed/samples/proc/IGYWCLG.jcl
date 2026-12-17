//IGYWCLG  PROC SYSLBLK=3200,GOPGM=GO
//*----------------------------------------------------------------*
//*  COMPILE, LINK-EDIT AND RUN A COBOL PROGRAM                    *
//*    //COBOL.SYSIN DD  SOURCE                                    *
//*    //GO.SYSIN    DD  INPUT FOR ACCEPT (OPTIONAL)               *
//*----------------------------------------------------------------*
//COBOL    EXEC PGM=IGYCRCTL,REGION=0M
//SYSPRINT DD  SYSOUT=*
//SYSLIN   DD  DSNAME=&&LOADSET,DISP=(MOD,PASS),
//             SPACE=(CYL,(1,1)),DCB=(BLKSIZE=&SYSLBLK)
//LKED     EXEC PGM=HEWL,COND=(8,LT,COBOL),REGION=0M
//SYSLIB   DD  DSNAME=SYS1.LINKLIB,DISP=SHR
//SYSPRINT DD  SYSOUT=*
//SYSLIN   DD  DSNAME=&&LOADSET,DISP=(OLD,DELETE)
//SYSLMOD  DD  DSNAME=&&GOSET(&GOPGM),SPACE=(CYL,(1,1,1)),
//             DISP=(MOD,PASS)
//GO       EXEC PGM=*.LKED.SYSLMOD,COND=((8,LT,COBOL),(4,LT,LKED)),
//             REGION=0M
//SYSOUT   DD  SYSOUT=*
