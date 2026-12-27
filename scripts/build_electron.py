"""Build the pinned Electron app plus a replaceable, frozen Python helper."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from yingxu.version import VERSION
from scripts.release_payload import digest, hash_bundle, python_sources, release_documents, stage_frontend, version_resource
from scripts.setup_electron import ELECTRON_SHA256, VERSION as ELECTRON_VERSION

# Keep Chromium UI languages used by the application, including OS fallbacks.
RUNTIME_LOCALES = {'en-US.pak', 'en-GB.pak', 'zh-CN.pak', 'zh-TW.pak'}
BUILD = ROOT/'work/build/electron'
DIST = ROOT/'outputs/releases'/VERSION
BUNDLE = DIST/'YingXu'
INPUTS = BUILD/'release-inputs.json'
DESKTOP_FILES = ('desktop/electron/main.cjs', 'desktop/electron/preload.cjs', 'desktop/electron/package.json',
                 'desktop/electron/online.cjs', 'desktop/electron/online-preload.cjs', 'desktop/electron/transfer-center.cjs',
                 'desktop/electron/folder-selection.cjs', 'desktop/electron/bt-tuning.cjs', 'desktop/electron/subtitle-flow.cjs', 'desktop/electron/subtitle-limits.cjs',
                 'desktop/electron/software-updates.cjs', 'desktop/electron/update-handoff.cjs',
                 'scripts/desktop_backend_entry.py', 'scripts/build_electron.py', 'scripts/build_utils.py', 'scripts/release_payload.py', 'run_electron.py')
DESKTOP_FILES += ('scripts/build_sync_runtime.py','scripts/sync_worker_entry.py','requirements-sync.txt','scripts/hooks/hook-webrtcvad.py')


def source_hashes():
    result = python_sources()
    result['scripts/desktop_backend_entry.py'] = digest(ROOT/'scripts/desktop_backend_entry.py')
    return result


def validate_bundle(assets):
    internal = BUNDLE/'python/_internal'
    required = ['YingXu.exe', 'LICENSE', 'LICENSES.chromium.html', 'resources/app/main.cjs',
                'resources/app/preload.cjs', 'resources/app/package.json', 'resources/app/online.cjs',
                'resources/app/online-preload.cjs', 'resources/app/transfer-center.cjs', 'resources/app/folder-selection.cjs', 'resources/app/bt-tuning.cjs', 'resources/app/subtitle-flow.cjs', 'resources/app/subtitle-limits.cjs',
                'resources/app/software-updates.cjs', 'resources/app/update-handoff.cjs', 'python/YingXuBackend.exe',
                'python/_internal/pymediainfo/MediaInfo.dll', 'python/_internal/pymediainfo/License.html']
    for name in required:
        if not (BUNDLE/name).is_file():raise RuntimeError('Missing release resource: '+name)
    if {p.name for p in (BUNDLE/'locales').glob('*.pak')} != RUNTIME_LOCALES:
        raise RuntimeError('Unexpected Chromium languages')
    actual = {p.relative_to(internal/'frontend').as_posix(): digest(p)
              for p in (internal/'frontend').rglob('*') if p.is_file()}
    if actual != {key.lstrip('/'): value for key, value in assets.items()}:
        raise RuntimeError('Frontend payload differs from the reviewed allowlist')
    forbidden = [p for p in BUNDLE.rglob('*') if any(
        part.lower().startswith(('pyside', 'pyqt', 'shiboken', 'qt6', 'qtwebengine')) for part in p.parts)]
    if forbidden:
        raise RuntimeError('Qt must not be distributed: '+str(forbidden[:5]))
    if any(BUNDLE.rglob('*.dist-info/direct_url.json')):
        raise RuntimeError('Local pip installation metadata must not be distributed')
    origin = json.loads((ROOT/'licenses/MediaInfo-ORIGIN.json').read_text(encoding='utf8'))
    if digest(internal/'pymediainfo/MediaInfo.dll') != origin['dllSha256']:
        raise RuntimeError('MediaInfo binary differs from the reviewed wheel')
    inputs = json.loads(INPUTS.read_text(encoding='utf8'))
    if inputs.get('optionalSync'):
        manifest=json.loads((BUNDLE/'SYNC_RUNTIME.json').read_text(encoding='utf8'))
        if digest(BUNDLE/'python/YingXuSync.exe')!=manifest['workerSha256'] or manifest['ffmpegRedistributed']:
            raise RuntimeError('Optional worker payload mismatch')
    if inputs['desktopSources'] != {name: digest(ROOT/name) for name in DESKTOP_FILES}:
        raise RuntimeError('Desktop sources changed since compilation; rebuild')
    for name in ('main.cjs', 'preload.cjs', 'package.json', 'online.cjs', 'online-preload.cjs', 'transfer-center.cjs', 'folder-selection.cjs', 'bt-tuning.cjs', 'subtitle-flow.cjs', 'subtitle-limits.cjs', 'software-updates.cjs', 'update-handoff.cjs'):
        if digest(BUNDLE/'resources/app'/name) != inputs['desktopSources']['desktop/electron/'+name]:
            raise RuntimeError('Packaged desktop source changed: '+name)


def customize_executable(executable, resource):
    # Editing resources invalidates upstream signing. Remove its certificate table,
    # and document that this application is unsigned, instead of implying a valid signature.
    import pefile
    from PyInstaller import config
    from PyInstaller.utils.win32.icon import CopyIcons
    from PyInstaller.utils.win32.versioninfo import load_version_info_from_text_file, write_version_info_to_executable
    pe = pefile.PE(str(executable), fast_load=True)
    entry = pe.OPTIONAL_HEADER.DATA_DIRECTORY[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_SECURITY']]
    offset, size = entry.VirtualAddress, entry.Size
    entry.VirtualAddress = entry.Size = 0
    data = pe.write();pe.close()
    if offset and offset + size == len(data):data = data[:offset]
    executable.write_bytes(data)
    config.CONF.setdefault('workpath', str(BUILD))
    CopyIcons(str(executable), [str(ROOT/'assets/subtitle_organizer.ico')])
    write_version_info_to_executable(str(executable), load_version_info_from_text_file(str(resource)))


def finalize(assets, archive):
    validate_bundle(assets)
    # The official Electron notice belongs to Electron; the application LICENSE
    # belongs to the original code. Keep both byte-identical in distinct locations.
    electron_license = BUNDLE/'LICENSE'
    if electron_license.read_bytes() != (ROOT/'LICENSE').read_bytes():
        target = BUNDLE/'licenses/electron-LICENSE.txt';target.parent.mkdir(exist_ok=True)
        shutil.copy2(electron_license, target)
    release_documents(BUNDLE, assets, inputs_path=INPUTS, source_hashes=source_hashes(),
                      internal=BUNDLE/'python/_internal', docs=('STAGE20A_ELECTRON.md', 'STAGE20B_ELECTRON.md', 'STAGE20C_RELEASE.md'))
    # Required full Chromium attribution comes directly from the official runtime ZIP.
    if not (BUNDLE/'LICENSES.chromium.html').stat().st_size > 100000:
        raise RuntimeError('Missing complete Electron Chromium notices')
    manifest = json.loads((BUNDLE/'BUILD_MANIFEST.json').read_text(encoding='utf8'))
    manifest.update({'entry': 'YingXu.exe', 'helper': 'python/YingXuBackend.exe',
                     'profile': '%LOCALAPPDATA%/YingXu/SubtitlePreview-rc5', 'electron': ELECTRON_VERSION,
                     'runtimeLocales':sorted(RUNTIME_LOCALES),
                     'electronArchiveSha256': ELECTRON_SHA256, 'unsigned': True,
                     'onlineContainer': 'Isolated Electron WebContentsView; no local preload or business authority'})
    if (BUNDLE/'SYNC_RUNTIME.json').is_file():manifest['optionalSyncRuntime']=json.loads((BUNDLE/'SYNC_RUNTIME.json').read_text(encoding='utf8'))
    (BUNDLE/'BUILD_MANIFEST.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
    hash_bundle(BUNDLE)
    if archive:
        package = Path(shutil.make_archive(str(DIST/f'YingXu-{VERSION}-windows-x64'), 'zip', DIST, 'YingXu'))
        package.with_suffix('.zip.sha256').write_text(f'{digest(package)}  {package.name}\n', encoding='utf8')
        print(f'Archive ready: {package.name}, {package.stat().st_size:,} bytes', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', action='store_true')
    parser.add_argument('--finalize-existing', action='store_true')
    parser.add_argument('--rebuild', action='store_true', help='Replace only this version generated candidate')
    parser.add_argument('--with-sync',action='store_true',help='Include the reviewed private reference/audio worker, excluding FFmpeg')
    args = parser.parse_args()
    BUILD.mkdir(parents=True, exist_ok=True)
    if not BUNDLE.resolve().is_relative_to((ROOT/'outputs/releases').resolve()):
        raise RuntimeError('Release destination escapes workspace')
    staging = BUILD/'payload'
    if staging.exists():
        if not staging.resolve().is_relative_to(BUILD.resolve()):raise RuntimeError('Unsafe staging path')
        shutil.rmtree(staging)
    assets = stage_frontend(staging/'frontend', include_native=False, extra=('/js/hdr-layer.js',))
    if args.finalize_existing:
        finalize(assets, args.zip);return
    if BUNDLE.exists():
        if not args.rebuild:raise RuntimeError('Candidate exists; use --finalize-existing or --rebuild')
        print(f'Replacing generated candidate only: {BUNDLE.resolve()}', flush=True);shutil.rmtree(BUNDLE)
    DIST.mkdir(parents=True, exist_ok=True)
    archive = ROOT/'work/tools'/f'electron-v{ELECTRON_VERSION}-win32-x64.zip'
    if digest(archive) != ELECTRON_SHA256:raise RuntimeError('Official Electron ZIP checksum mismatch')
    with zipfile.ZipFile(archive) as source:
        for member in source.infolist():
            if not (BUNDLE/member.filename).resolve().is_relative_to(BUNDLE.resolve()):raise RuntimeError('Unsafe runtime archive path')
            if member.filename.startswith('locales/') and Path(member.filename).name not in RUNTIME_LOCALES:
                continue
            if member.filename != 'resources/default_app.asar':source.extract(member, BUNDLE)
    (BUNDLE/'electron.exe').rename(BUNDLE/'YingXu.exe')
    app = BUNDLE/'resources/app';app.mkdir(parents=True)
    for name in ('main.cjs', 'preload.cjs', 'package.json', 'online.cjs', 'online-preload.cjs', 'transfer-center.cjs', 'folder-selection.cjs', 'bt-tuning.cjs', 'subtitle-flow.cjs', 'subtitle-limits.cjs', 'software-updates.cjs', 'update-handoff.cjs'):shutil.copy2(ROOT/'desktop/electron'/name, app/name)
    engine=ROOT/'work/tools/pan-engine.exe'
    if engine.is_file():
        (BUNDLE/'tools').mkdir(exist_ok=True)
        shutil.copy2(engine,BUNDLE/'tools'/engine.name)
    inputs = {'host': 'electron', 'gitBase': subprocess.check_output(['git','rev-parse','HEAD'], cwd=ROOT, text=True).strip(),
              'uncommittedSourcesAtBuild': bool(subprocess.check_output(['git','status','--porcelain'], cwd=ROOT, text=True).strip()),
              'frontend': assets, 'pythonSources': source_hashes(),
              'desktopSources': {name:digest(ROOT/name) for name in DESKTOP_FILES}, 'qml': {},'optionalSync':args.with_sync}
    INPUTS.write_text(json.dumps(inputs, indent=2)+'\n', encoding='utf8')
    version = staging/'windows-version.txt';version_resource(version)
    customize_executable(BUNDLE/'YingXu.exe', version)
    command = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--windowed', '--noupx',
               '--name', 'YingXuBackend', '--icon', str(ROOT/'assets/subtitle_organizer.ico'), '--version-file', str(version),
               '--paths', str(ROOT), '--distpath', str(BUILD/'python-dist'), '--workpath', str(BUILD/'python-build'),
               '--specpath', str(BUILD), '--additional-hooks-dir', str(ROOT/'scripts/hooks'),
               '--add-data', f'{staging/"frontend"};frontend',
               '--add-data', f'{ROOT/"assets/subtitle_organizer.ico"};.']
    for module in ('PySide6', 'shiboken6', 'PyQt5', 'PyQt6', 'tkinter', 'yingxu.web_ui', 'yingxu.desktop_host'):
        command += ['--exclude-module', module]
    command.append(str(ROOT/'scripts/desktop_backend_entry.py'))
    environment = os.environ.copy();system = Path(environment.get('SystemRoot', 'C:/Windows'))
    environment['PATH'] = os.pathsep.join(map(str, (Path(sys.executable).parent, system/'System32', system)))
    for name in ('PYTHONPATH', 'PYTHONHOME', 'QT_PLUGIN_PATH', 'QML2_IMPORT_PATH', 'QML_IMPORT_PATH'):environment.pop(name, None)
    print('Compiling private Python helper; log: work/build/electron/pyinstaller.log', flush=True)
    with (BUILD/'pyinstaller.log').open('wb') as log:subprocess.run(command, cwd=ROOT, env=environment, stdout=log, stderr=subprocess.STDOUT, check=True)
    shutil.copytree(BUILD/'python-dist/YingXuBackend', BUNDLE/'python')
    if args.with_sync:
        python=ROOT/'.venv-sync/Scripts/python.exe'
        if not python.is_file():raise RuntimeError('Optional reviewed worker build environment missing')
        print('Compiling isolated optional worker; log: work/build/electron/sync-build.log',flush=True)
        with (BUILD/'sync-build.log').open('wb') as log:subprocess.run([str(python),str(ROOT/'scripts/build_sync_runtime.py'),str(BUNDLE),str(version)],cwd=ROOT,stdout=log,stderr=subprocess.STDOUT,check=True)
    finalize(assets, args.zip)
    print(f'Portable app ready: {BUNDLE/"YingXu.exe"}', flush=True)


if __name__ == '__main__':main()
