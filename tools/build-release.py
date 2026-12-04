"""Build allowlisted release archives; never archive the working directory wholesale."""
from pathlib import Path
import argparse,zipfile,json,hashlib,shutil
root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser();parser.add_argument('--output',required=True);args=parser.parse_args()
out=Path(args.output).resolve();out.mkdir(parents=True,exist_ok=True)
version=json.loads((root/'manifest.json').read_bytes())['version']
extension=['manifest.json','background.js','content.js','popup.html','popup.js','popup.css','options.html','options.js','options.css','LICENSE','TERMS.md','PRIVACY.md']+[f'icons/icon{n}.png' for n in (16,32,48,128)]
helper=['native-host/host.js','native-host/vlc-path.js','tools/stream-proxy.js','setup-native-host.ps1','uninstall-native-host.ps1','README.md','PRIVACY.md','TERMS.md','LICENSE']
source=sorted(set(extension+helper+['.gitignore','tools/build-release.py']+[p.relative_to(root).as_posix() for p in (root/'tests').glob('*.cjs')]+[p.relative_to(root).as_posix() for p in (root/'release').glob('*') if p.is_file()]))
def build(kind,files):
    target=out/f'stream-url-extractor-{version}-{kind}.zip'
    with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED) as archive:
        for name in files:archive.write(root/name,name)
        if kind=='chrome':archive.write(root/'release/privacy.html','privacy.html')
    with zipfile.ZipFile(target) as archive:
        names=archive.namelist()
        assert not any(n.endswith(('state.json','config.json','host-manifest.json','host.cmd')) for n in names)
        if kind=='chrome':
            manifest=json.loads(archive.read('manifest.json'))
            for name in [manifest['background']['service_worker'],manifest['action']['default_popup'],manifest['options_page'],*manifest['icons'].values()]:assert name in names,name
    return {'file':target.name,'sha256':hashlib.sha256(target.read_bytes()).hexdigest(),'files':names}
results=[build('chrome',extension),build('windows-helper',helper),build('source',source)]
(out/'package-manifest.json').write_text(json.dumps(results,indent=2)+'\n')
for name in ['privacy.html','store-listing.txt','github-publishing.txt','release-report.txt']:
    if (root/'release'/name).exists():shutil.copy2(root/'release'/name,out/name)
print('Built and verified '+', '.join(item['file'] for item in results))
