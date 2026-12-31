"""Pack a self-contained local VSIX using only the reviewed build outputs."""
import argparse, json, zipfile, hashlib, re
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]

def stage_files():
    out={k:(HERE/k).read_bytes() for k in ['package.json','extension.cjs','transport.cjs','assistant.cjs','workflow.cjs','guarded.cjs','registration.cjs','selection.py','README.md']}
    out.update({'LICENSE':(ROOT/'LICENSE').read_bytes(),'runtime/package.json':b'{"private":true,"type":"module"}\n',
                'runtime/host-assets/inspect_call.py':(ROOT/'host-assets/inspect_call.py').read_bytes()})
    dist=(ROOT/'dist').resolve()
    pending=[dist/'host/bin.js']
    while pending:
        entry=pending.pop().resolve(strict=True)
        if not entry.is_relative_to(dist) or entry.suffix!='.js': raise ValueError('invalid build input')
        member='runtime/dist/'+entry.relative_to(dist).as_posix()
        if member in out: continue
        out[member]=entry.read_bytes()
        for dep in re.findall(r"""(?m)^(?:import|export)\s+(?:[^;\n]+?\s+from\s+)?['"]([^'"]+)['"]""",out[member].decode()):
            if dep.startswith('node:'): continue
            if not dep.startswith('.'): raise ValueError('unexpected external runtime dependency')
            pending.append(entry.parent/dep)
    return out

def package(files,path):
    meta=json.loads(files['package.json'])
    content_types={'json':'application/json','js':'application/javascript','cjs':'application/javascript',
                   'py':'text/x-python','md':'text/markdown','vsixmanifest':'text/xml'}
    defaults=''.join(f'<Default Extension="{k}" ContentType="{v}"/>' for k,v in content_types.items())
    types=f"""<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">{defaults}<Override PartName="/extension/LICENSE" ContentType="text/plain"/></Types>"""
    manifest=f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{meta['name']}" Version="{meta['version']}" Publisher="{meta['publisher']}" />
    <DisplayName>{escape(meta['displayName'])}</DisplayName>
    <Description xml:space="preserve">{escape(meta['description'])}</Description>
    <Tags>python,local,memory</Tags>
    <Categories>{','.join(meta['categories'])}</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{meta['engines']['vscode']}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
      <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/>
    </Properties>
    <License>extension/LICENSE</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE" Addressable="true"/>
  </Assets>
</PackageManifest>"""
    ET.fromstring(manifest)
    ET.fromstring(types)
    entries={'extension.vsixmanifest':manifest.encode(),'[Content_Types].xml':types.encode()}
    entries.update({'extension/'+k:v for k,v in files.items()})
    with zipfile.ZipFile(path,'x') as archive:
        for name,content in sorted(entries.items()):
            member=zipfile.ZipInfo(name,(2026,1,1,0,0,0))
            member.compress_type=zipfile.ZIP_DEFLATED
            member.external_attr=0o100644<<16
            archive.writestr(member,content)
    with zipfile.ZipFile(path) as archive:
        assert len(archive.namelist())==len(entries) and all(archive.read(k)==v for k,v in entries.items())
    return hashlib.sha256(path.read_bytes()).hexdigest()

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--out',type=Path,required=True,help='A new output directory')
    args=p.parse_args()
    files=stage_files()
    args.out.mkdir(parents=True)
    package_path=args.out/'kairos-call-memory.vsix'
    for name,content in files.items():
        file=args.out/'extension'/name
        file.parent.mkdir(exist_ok=True,parents=True)
        file.write_bytes(content)
    print('VSIX',package(files,package_path),len(files),'payload files')
