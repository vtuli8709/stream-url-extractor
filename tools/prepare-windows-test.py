from pathlib import Path
import zipfile
root=Path(__file__).resolve().parents[1]
for kind,folder in [('chrome','fresh-extension'),('windows-helper','helper-integration')]:
    target=root/'work'/folder
    target.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(root/'dist'/f'stream-url-extractor-1.3.1-{kind}.zip') as archive:
        archive.extractall(target)
(root/'artifacts').mkdir(exist_ok=True)
print('Extracted the published release archives without changing package contents.')
