"""Durable, private subtitle inbox. Never owns or deletes media-directory files."""
from dataclasses import asdict
import json
import os
from pathlib import Path
import shutil
from threading import RLock
from time import time
from uuid import uuid4

from ..domain.errors import ProtocolError
from .http_transfer import transfer, digest
from .legacy_operations import file_mark, StalePlan
from .subtitle_downloads import safe_filename, inspect_download, download_limit, MAX_DOWNLOAD_BYTES, same_origin_blob
from .subtitle_imports import MAX_EXPANDED_BYTES, SUBTITLES, prepare_download, private_path
from .subtitle_sites.websites import website_for
from .subtitle_sites.zimuku import public_https, source_url
from .subtitle_reader import LocalSubtitleReader
from ..domain.subtitle_quality import analyze
from ..domain.matching import check_cancelled
from ..domain.subtitle_document import MIB

MAX_CACHE_BYTES = 2048 * MIB
MIN_FREE_BYTES = 128 * MIB


class LocalSubtitleArtifacts:
    def __init__(self, root, *, recover=True):
        self.root = Path(root).absolute()
        self.root.mkdir(parents=True, exist_ok=True)
        private_path(self.root, self.root)
        self.lock = RLock()
        # A transfer worker reads ready receipts while the desktop owns active downloads.
        if not recover:
            return
        # Restart records a stopped external effect; it never resumes networking.
        for record in self.list():
            if record['status'] in {'receiving', 'downloading', 'preparing'}:
                self.update(record['id'], status='interrupted', message='上次任务中断；缓存已保留，未自动重试。')

    def directory(self, identifier):
        if len(identifier) != 32 or any(c not in '0123456789abcdef' for c in identifier):
            raise ValueError('无效的暂存标识。')
        directory = self.root / identifier
        private_path(directory, self.root)
        return directory

    def get(self, identifier):
        with self.lock:
            path = self.directory(identifier) / 'receipt.json'
            private_path(path, self.root)
            if path.stat().st_size > 256*1024:
                raise ValueError('暂存收据超过限制。')
            record = json.loads(path.read_text(encoding='utf8'))
            if record.get('id') != identifier or record.get('v') != 1:
                raise ValueError('暂存收据身份或版本无效。')
            return record

    def update(self, identifier, **changes):
        with self.lock:
            record = self.get(identifier)
            record.update(changes)
            self._save(record)
            return record

    def _save(self, record):
        directory = self.directory(record['id'])
        temporary = directory / ('receipt-'+uuid4().hex+'.tmp')
        with temporary.open('x', encoding='utf8') as stream:
            json.dump(record, stream, ensure_ascii=False, allow_nan=False)
            stream.flush(); os.fsync(stream.fileno())
        os.replace(temporary, directory / 'receipt.json')

    def list(self):
        with self.lock:
            values = []
            for path in self.root.iterdir():
                if path.name.startswith('.'):
                    continue
                if (path / 'receipt.json').exists():
                    values.append(self.get(path.name))
            return sorted(values,key=lambda value:value.get('createdAt',0),reverse=True)

    def reserve(self, offer, association):
        if not isinstance(offer.get('offerId'), str) or len(offer['offerId']) != 32 or any(c not in '0123456789abcdef' for c in offer['offerId']):
            raise ValueError('下载请求标识无效。')
        site = website_for(association['provider'])
        if not source_url(offer['page'], site.hosts):
            raise ValueError('下载页面不属于已确认的字幕来源。')
        url = offer['url']
        blob = same_origin_blob(url, offer['page'], site.hosts)
        if not blob and not public_https(url):
            raise ValueError('不允许的下载来源。')
        browser_transfer = blob or offer.get('browserTransfer') is True
        limit = download_limit(offer['name'])
        if type(offer['total']) is not int or not 0 <= offer['total'] <= limit:
            raise ValueError(f'下载大小超过该格式的 {limit // MIB} MiB 限制。')
        if offer.get('mime', '').split(';')[0] in {'text/html','application/xhtml+xml','application/x-msdownload','application/x-executable'}:
            raise ValueError('网页或程序不能作为字幕下载。')
        return self._allocate(offer,association,url,blob,browser_transfer)

    def receive_local(self, token, stop):
        """Only read the single-use drop box written by the desktop main process."""
        if len(token)!=32 or any(c not in '0123456789abcdef' for c in token):
            raise ValueError('导入凭证无效。')
        directory=private_path(self.root/'.transfers'/token,self.root)
        parts=list(directory.iterdir())
        if not 1<=len(parts)<=100:
            raise ValueError('每批可导入 1 至 100 个文件。')
        budget={'bytes':MAX_EXPANDED_BYTES,'files':200}
        total=0
        records=[]
        try:
            for part in parts:
                check_cancelled(stop)
                private_path(part,directory)
                if not part.name.isdecimal() or not part.is_dir():
                    raise ValueError('导入目录异常。')
                path,=part.iterdir()
                private_path(path,directory)
                size=path.stat().st_size
                total+=size
                if not path.is_file() or not 0<size<=download_limit(path) or total>MAX_DOWNLOAD_BYTES:
                    raise ValueError(f'字幕文件过大或本批下载超过 {MAX_DOWNLOAD_BYTES // MIB} MiB。')
                inspect_download(path)
                name=safe_filename(path.name)
                association={'provider':'transfer','video':'下载中心','taskId':token}
                record=self._allocate({'name':name,'page':'','total':size,'offerId':uuid4().hex},
                                      association,'',False,False)
                records.append(record)
                path.rename(self.path(record['id']))
                self.prepare(record['id'],stop,budget=budget)
            return [self.get(record['id']) for record in records]
        except Exception:
            for record in records:
                self.update(record['id'],status='interrupted',message='导入未完成，原下载保留。')
                self.discard(record['id'],[])
            raise

    def _check_space(self, required):
        used = 0
        for path in self.root.rglob('*'):
            private_path(path, self.root)
            if path.is_file():
                used += path.stat().st_size
        if used + required > MAX_CACHE_BYTES:
            raise ValueError(f'剩余字幕缓存空间不足（总上限 {MAX_CACHE_BYTES // MIB} MiB），请先清理无需保留的缓存。')
        if shutil.disk_usage(self.root).free < required + MIN_FREE_BYTES:
            raise ValueError(f'磁盘空间不足，处理字幕后至少需保留 {MIN_FREE_BYTES // MIB} MiB 可用空间。')

    def _allocate(self,offer,association,url,blob,browser_transfer):
        with self.lock:
            records = self.list()
            if sum(row['status']!='compacted' for row in records) >= 128 or len(records)>=10000:
                raise ValueError('暂存文件已达 128 份，请先清理无需保留的缓存。')
            # The local transfer staging area is already counted under this root.
            # For web downloads allow both the incoming and the prepared copy.
            limit = download_limit(offer['name'])
            self._check_space(limit if association.get('provider') == 'transfer' else 2 * limit)
            identifier = uuid4().hex
            (self.root / identifier).mkdir()
            record = {'v': 1, 'id': identifier, 'filename': safe_filename(offer['name']),
                      'url': url, 'page': offer['page'], 'blob': blob, 'total': offer['total'],
                      'browserTransfer': browser_transfer,
                      'status': 'receiving' if browser_transfer else 'downloading', 'message': '',
                      'association': association, 'offerId': offer['offerId'], 'imported': False, 'prepared': [], 'http': {}}
            record['createdAt'] = time()
            self._save(record)
            return record

    def path(self, identifier):
        record = self.get(identifier)
        if safe_filename(record['filename']) != record['filename']:
            raise ValueError('暂存文件名无效。')
        path = self.directory(identifier) / record['filename']
        if path.exists():
            private_path(path, self.root)
        return path

    def transfer(self, identifier, stop, report, headers=None):
        record = self.get(identifier)
        if record.get('browserTransfer', record['blob']):
            raise ValueError('请返回网站重新下载这份字幕。')
        self._check_space(download_limit(record['filename']))
        self.update(identifier, status='downloading', message='正在下载')
        return transfer(record, self.path(identifier),
                        lambda http: self.update(identifier, http=http), stop, report, headers)

    def verify(self, identifier):
        record = self.get(identifier)
        if record.get('browserTransfer', record['blob']):
            temporary = self.root / '.incoming' / (record['offerId']+'.part')
            private_path(temporary, self.root)
            limit = download_limit(record['filename'])
            if not 0 < temporary.stat().st_size <= limit:
                raise ValueError('网站下载为空或过大。')
            self._check_space(temporary.stat().st_size)
            with temporary.open('rb') as source, self.path(identifier).open('xb') as target:
                size = 0
                while block := source.read(65536):
                    size += len(block)
                    if size > limit:
                        raise ValueError('网站下载超过限制。')
                    target.write(block)
                target.flush(); os.fsync(target.fileno())
            temporary.unlink()
        path = self.path(identifier)
        inspect_download(path)
        with path.open('r+b') as stream:
            os.fsync(stream.fileno())
        value = digest(path)
        record = self.get(identifier)
        if record['http'] and record['http'].get('digest') != value:
            raise ValueError('下载完成后内容发生变化。')
        self.update(identifier, digest=value, status='preparing')
        return value

    def prepare(self, identifier, stop, *, budget=None):
        before = self.verify(identifier)
        return self._prepare_verified(identifier, before, stop, budget)

    def recheck(self, identifier, stop):
        """Only retry extraction of a complete, previously verified local payload."""
        record = self.get(identifier)
        if (record['status'] != 'interrupted' or record['imported'] or not record.get('digest')
                or record['association'].get('provider') == 'transfer'):
            raise ValueError('没有可重新检查的完整下载。')
        check_cancelled(stop)
        path = self.path(identifier)
        if (not path.is_file() or not 0 < path.stat().st_size <= download_limit(path)
                or digest(path) != record['digest']):
            raise ValueError('下载缓存已变化或缺失，请从网站重新下载。')
        inspect_download(path)
        if self.get(identifier) != record:
            raise ValueError('下载状态已变化，请刷新后重试。')
        self.update(identifier, status='preparing', message='正在重新检查已下载的文件。')
        return self._prepare_verified(identifier, record['digest'], stop)

    def _prepare_verified(self, identifier, before, stop, budget=None):
        path = self.path(identifier)
        self._check_space(min(download_limit(path), budget['bytes'] if budget else MAX_EXPANDED_BYTES))
        files, warnings = prepare_download(path, self.root, file_mark(path), should_stop=stop,budget=budget)
        outputs = []
        for item in files:
            check_cancelled(stop)
            private_path(item.path, self.root)
            with item.path.open('r+b') as stream:
                os.fsync(stream.fileno())
            quality=analyze(LocalSubtitleReader().read(item.path,should_stop=stop),should_stop=stop).summary()
            outputs.append({'relative': str(item.path.relative_to(self.directory(identifier))),
                            'name': item.original_name, 'mark': asdict(item.mark), 'digest': digest(item.path),
                            'quality':{key:quality[key] for key in ('status','format','encoding','cueCount','issueCount','complete','errors','warnings')}})
            if quality['status']!='clean':warnings.append(f'{item.original_name}：字幕质检需核对（{quality["status"]}），未自动修复。')
        if before != digest(path):
            raise ValueError('解压过程中源文件发生变化。')
        self.update(identifier, status='ready', message='安全检查完成；字幕质量可单独核对，等待导入审阅。',
                    prepared=outputs, warnings=warnings[:20])
        return outputs

    def prepared(self, identifier):
        record = self.get(identifier)
        if record['status'] != 'ready':
            raise ValueError('这份下载尚未通过内容检查。')
        values = []
        for output in record['prepared']:
            path = self.directory(identifier) / output['relative']
            private_path(path, self.directory(identifier))
            if asdict(file_mark(path)) != output['mark'] or digest(path) != output['digest']:
                raise ValueError('已验证的字幕发生变化，请重新下载。')
            values.append(path)
        return values

    def available_member(self, record, index, *, verify=False):
        """A previous move can consume one episode without invalidating its siblings."""
        # Cleanup may mark the pack compacted but retain an active draft's files.
        if (record['status'] not in ('ready', 'compacted') or type(index) is not int
                or not 0 <= index < len(record['prepared'])):
            return None
        item = record['prepared'][index]
        try:
            folder = self.directory(record['id'])
            relative = Path(item['relative'])
            if (relative.is_absolute() or len(relative.parts) != 3
                    or not relative.parts[0].startswith('prepared-') or not relative.parts[1].isdecimal()
                    or relative.name != safe_filename(item['name']) or relative.suffix.lower() not in SUBTITLES):
                return None
            path = private_path(folder / relative, folder)
            if asdict(file_mark(path)) != item['mark']:
                return None
            if verify and (digest(path) != item['digest'] or asdict(file_mark(path)) != item['mark']):
                return None
            return path
        except (OSError, StalePlan, ValueError, KeyError, TypeError):
            return None

    def prepared_for_quality(self, identifier, index):
        """Authorize one cached snapshot without hashing every other member."""
        record=self.get(identifier)
        if record['status']!='ready' or not 0<=index<len(record['prepared']):
            raise ValueError('这份字幕尚未准备好或索引无效。')
        output=record['prepared'][index]
        path=self.directory(identifier)/output['relative']
        private_path(path,self.directory(identifier))
        if asdict(file_mark(path))!=output['mark']:
            raise ValueError('已验证的字幕身份发生变化，请重新下载。')
        return path,output['digest']

    def discard(self, identifier, protected):
        record = self.get(identifier)
        directory = self.directory(identifier)
        if record['status'] in {'receiving', 'downloading', 'preparing'} or record['imported']:
            raise ProtocolError('CACHE_IN_USE', '活跃任务和已经导入的字幕缓存受保护，不能清除。')
        if any(Path(path).absolute().is_relative_to(directory) for path in protected):
            raise ProtocolError('CACHE_IN_USE', '恢复或撤销日志仍引用此缓存，不能清除。')
        # Validate every member before recursive removal, including junctions.
        for path in directory.rglob('*'):
            private_path(path, self.root)
        incoming = self.root / '.incoming' / (record['offerId']+'.part')
        if incoming.exists():
            private_path(incoming, self.root / '.incoming')
            incoming.unlink()
        shutil.rmtree(directory)
        return {'discarded': True}

    def maintenance_due(self, now=None):
        cutoff=(time() if now is None else now)-30*86400
        return any(row['imported'] and row['status']=='ready' and 0<row.get('createdAt',0)<cutoff for row in self.list())

    def payloads(self, record):
        identifier=record['id']
        yield self.path(identifier),record.get('digest')
        for item in record['prepared']:
            yield self.directory(identifier)/item['relative'],item['digest']

    def compact(self, identifier, protected, stop=lambda:False, *, approved=None):
        """Remove only verified, unreferenced payloads; retain directory identities.

        Undo may require an empty prepared directory with its original file ID.
        Keeping that skeleton also avoids deleting the operation journal's parents.
        """
        from ..domain.matching import check_cancelled
        from .windows_files import WindowsFile
        record=self.get(identifier)
        if not record['imported'] or record['status'] not in {'ready','compacted'}:
            raise ProtocolError('CACHE_IN_USE','只有已完成导入的缓存可以释放可回收文件。')
        pinned={os.path.normcase(os.path.abspath(path)) for path in protected}
        candidates=list(self.payloads(record))
        released=0;kept=0
        for path,expected in candidates:
            check_cancelled(stop)
            if not path.exists():continue
            if os.path.normcase(os.path.abspath(path)) in pinned:
                kept+=1;continue
            private_path(path,self.directory(identifier))
            if approved is not None and (path not in approved or approved[path] != cache_stamp(path)):
                kept+=1;continue
            if os.name=='nt':
                with WindowsFile(path,delete=True) as handle:
                    version=handle.version(should_stop=stop)
                    if not expected or version['digest']!=expected:
                        kept+=1;continue
                    handle.remove();released+=version['size']
            else:
                if not expected or digest(path)!=expected:
                    kept+=1;continue
                released+=path.stat().st_size;path.unlink()
        self.update(identifier,status='compacted',releasedBytes=record.get('releasedBytes',0)+released,
                    message=f'已释放可回收文件；{kept} 份被引用或已变化的文件保留，撤销目录完整。')
        return {'releasedBytes':released,'protectedFiles':kept}

    def maintain(self, protected, stop=lambda:False, now=None):
        cutoff=(time() if now is None else now)-30*86400
        total=0
        for row in self.list():
            if row['imported'] and row['status']=='ready' and 0<row.get('createdAt',0)<cutoff:
                total+=self.compact(row['id'],protected,stop)['releasedBytes']
        return {'releasedBytes':total}


def cache_stamp(path):
    info=path.stat()
    return (info.st_dev,info.st_ino,info.st_size,info.st_mtime_ns,info.st_nlink)
