"""Build the standalone plugin from an existing PyCharm 252 installation. No downloads."""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ARCHIVE = "kairos-call-evidence"
PLUGIN_ID = "io.kairos.callEvidence"


def product(ide):
    info = json.loads((ide / "product-info.json").read_bytes())
    if info["productCode"] != "PY" or not info["buildNumber"].startswith("252."):
        raise ValueError("Use an installed PyCharm build 252 with its own JDK")
    return info


def java(ide, name):
    target = ide / "jbr" / "bin" / (name + (".exe" if os.name == "nt" else ""))
    if not target.is_file():
        raise FileNotFoundError("Missing JBR program " + name)
    return target


def isolated_env(profile):
    # Avoid developer machine options, Java agents, secrets, and user preferences.
    keep = {"SYSTEMROOT","WINDIR","PATH","PATHEXT","PROGRAMFILES","PROGRAMFILES(X86)",
            "PROGRAMDATA","COMSPEC","SYSTEMDRIVE","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE"}
    env = {k:v for k,v in os.environ.items() if k.upper() in keep}
    for key, part in (("USERPROFILE", "home"), ("HOME", "home"), ("APPDATA", "app"),
                      ("LOCALAPPDATA","local"), ("TEMP","temp"), ("TMP","temp"), ("TMPDIR","temp")):
        folder = profile / part
        folder.mkdir(exist_ok=True)
        env[key] = str(folder)
    return env


def compile_java(ide, sources, output, profile, libraries):
    cmd = [java(ide,"javac"), "-encoding","UTF-8","--release","21","-proc:none",
           "-classpath",os.pathsep.join(str(entry) for entry in libraries),"-d",output,
           *sorted(sources.rglob("*.java"))]
    subprocess.run(cmd, check=True, cwd=profile, env=isolated_env(profile), timeout=90,
                   creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))


def put(archive, path, data):
    entry = zipfile.ZipInfo(path,(1980,1,1,0,0,0))
    entry.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(entry,data)


def build(ide, target):
    product(ide)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent,prefix="compile-") as temp:
        profile = Path(temp)
        classes = profile / "classes"
        compile_java(ide, HERE/"src", classes,profile,[ide/"lib"/"*"])
        jar = io.BytesIO()
        with zipfile.ZipFile(jar,"w") as out:
            put(out,"META-INF/plugin.xml",(HERE/"resources/META-INF/plugin.xml").read_bytes())
            for path in sorted(classes.rglob("*.class")):
                put(out,path.relative_to(classes).as_posix(),path.read_bytes())
        bundle = io.BytesIO()
        with zipfile.ZipFile(bundle,"w") as out:
            put(out, ARCHIVE+"/lib/"+ARCHIVE+".jar", jar.getvalue())
        result = bundle.getvalue()
        with target.open("xb") as stream:
            stream.write(result)
    return hashlib.sha256(result).hexdigest()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--ide",type=Path,required=True)
    parser.add_argument("--out",type=Path,required=True)
    args = parser.parse_args()
    print("plugin SHA-256",build(args.ide.resolve(),args.out.resolve()))
