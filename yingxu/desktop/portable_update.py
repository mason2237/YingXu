"""Validate a portable release in a fresh sibling, then swap only on consent.

The worker runs outside both program directories. Never unpack over the live
program, follow a link, merge a folder or terminate another process.
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import zipfile
from uuid import uuid4

from ..version import VERSION

MAX_FILES = 7000
MAX_EXPANDED = 1536 * 1024 * 1024
MAX_ZIP = 1024 * 1024 * 1024
CHECKSUMS = 'SHA256SUMS.txt'
MANIFEST = 'BUILD_MANIFEST.json'
PACKAGE = 'resources/app/package.json'
REQUIRED = {CHECKSUMS, MANIFEST, PACKAGE, 'resources/app/main.cjs', 'YingXu.exe',
            'python/YingXuBackend.exe', 'python/_internal/frontend/workspace.html'}
HEX = re.compile(r'[0-9a-f]{64}')
VERSION_PATTERN = re.compile(r'(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}')
RESERVED = re.compile(r'^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.|$)', re.I)


class UpdateError(Exception):
    pass


def require(value, code='integrity'):
    if not value:
        raise UpdateError(code)


def version_tuple(value):
    require(isinstance(value, str) and VERSION_PATTERN.fullmatch(value))
    return tuple(map(int, value.split('.')))


def checked_parts(name):
    require(isinstance(name, str) and len(name) <= 512 and not re.search(r'[<>:"\\|?*\x00-\x1f]', name))
    parts = name.split('/')
    for part in parts:
        require(part and len(part) <= 180 and not part.endswith((' ', '.')) and not RESERVED.match(part))
    return parts


def regular(path, directory=False):
    attrs = path.lstat()
    require(not getattr(attrs, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)
    require(stat.S_ISDIR(attrs.st_mode) if directory else stat.S_ISREG(attrs.st_mode))
    return attrs


def digest(file):
    with file.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def read_json(file):
    require(regular(file).st_size <= 4 * 1024 * 1024)
    result = json.loads(file.read_text(encoding='utf-8-sig'))
    require(type(result) is dict)
    return result


def inventory(folder):
    regular(folder, True)
    files, folders = set(), set()

    def failed(error):
        raise error

    for directory, children, names in os.walk(folder, onerror=failed):
        base = Path(directory)
        for name in children:
            child = base / name
            regular(child, True)
            folders.add(child.relative_to(folder).as_posix())
        for name in names:
            file = base / name
            regular(file)
            files.add(file.relative_to(folder).as_posix())
        require(len(files) + len(folders) <= MAX_FILES * 2, 'mixed')
    return files, folders


def verify_bundle(folder, target, *, current=False):
    """All files and directories must belong to the recorded program.

    A mixed portable folder (for example, user media kept next to the EXE)
    must use manual installation. Such folders are never moved.
    """
    files, folders = inventory(folder)
    require(REQUIRED <= files)
    info = read_json(folder / MANIFEST)
    package = read_json(folder / PACKAGE)
    require(info.get('version') == target == package.get('version'))
    require(package.get('name') == 'yingxu' and package.get('main') == 'main.cjs')
    require(info.get('entry') == 'YingXu.exe' and info.get('host') == 'electron'
            and info.get('helper') == 'python/YingXuBackend.exe')
    checks = folder / CHECKSUMS
    require(regular(checks).st_size < 4 * 1024 * 1024)
    known, parents = {}, set()
    for line in checks.read_text(encoding='utf-8-sig').splitlines():
        sha, sep, name = line.partition('  ')
        require(sep and HEX.fullmatch(sha) and name not in known and name != CHECKSUMS)
        parts = checked_parts(name)
        parents.update('/'.join(parts[:i]) for i in range(1, len(parts)))
        known[name] = sha
    if current:
        files -= {'debug.log', 'desktop.ini', 'Thumbs.db'} - set(known)
    require(set(known) | {CHECKSUMS} == files and folders == parents,
            'mixed' if current else 'integrity')
    for name, sha in known.items():
        require(digest(folder / name) == sha, 'mixed' if current else 'integrity')
    return digest(checks)


def extract(archive, size, expected, release, destination):
    """The digest and extraction use the same handle, with bounded streaming."""
    require(HEX.fullmatch(expected) and 0 < size <= MAX_ZIP)
    require(regular(archive).st_size == size)
    require(not destination.exists())
    with archive.open('rb') as source:
        require(hashlib.file_digest(source, 'sha256').hexdigest() == expected)
        source.seek(0)
        with zipfile.ZipFile(source) as z:
            require(0 < len(z.filelist) <= MAX_FILES)
            expected_root = None
            seen = set()
            total = 0
            entries = []
            for item in z.infolist():
                require(item.orig_filename == item.filename)
                name = item.filename[:-1] if item.is_dir() else item.filename
                parts = checked_parts(name)
                if expected_root is None:
                    expected_root = parts[0]
                    require(expected_root in ('YingXu', 'YingXu-' + release))
                require(parts[0] == expected_root)
                require(not item.flag_bits & 1 and item.compress_type in (zipfile.ZIP_DEFLATED, zipfile.ZIP_STORED))
                require(stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFDIR if item.is_dir() else stat.S_IFREG))
                require(not (item.external_attr & stat.FILE_ATTRIBUTE_REPARSE_POINT))
                require(name.casefold() not in seen)
                seen.add(name.casefold())
                if item.is_dir():
                    continue
                require(len(parts) > 1)
                total += item.file_size
                require(total <= MAX_EXPANDED)
                entries.append((item, parts[1:]))
            require(shutil.disk_usage(destination.parent).free >= total + 64 * 1024 * 1024, 'storage')
            destination.mkdir()
            for item, parts in entries:
                out = destination.joinpath(*parts)
                out.parent.mkdir(parents=True, exist_ok=True)
                require(out.parent.resolve().is_relative_to(destination))
                with z.open(item) as reader, out.open('xb') as sink:
                    shutil.copyfileobj(reader, sink, 1024 * 1024)
                require(regular(out).st_size == item.file_size)
        source.seek(0)
        require(hashlib.file_digest(source, 'sha256').hexdigest() == expected)
    return verify_bundle(destination, release)


def rename_once(source, target, *, attempts=32):
    # On Windows rename never replaces an existing file or directory.
    for i in range(attempts):
        require(not os.path.lexists(target), 'storage')
        try:
            source.rename(target)
            return
        except PermissionError:
            if i + 1 >= attempts:
                raise
            time.sleep(.25)


def exchange(root, prepared, backup, launch, *, rename=rename_once):
    """Every failure preserves a runnable old copy. Never delete either build."""
    require(root.parent == backup.parent and prepared.parent.parent == root.parent)
    rename(root, backup)
    try:
        rename(prepared, root)
    except Exception:
        if not os.path.lexists(root):
            rename(backup, root)
        raise
    try:
        if launch(root):
            return True
    except OSError:
        pass
    # An explicit failed start means the process has exited. If it is still
    # alive, launch() returns True and the user can choose the backup manually.
    if root.exists():
        rename(root, prepared.parent / 'failed-boot')
    rename(backup, root)
    return False


def parent_image():
    """Pin the actual parent handle before waiting, not a caller-supplied PID."""
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    kernel.OpenProcess.restype = w.HANDLE
    kernel.QueryFullProcessImageNameW.argtypes = [w.HANDLE, w.DWORD, w.LPWSTR, ctypes.POINTER(w.DWORD)]
    kernel.QueryFullProcessImageNameW.restype = w.BOOL
    kernel.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
    kernel.WaitForSingleObject.restype = w.DWORD
    kernel.CloseHandle.argtypes = [w.HANDLE]
    handle = kernel.OpenProcess(0x100000 | 0x1000, False, os.getppid())
    require(handle, 'install')
    buf = ctypes.create_unicode_buffer(32768)
    size = w.DWORD(len(buf))
    require(kernel.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)), 'install')

    def wait():
        try:
            return kernel.WaitForSingleObject(handle, 120000) == 0
        finally:
            kernel.CloseHandle(handle)
    return Path(buf.value), wait


def launch(root, profile, token, fixture=None):
    # A release must reach a loaded application window. If a slow start is still
    # alive, preserve the backup rather than killing or moving a running build.
    import _winapi
    args = [str(root / 'YingXu.exe'), '--profile=' + str(profile), '--update-token=' + token]
    if fixture is not None:
        args += ['--diagnostics', '--test-background', '--mute-audio', '--test-folder=' + str(fixture)]
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(('_PYI_', 'PYINSTALLER_', 'ELECTRON_RUN_AS_NODE'))}
    signal = profile / 'updates' / ('boot-' + token)
    # PyInstaller changes DLL search paths for the process and its children.
    ctypes.windll.kernel32.SetDllDirectoryW(None)
    process = subprocess.Popen(args, cwd=root, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               close_fds=True, creationflags=_winapi.CREATE_NEW_PROCESS_GROUP)
    for _ in range(300):
        if signal.is_file():
            try:
                signal.unlink()
            except OSError:
                pass
            return True
        if process.poll() is not None:
            return False
        time.sleep(.1)
    return process.poll() is None


def emit(state, code=None):
    print(json.dumps({'status': state, 'code': code}), flush=True)


def main():
    require(os.name == 'nt' and getattr(sys, 'frozen', False), 'install')
    work = Path(sys.executable).resolve().parent
    cache, profile = work.parent, work.parent.parent
    stage = None
    agreed = False
    scratch_only = True
    try:
        require(cache.name == 'updates' and re.fullmatch(r'worker-[a-f0-9]{32}', work.name))
        token = work.name.removeprefix('worker-')
        parent, wait = parent_image()
        root = parent.parent
        require(parent.name.lower() == 'yingxu.exe' and root.parent != root and root.resolve() == root, 'install')
        require(not profile.is_relative_to(root) and not root.is_relative_to(profile), 'mixed')
        req = json.loads(sys.stdin.readline(16384))
        target = req['version']
        require(version_tuple(target) > version_tuple(VERSION))
        fixture = req.get('testFolder')
        if fixture is not None:
            require(isinstance(fixture, str) and Path(fixture).is_absolute())
        archive = cache / f'YingXu-{target}-windows-x64.zip'
        require(type(req['size']) is int and isinstance(req['sha'], str))
        original = verify_bundle(root, VERSION, current=True)
        stage = Path(tempfile.mkdtemp(prefix='.yingxu-stage-', dir=root.parent))
        prepared = stage / 'application'
        stamp = extract(archive, req['size'], req['sha'], target, prepared)
        backup = root.with_name(root.name + '.backup-' + VERSION + '-' + token[:8])
        require(not os.path.lexists(backup), 'storage')
        emit('ready')
        if sys.stdin.readline(100).strip() != 'install-' + token:
            return 1
        agreed = True
        emit('committed')
        if not wait():
            return 1
        state = 'failure'
        try:
            # Check again after the current program releases its handles.
            require(verify_bundle(root, VERSION, current=True) == original, 'mixed')
            require(verify_bundle(prepared, target) == stamp)
            scratch_only = False
            if exchange(root, prepared, backup, lambda folder: launch(folder, profile, token, fixture)):
                state = 'success'
                scratch_only = True
            else:
                state = 'rollback'
        finally:
            result = {'from': VERSION, 'target': target, 'status': state, 'token': token,
                      'backup': backup.name if backup.exists() else '', 'sha': req['sha']}
            try:
                receipt = cache / ('result-' + token + '.json')
                receipt.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
                receipt.replace(cache / 'result.json')
            except OSError:
                pass
            if state != 'success' and (root / 'YingXu.exe').is_file():
                # Restart only the exact original program, never a foreign path.
                if verify_bundle(root, VERSION, current=True) == original:
                    launch(root, profile, token, fixture)
        return 0 if state == 'success' else 1
    except Exception as exc:
        if not agreed:
            code = str(exc) if isinstance(exc, UpdateError) else (
                'integrity' if isinstance(exc, (ValueError, zipfile.BadZipFile)) else 'storage')
            try:
                emit('failed', code)
            except OSError:
                pass
        return 1
    finally:
        if (scratch_only and stage and stage.is_dir() and stage.parent == root.parent
                and stage.name.startswith('.yingxu-stage-') and stage.resolve() == stage):
            # Only discard our temporary extraction. Never touch a failed boot
            # or the preserved old application.
            shutil.rmtree(stage, ignore_errors=True)
