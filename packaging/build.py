# -*- coding: utf-8 -*-
"""בונה את מתקין ה-Windows של כלי שירה (Inno Setup).

שימוש אישי בלבד: המתקין כולל את בנק הקול TIGER, שתנאיו אוסרים הפצה. אין להעלות את קובץ ההתקנה
לשום מקום (Releases, שיתוף קבצים וכו'), ואין להכניס קבצים של בנק הקול למאגר.

הרצה (נתיבי המקור מועברים כפרמטרים או כמשתני סביבה, אין נתיבים קבועים בקוד):

    python packaging/build.py --build-dir D:\\build ^
        --voice-src "...\\Voice Library\\TIGER_DS_v106" ^
        --sf2 ...\\GeneralUser-GS.sf2 --sf2-license ...\\GeneralUser-GS-LICENSE.txt ^
        --ffmpeg-dir ...\\bin

משתני סביבה מקבילים: SHIRA_BUILD_DIR, SHIRA_VOICE_SRC, SHIRA_SF2, SHIRA_SF2_LICENSE,
SHIRA_FFMPEG_DIR, SHIRA_ISCC, SHIRA_VERSION.

מה נבנה בתיקיית --build-dir:
    downloads\\   קבצים שהורדו (Python המוטבע, טקסט GPL)
    staging\\     התוכנה המורכבת: python\\ app\\ ffmpeg\\ licenses\\ license.rtf
    output\\      קובץ ההתקנה
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from importlib import metadata
from pathlib import Path

PY_VERSION = "3.12.10"
EMBED_URL = f"https://www.python.org/ftp/python/{PY_VERSION}/python-{PY_VERSION}-embed-amd64.zip"
GPL_URL = "https://www.gnu.org/licenses/gpl-3.0.txt"
PACKAGING = Path(__file__).resolve().parent
REPO = PACKAGING.parent

# קבצי הקוד של התוכנה שנכנסים להתקנה (ללא בדיקות, אתר, קבצי הרצה למפתחים)
APP_FILES = ["server.py", "audio_mix.py", "audio_splice.py", "diffsinger_engine.py", "hebrew_phonemes.py",
             "nakdan.py", "transcribe.py", "routes_export.py", "routes_transport.py", "routes_voices.py",
             "כלי-שירה.html"]
APP_DIRS = ["static"]

# מתוך בנק הקול נכנס רק מה שהמנוע קורא, ועוד הקרדיט והרישיון
VOICE_KEEP = ["credit.txt", "character.yaml", "dsconfig.yaml", "extra/LICENSE.md",
              "dsacoustic/acoustic.onnx", "dsacoustic/phonemes.txt", "dsacoustic/dsconfig.yaml", "dsacoustic/*.emb",
              "dsdur/dsconfig.yaml", "dsdur/files/*.onnx", "dsdur/files/*.txt", "dsdur/files/*.emb",
              "dspitch/dsconfig.yaml", "dspitch/files/*.onnx", "dspitch/files/*.txt", "dspitch/files/*.emb",
              "dsvocoder/tgm_hifigan.onnx", "dsvocoder/vocoder.yaml"]
VOICE_REL = Path("models/tiger/TIGER_DS_v106_PACK/Voice Library/TIGER_DS_v106")
VC_DLLS = ("msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll", "vcruntime140.dll", "vcruntime140_1.dll",
           "concrt140.dll", "vcomp140.dll")

# tbb12: שכבת הריבוי-תהליכים האופציונלית של numba (tbbpool); בלעדיה numba משתמשת בשכבה אחרת
OPTIONAL_DLLS = {"tbb12.dll"}


def say(text: str) -> None:
    print(f"[build] {text}", flush=True)


def run(command: list, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run([str(c) for c in command], check=True, **kwargs)


def download(url: str, target: Path) -> Path:
    if not target.exists():
        say(f"מוריד {url}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url, timeout=120) as response, open(target, "wb") as handle:
            shutil.copyfileobj(response, handle)
    return target


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def remove_tree(path: Path) -> None:
    if path.exists():
        shutil.rmtree(path, ignore_errors=True)
    if path.exists():       # תיקייה שננעלה: ניסיון שני דרך PowerShell
        subprocess.run(["powershell", "-NoProfile", "-Command", f"Remove-Item -LiteralPath '{path}' -Recurse -Force"], check=False)


# ---------- Python מוטבע + תלויות ----------
def build_python(stage: Path, downloads: Path, vc_dir: Path) -> None:
    target = stage / "python"
    archive = download(EMBED_URL, downloads / "embed" / Path(EMBED_URL).name)
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(target)
    exe = target / "python.exe"
    # Python מהמקור הרשמי חייב להיות חתום על ידי PSF
    signature = subprocess.run(
        ["powershell", "-NoProfile", "-Command", f"$s=Get-AuthenticodeSignature -LiteralPath '{exe}'; \"$($s.Status)|$($s.SignerCertificate.Subject)\""],
        capture_output=True, text=True).stdout.strip()
    say(f"חתימת python.exe: {signature}")
    if not signature.startswith("Valid|") or "Python Software Foundation" not in signature:
        raise SystemExit("חתימת python.exe לא תקינה")

    site = target / "Lib" / "site-packages"
    site.mkdir(parents=True)
    requirements = [line.strip() for line in (REPO / "requirements.txt").read_text(encoding="utf-8").splitlines()
                    if line.strip() and not line.startswith("#") and not line.lower().startswith("pytest")]
    req_file = stage.parent / "requirements-runtime.txt"
    req_file.write_text("\n".join(requirements) + "\n", encoding="utf-8")
    say("מתקין תלויות מ-PyPI לתוך ה-Python המוטבע")
    run([sys.executable, "-I", "-m", "pip", "install", "--isolated", "--index-url", "https://pypi.org/simple",
         "--target", site, "--cache-dir", stage.parent / "pip-cache", "--only-binary=:all:", "--no-binary=sf2utils",
         "--no-compile", "-r", req_file])
    # פירוק פריטים שאינם צריכים להישלח או שמכילים נתיבי מכונת הבנייה
    remove_tree(site / "bin")
    for stray in site.glob("*.whl"):
        stray.unlink()
    # ._pth: מצב מבודד (מתעלם מ-PYTHONPATH/PYTHONHOME; בלי 'import site' גם לא נטענות חבילות המשתמש) + נתיבי התוכנה
    (target / "python312._pth").write_text("python312.zip\n.\nLib\\site-packages\n..\\app\n", encoding="utf-8")
    # ספריות זמן-ריצה של Visual C++ (פריסה מקומית ליד python.exe)
    copy_vc_runtime(target, vc_dir)
    (stage.parent / "pip-freeze.txt").write_text(
        "\n".join(sorted(f"{d.metadata['Name']}=={d.version}" for d in metadata.distributions(path=[str(site)]))) + "\n",
        encoding="utf-8")


def file_version(path: Path) -> tuple:
    out = subprocess.run(["powershell", "-NoProfile", "-Command", f"(Get-Item -LiteralPath '{path}').VersionInfo.FileVersion"],
                         capture_output=True, text=True).stdout.strip()
    return tuple(int(x) for x in re.findall(r"\d+", out)[:4])


def copy_vc_runtime(python_dir: Path, vc_dir: Path) -> None:
    """מעתיק ל-python\\ את ספריות ה-VC++ שהחבילות צריכות, ומחליף ספרייה קיימת רק בגרסה חדשה יותר."""
    needed = imported_vc_dlls(python_dir.parent)
    say(f"ספריות VC++ ש-pyd/dll מייבאים: {sorted(needed)}")
    for name in sorted(needed | {"vcruntime140.dll", "vcruntime140_1.dll"}):
        source = vc_dir / name
        target = python_dir / name
        if not source.is_file():
            raise SystemExit(f"חסרה {name} ב-{vc_dir}")
        if not target.exists() or file_version(source) > file_version(target):
            shutil.copy2(source, target)
            say(f"  {name} {'.'.join(map(str, file_version(target)))}")


def imported_vc_dlls(stage: Path) -> set[str]:
    sys.path.insert(0, os.environ.get("SHIRA_PEFILE_DIR", ""))
    try:
        import pefile
    except ImportError:
        raise SystemExit("דרוש pefile: pip install pefile (או SHIRA_PEFILE_DIR)")
    found: set[str] = set()
    for pattern in ("*.pyd", "*.dll"):
        for path in stage.rglob(pattern):
            try:
                pe = pefile.PE(str(path), fast_load=True)
                pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])
            except Exception:  # noqa: BLE001
                continue
            for entry in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):
                name = entry.dll.decode().lower()
                if name in VC_DLLS:
                    found.add(name)
            pe.close()
    return found


def audit_dependencies(root: Path) -> list[str]:
    """מחזיר תלויות DLL של קבצי pyd/dll/exe שאינן ארוזות וגם אינן DLL של Windows עצמה (אמורה להיות ריקה)."""
    import pefile

    bundled = {p.name.lower() for p in root.rglob("*") if p.suffix.lower() in (".dll", ".pyd", ".exe")}
    system = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
    missing: set[str] = set()
    for path in root.rglob("*"):
        if path.suffix.lower() not in (".dll", ".pyd", ".exe"):
            continue
        try:
            pe = pefile.PE(str(path), fast_load=True)
            pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"]])
        except Exception:  # noqa: BLE001
            continue
        for entry in getattr(pe, "DIRECTORY_ENTRY_IMPORT", []):
            name = entry.dll.decode().lower()
            if name in bundled or name in OPTIONAL_DLLS or name.startswith("api-ms-win-") or name.startswith("ext-ms-win-"):
                continue
            if name in VC_DLLS or name.startswith("ucrtbase"):
                missing.add(f"{name} (נדרש על ידי {path.name})")
            elif not (system / name).exists():
                missing.add(f"{name} (נדרש על ידי {path.name})")
        pe.close()
    return sorted(missing)


def compile_python(stage: Path) -> None:
    """מקמפל מראש (מאיץ את ההפעלה הראשונה); -s מוחק את נתיב מכונת הבנייה מתוך הקבצים."""
    python = stage / "python" / "python.exe"
    for folder in (stage / "python" / "Lib" / "site-packages", stage / "app"):
        run([python, "-I", "-m", "compileall", "-q", "-j", "0", "-s", stage, "--invalidation-mode", "unchecked-hash", folder])


# ---------- רכיבי התוכנה ----------
def copy_app(stage: Path) -> None:
    app = stage / "app"
    for name in APP_FILES:
        shutil.copy2(REPO / name, app / name) if (REPO / name).exists() else say(f"אזהרה: {name} לא נמצא")
    for folder in APP_DIRS:
        shutil.copytree(REPO / folder, app / folder, ignore=shutil.ignore_patterns("__pycache__", "*.md"))


def copy_voice(stage: Path, source: Path) -> None:
    if (source / "Voice Library" / "TIGER_DS_v106").is_dir():
        source = source / "Voice Library" / "TIGER_DS_v106"
    target = stage / "app" / VOICE_REL
    count = 0
    for pattern in VOICE_KEEP:
        matches = sorted(source.glob(pattern))
        if not matches:
            raise SystemExit(f"בבנק הקול חסר: {pattern}")
        for path in matches:
            destination = target / path.relative_to(source)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, destination)
            count += 1
    say(f"בנק הקול: {count} קבצים")


def copy_sf2(stage: Path, sf2: Path, license_file: Path) -> None:
    models = stage / "app" / "models"
    models.mkdir(parents=True, exist_ok=True)
    shutil.copy2(sf2, models / sf2.name)
    shutil.copy2(license_file, models / license_file.name)


def ffmpeg_license_note(version: str) -> str:
    return (
        "FFmpeg\n======\n\n"
        f"Version: FFmpeg {version}, essentials build from gyan.dev (https://www.gyan.dev/ffmpeg/builds/).\n"
        "Files: ffmpeg.exe and ffprobe.exe, used for MP3 export, karaoke video and decoding audio files.\n\n"
        "This build is configured with --enable-gpl --enable-version3 and is therefore licensed under the\n"
        "GNU General Public License version 3 (see GPL-3.0.txt in this folder). It is run only as a separate\n"
        "program (command line); this application does not link to it.\n\n"
        f"Source code of this FFmpeg version: https://ffmpeg.org/releases/ffmpeg-{version}.tar.xz\n"
        "Project home: https://ffmpeg.org/   Build configuration: run  ffmpeg -version\n"
        "Sources of the libraries bundled in the build (x264, x265, libvpx, lame, ...): see\n"
        "https://www.gyan.dev/ffmpeg/builds/ and https://ffmpeg.org/download.html\n"
    )


def copy_ffmpeg(stage: Path, ffmpeg_dir: Path, downloads: Path) -> str:
    target = stage / "ffmpeg"
    target.mkdir(parents=True, exist_ok=True)
    for name in ("ffmpeg.exe", "ffprobe.exe"):
        shutil.copy2(ffmpeg_dir / name, target / name)
    text = subprocess.run([str(ffmpeg_dir / "ffmpeg.exe"), "-version"], capture_output=True, text=True).stdout
    version = re.search(r"ffmpeg version (\d+(?:\.\d+)+)", text).group(1)
    licenses = stage / "licenses"
    licenses.mkdir(parents=True, exist_ok=True)
    shutil.copy2(download(GPL_URL, downloads / "gpl" / "gpl-3.0.txt"), licenses / "GPL-3.0.txt")
    (licenses / "FFMPEG.txt").write_text(ffmpeg_license_note(version), encoding="utf-8")
    shutil.copy2(licenses / "FFMPEG.txt", target / "README-FFMPEG-LICENSE.txt")
    shutil.copy2(licenses / "GPL-3.0.txt", target / "LICENSE-GPL-3.0.txt")
    return version


# ---------- רישיונות ----------
def python_package_notices(site: Path) -> str:
    lines = []
    for dist in sorted(metadata.distributions(path=[str(site)]), key=lambda d: d.metadata["Name"].lower()):
        meta = dist.metadata
        name = (meta.get("License-Expression") or "").strip()
        if not name:
            classifiers = [c.split("::")[-1].strip() for c in meta.get_all("Classifier") or [] if c.startswith("License ::")]
            name = ", ".join(classifiers)
        if not name:
            name = ((meta.get("License") or "").strip().splitlines() or ["see the package folder"])[0][:80]
        lines.append(f"  {meta['Name']} {dist.version} - {name}")
    return "\n".join(lines)


def write_licenses(stage: Path, voice_src: Path, sf2_license: Path, ffmpeg_version: str) -> None:
    licenses = stage / "licenses"
    licenses.mkdir(parents=True, exist_ok=True)
    if (voice_src / "Voice Library" / "TIGER_DS_v106").is_dir():
        voice_src = voice_src / "Voice Library" / "TIGER_DS_v106"
    tiger = (voice_src / "extra" / "LICENSE.md").read_text(encoding="utf-8").strip()
    credit = (voice_src / "credit.txt").read_text(encoding="utf-8").strip()
    shutil.copy2(voice_src / "extra" / "LICENSE.md", licenses / "TIGER-VOICE-LICENSE.md")
    shutil.copy2(voice_src / "credit.txt", licenses / "TIGER-credit.txt")
    shutil.copy2(sf2_license, licenses / "GeneralUser-GS-LICENSE.txt")
    shutil.copy2(stage / "python" / "LICENSE.txt", licenses / "PYTHON-LICENSE.txt")

    packages = python_package_notices(stage / "python" / "Lib" / "site-packages")
    third_party = (
        f"Python {PY_VERSION} (https://www.python.org/) - Python Software Foundation License (PYTHON-LICENSE.txt).\n\n"
        "GeneralUser GS SoundFont (S. Christian Collins) - free to use, see licenses\\GeneralUser-GS-LICENSE.txt.\n\n"
        f"FFmpeg {ffmpeg_version} (essentials build by gyan.dev) - GNU GPL v3, a separate program. "
        "Source: https://ffmpeg.org/releases/ffmpeg-" + ffmpeg_version + ".tar.xz . See licenses\\FFMPEG.txt and licenses\\GPL-3.0.txt.\n\n"
        "Microsoft Visual C++ runtime DLLs (msvcp140, vcruntime140 and others) - redistributable files of Microsoft, "
        "shipped next to python.exe.\n\n"
        "TIGER voice bank credits:\n" + credit + "\n\n"
        "Python libraries installed from PyPI (the license files of each one are inside its dist-info folder "
        "under python\\Lib\\site-packages):\n" + packages + "\n\n"
        "sf2utils is licensed under GPLv3 or later; its source is at https://gitlab.com/zeograd/sf2utils .\n"
        "Online service: Dicta Nakdan (https://dicta.org.il/) is used over the Internet for vocalization of Hebrew text."
    )
    (licenses / "THIRD-PARTY-NOTICES.txt").write_text(third_party, encoding="utf-8")

    template = (PACKAGING / "license_he.txt").read_text(encoding="utf-8")
    full = template.replace("@@TIGER_LICENSE@@", tiger).replace("@@THIRD_PARTY@@", third_party)
    (stage / "license.rtf").write_bytes(to_rtf(full).encode("ascii"))


def rtf_escape(text: str) -> str:
    out = []
    for ch in text:
        code = ord(ch)
        if ch in "\\{}":
            out.append("\\" + ch)
        elif code < 128:
            out.append(ch)
        else:
            out.append(f"\\u{code if code < 32768 else code - 65536}?")
    return "".join(out)


def to_rtf(text: str) -> str:
    """טקסט עם כותרות '## ' ורשימות '* ' ל-RTF: פסקאות עברית מימין לשמאל, אנגלית משמאל לימין."""
    hebrew = re.compile("[\u0590-\u05ff]")
    body = []
    in_english = False
    for raw in text.splitlines():
        line = raw.rstrip()
        if line.startswith("@@") or not line.strip():
            body.append("\\pard\\par")
            continue
        heading = line.startswith("## ")
        if heading:
            line = line[3:]
            in_english = False
        if line.startswith("* "):
            line = "\u2022 " + line[2:]
        if raw.startswith("## הנוסח המקורי") or raw.startswith("## רכיבי צד שלישי"):
            in_english = True
        rtl = bool(hebrew.search(line)) or (heading and not in_english)
        if not hebrew.search(line):
            rtl = False
        font = "\\b\\fs28 " if heading else ""
        end = "\\b0\\fs20" if heading else ""
        direction = "\\rtlpar\\qr" if rtl else "\\ltrpar\\ql"
        body.append(f"\\pard{direction}\\sa80 {font}{rtf_escape(line)}{end}\\par")
    header = "{\\rtf1\\ansi\\ansicpg1255\\deff0\\uc1{\\fonttbl{\\f0\\fnil\\fcharset177 Segoe UI;}}\\fs20 "
    return header + "\r\n".join(body) + "}"


# ---------- הרכבה ----------
def verify_no_machine_paths(stage: Path, forbidden: list[str]) -> list[str]:
    """מחפש בקבצי הטקסט, ה-pyc וה-dist-info מחרוזות שמזהות את מכונת הבנייה או משתמש."""
    needles = [f.lower().encode() for f in forbidden if f]
    needles += [f.lower().encode("utf-16-le") for f in forbidden if f]
    hits = []
    for path in stage.rglob("*"):
        if not path.is_file() or path.suffix.lower() in (".onnx", ".sf2", ".exe", ".dll", ".pyd", ".emb", ".npy"):
            continue
        if path.stat().st_size > 30 * 1024 * 1024:
            continue
        data = path.read_bytes().lower()
        if any(n in data for n in needles):
            hits.append(str(path.relative_to(stage)))
    return hits


def main() -> None:
    env = os.environ.get
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--build-dir", default=env("SHIRA_BUILD_DIR"))
    parser.add_argument("--voice-src", default=env("SHIRA_VOICE_SRC"), help="תיקיית TIGER_DS_v106 (או ה-PACK שמכילה אותה)")
    parser.add_argument("--sf2", default=env("SHIRA_SF2"))
    parser.add_argument("--sf2-license", default=env("SHIRA_SF2_LICENSE"))
    parser.add_argument("--ffmpeg-dir", default=env("SHIRA_FFMPEG_DIR"), help="תיקייה עם ffmpeg.exe ו-ffprobe.exe")
    parser.add_argument("--iscc", default=env("SHIRA_ISCC") or r"C:\Program Files (x86)\Inno Setup 6\ISCC.exe")
    parser.add_argument("--vc-dir", default=env("SHIRA_VC_DIR") or str(Path(env("SystemRoot", r"C:\Windows")) / "System32"),
                        help="מקור ספריות ה-VC++ (ברירת מחדל System32)")
    parser.add_argument("--version", default=env("SHIRA_VERSION") or "1.0.0")
    parser.add_argument("--keep-staging", action="store_true", help="לא למחוק ולבנות מחדש את staging אם קיים")
    parser.add_argument("--skip-iscc", action="store_true")
    args = parser.parse_args()
    for key in ("build_dir", "voice_src", "sf2", "sf2_license", "ffmpeg_dir"):
        if not getattr(args, key):
            parser.error(f"חסר --{key.replace('_', '-')}")

    build = Path(args.build_dir).resolve()
    if build == REPO or REPO in build.parents:
        parser.error("תיקיית הבנייה חייבת להיות מחוץ למאגר: היא מכילה את קבצי בנק הקול")
    downloads, stage, output = build / "downloads", build / "staging", build / "output"
    if not args.keep_staging:
        remove_tree(stage)
    for folder in (downloads, stage, output):
        folder.mkdir(parents=True, exist_ok=True)
    if not (stage / "python").exists():
        build_python(stage, downloads, Path(args.vc_dir))
    (stage / "app").mkdir(exist_ok=True)
    copy_app(stage)
    copy_voice(stage, Path(args.voice_src))
    copy_sf2(stage, Path(args.sf2), Path(args.sf2_license))
    ffmpeg_version = copy_ffmpeg(stage, Path(args.ffmpeg_dir), downloads)
    write_licenses(stage, Path(args.voice_src), Path(args.sf2_license), ffmpeg_version)
    compile_python(stage)
    missing = audit_dependencies(stage)
    say("תלויות DLL חסרות: " + (", ".join(missing) if missing else "אין"))
    forbidden = [Path.home().name, str(Path.home()), str(build), build.as_posix(), str(REPO), REPO.as_posix(), REPO.parent.name]
    leaks = verify_no_machine_paths(stage, forbidden)
    say("קבצים עם נתיבי מכונה: " + (", ".join(leaks[:20]) if leaks else "אין"))
    if leaks or missing:
        raise SystemExit("הבנייה נעצרה: ראו למעלה")

    if args.skip_iscc:
        return
    run([args.iscc, f"/DAppVersion={args.version}", f"/DStage={stage}", f"/DOutDir={output}", PACKAGING / "installer.iss"])
    setup = output / f"ShiraStudio-Setup-{args.version}.exe"
    say(f"{setup}  {setup.stat().st_size / 1e6:.1f} MB  sha256={sha256(setup)}")


if __name__ == "__main__":
    main()
