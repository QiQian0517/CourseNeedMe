"""Package the Windows folder separately from NSIS, without touching the installer payload."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

version = json.loads(Path("package.json").read_text(encoding="utf8"))["version"]
root = Path("release/win-unpacked")
for item in ["CourseNeedMe.exe", "resources/app.asar", "resources/decoder/ffmpeg.exe"]:
    if not (root / item).stat().st_size:
        raise RuntimeError(item)
with ZipFile(f"release/CourseNeedMe-{version}-win-x64.zip", "w", ZIP_DEFLATED, compresslevel=5) as archive:
    for path in root.rglob("*"):
        if path.is_file():
            archive.write(path, "CourseNeedMe/" + path.relative_to(root).as_posix())
    archive.writestr("CourseNeedMe/resources/portable.flag", "CourseNeedMe ZIP\n")
