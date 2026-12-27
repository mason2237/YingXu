"""Local read-only media inventory. No GUI or application-layer dependency."""
import os
from pathlib import Path
from ..domain.matching import VIDEO_EXTS, SUB_EXTS, check_cancelled


def collect_media(folder: Path, recursive: bool = True, *, should_stop=None,
                  progress=None, on_error=None, separate_roots=None) -> tuple[list[Path], list[Path]]:
    videos: list[Path] = []
    subtitles: list[Path] = []
    visited = 0
    if recursive:
        for current, dirs, files in os.walk(folder, onerror=on_error or (lambda _error: None)):
            check_cancelled(should_stop)
            dirs[:] = sorted((d for d in dirs
                              if not d.casefold().endswith(('.pandl','.part','.incomplete'))
                              and (not separate_roots or Path(current) / d not in separate_roots)), key=str.casefold)
            for filename in files:
                check_cancelled(should_stop)
                visited += 1
                path = Path(current) / filename
                suffix = path.suffix.casefold()
                if suffix in VIDEO_EXTS:
                    videos.append(path)
                elif suffix in SUB_EXTS:
                    subtitles.append(path)
            if progress:
                progress(visited, len(videos), len(subtitles))
    else:
        try:
            for path in folder.iterdir():
                check_cancelled(should_stop)
                visited += 1
                if not path.is_file():
                    continue
                suffix = path.suffix.casefold()
                if suffix in VIDEO_EXTS:
                    videos.append(path)
                elif suffix in SUB_EXTS:
                    subtitles.append(path)
                if progress and visited % 100 == 0:
                    progress(visited, len(videos), len(subtitles))
        except OSError as error:
            if on_error:
                on_error(error)
    check_cancelled(should_stop)
    if progress:
        progress(visited, len(videos), len(subtitles))
    key = lambda path: (str(path.parent).casefold(), path.name.casefold())
    videos.sort(key=key)
    subtitles.sort(key=key)
    return videos, subtitles



class LocalFilesystem:
    def collect(self, folder, recursive=True, **options):
        return collect_media(folder, recursive, **options)

    def exists(self, path):
        try:
            Path(path).lstat()
            return True
        except FileNotFoundError:
            return False

    def inside(self, path, root):
        return not path.is_symlink() and path.resolve(strict=True).is_relative_to(root)

    def directory_mark(self, folder):
        if any(p.casefold().endswith(('.pandl','.part','.incomplete')) for p in Path(folder).parts):
            raise ValueError('这是未完成的下载目录，请等待下载完成后再扫描。')
        from .legacy_operations import dir_mark, StalePlan
        try:
            mark = dir_mark(folder)
        except StalePlan as error:
            raise ValueError('请选择文件夹，不要混入普通文件。') from error
        with os.scandir(folder):
            pass
        return mark

    def file_mark(self, path):
        from .legacy_operations import file_mark, StalePlan
        try:
            return file_mark(path)
        except StalePlan as error:
            raise ValueError('文件已变更或不再是普通文件。') from error

    def content_digest(self, path, root, expected, *, sample, should_stop):
        """Hash an already listed regular file. Local paths never come from UI text."""
        import hashlib
        import stat
        check_cancelled(should_stop)
        if not self.inside(path, root) or self.file_mark(path) != expected:
            raise ValueError('文件已变化')
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or (info.st_dev, info.st_ino, info.st_size) != (
                    expected.device, expected.inode, expected.size):
                raise ValueError('文件身份有变化')
            if sample:
                digest.update(stream.read(65536))
                check_cancelled(should_stop)
                stream.seek(-65536, os.SEEK_END)
                digest.update(stream.read(65536))
            else:
                remaining = expected.size
                while remaining:
                    check_cancelled(should_stop)
                    block = stream.read(min(1024 * 1024, remaining))
                    if not block:
                        raise ValueError('文件读取不完整')
                    digest.update(block)
                    remaining -= len(block)
        if self.file_mark(path) != expected or not self.inside(path, root):
            raise ValueError('文件已变化')
        return digest.digest()

    def fingerprint(self, path):
        from dataclasses import asdict
        import hashlib
        path = Path(path)
        before = self.file_mark(path)
        value = {'mark':asdict(before)}
        if path.suffix.casefold() in SUB_EXTS:
            with path.open('rb') as stream:
                value['digest'] = hashlib.file_digest(stream,'sha256').hexdigest()
        if self.file_mark(path) != before:
            raise ValueError('读取草稿时文件发生变化，请重新扫描。')
        return value
