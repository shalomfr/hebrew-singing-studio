; Inno Setup 6 - כלי שירה. נבנה על ידי build.py (שמעביר את ההגדרות /D...).
; הקובץ שמור כ-UTF-8 עם BOM.
#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif
#ifndef Stage
  #error Stage (תיקיית ההרכבה) לא הוגדרה - להריץ דרך build.py
#endif
#ifndef OutDir
  #define OutDir "."
#endif
#define AppTitle "כלי שירה"
#define DataFolder "ShiraStudio"

[Setup]
AppId={{B4E7D2A1-5C3F-4E8B-9A16-7D0F2C84E5A9}
AppName={#AppTitle}
AppVersion={#AppVersion}
AppVerName={#AppTitle} {#AppVersion}
DefaultDirName={localappdata}\Programs\ShiraStudio
DefaultGroupName={#AppTitle}
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
AppMutex=ShiraStudioRunning
SetupIconFile={#SourcePath}app.ico
UninstallDisplayIcon={app}\launcher\app.ico
UninstallDisplayName={#AppTitle}
LicenseFile={#Stage}\license.rtf
OutputDir={#OutDir}
OutputBaseFilename=ShiraStudio-Setup-{#AppVersion}
Compression=lzma2/normal
SolidCompression=yes
LZMANumBlockThreads=4
WizardStyle=modern
ShowLanguageDialog=no
VersionInfoVersion={#AppVersion}
VersionInfoDescription={#AppTitle}

[Languages]
Name: "hebrew"; MessagesFile: "compiler:Languages\Hebrew.isl"

[CustomMessages]
hebrew.DesktopIcon=יצירת קיצור דרך בשולחן העבודה
hebrew.RunApp=הפעלת {#AppTitle}
hebrew.AskDeleteData=למחוק גם את השירים, המילון האישי והגדרות הדפדפן של התוכנה?%n%nבחירה ב"לא" משאירה אותם במחשב, והם יחזרו אם תתקינו שוב.
hebrew.DataKept=השירים והמילון נשארו בתיקייה:%n%1

[Tasks]
Name: "desktopicon"; Description: "{cm:DesktopIcon}"; Flags: unchecked

[InstallDelete]
; בשדרוג מנקים קודם את קבצי התוכנה הישנים (נתוני המשתמש נמצאים בתיקייה אחרת ולא נוגעים בהם)
Type: filesandordirs; Name: "{app}\python"
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\ffmpeg"

[Files]
Source: "{#Stage}\python\*"; DestDir: "{app}\python"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#Stage}\app\*"; DestDir: "{app}\app"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#Stage}\ffmpeg\*"; DestDir: "{app}\ffmpeg"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#Stage}\licenses\*"; DestDir: "{app}\licenses"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#SourcePath}launcher.pyw"; DestDir: "{app}\launcher"; Flags: ignoreversion
Source: "{#SourcePath}app.ico"; DestDir: "{app}\launcher"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#AppTitle}"; Filename: "{app}\python\pythonw.exe"; Parameters: """{app}\launcher\launcher.pyw"""; WorkingDir: "{app}\launcher"; IconFilename: "{app}\launcher\app.ico"
Name: "{autodesktop}\{#AppTitle}"; Filename: "{app}\python\pythonw.exe"; Parameters: """{app}\launcher\launcher.pyw"""; WorkingDir: "{app}\launcher"; IconFilename: "{app}\launcher\app.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\python\pythonw.exe"; Parameters: """{app}\launcher\launcher.pyw"""; WorkingDir: "{app}\launcher"; Description: "{cm:RunApp}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; קבצים שנוצרו בזמן ריצה בתוך תיקיית התוכנה (למשל מטמון numba), לא נתוני משתמש
Type: filesandordirs; Name: "{app}\python"
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\ffmpeg"
Type: filesandordirs; Name: "{app}\launcher"
Type: filesandordirs; Name: "{app}\licenses"

[Code]
function DataDir: String;
begin
  Result := ExpandConstant('{localappdata}\{#DataFolder}');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep <> usPostUninstall then
    Exit;
  if not DirExists(DataDir) then
    Exit;
  { מחיקה אוטומטית רק אם התבקשה במפורש (/DELETEDATA); בהסרה שקטה רגילה הנתונים נשמרים }
  if ExpandConstant('{param:DELETEDATA|0}') = '1' then
    DelTree(DataDir, True, True, True)
  else if not UninstallSilent then
  begin
    if MsgBox(CustomMessage('AskDeleteData'), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(DataDir, True, True, True);
  end;
end;
