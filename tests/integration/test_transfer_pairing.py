"""No public sites, existing media, or application profile are used here."""
import hashlib
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from yingxu.domain.transfer_pairing import conflict, evidence, identify, rank
from yingxu.desktop.pairing import process


VIDEO = 'Fjord.S01E01.1080p.WEB-DL'
DUAL = '1\n00:00:01,000 --> 00:00:02,900\n晚安，世界。\nGood night, world.\n\n2\n00:00:04,000 --> 00:00:06,000\n明天见！\nSee you tomorrow!\n'


def candidate(key, name):
    return {'key':key, 'name':name, 'kind':'remote', 'folder':'Subs'}


class IdentityTests(unittest.TestCase):
    def choice(self, names, preference='bilingual', video=VIDEO):
        return rank([{'name': video+'.mkv'}], [candidate(str(i),n+'.srt') for i,n in enumerate(names)], preference)[0]

    def test_language_ranking_is_independent_from_order(self):
        files=[VIDEO+'.chs',VIDEO+'.cht',VIDEO+'.en',VIDEO+'.chs.en']
        for code, expected in [('bilingual','3'),('zh-Hant','1'),('en','2')]:
            self.assertEqual(self.choice(files, code)['winner'],expected)
        self.assertEqual(self.choice(files[:1], 'zh-Hans')['winner'],'0')

    def test_duplicate_and_other_cut_require_a_decision(self):
        for names in ([VIDEO+'.zh.en', VIDEO+'.chsen'], [VIDEO.replace('WEB-DL','BluRay')+'.chs'],
                      [VIDEO+'.forced.chs'], [VIDEO+'.en'], ['Fjord.S01E01.chs']):
            self.assertIsNone(self.choice(names)['winner'])
        self.assertIsNone(self.choice(['Fjord.2024.zh.en'],video='Fjord')['winner'])

    def test_wrong_series_season_episode_year_or_multi_episode_never_automatic(self):
        for a,b in [('Fjord.S01E01','Fjord.S01E02'),('Fjord.S01E01','Fjord.S02E01'),
                    ('Fjord.2024','Fjord.2022'),('Fjord.S01E01','Else.S01E01'),
                    ('Fjord.S01E01','Fjord.S01E01-E02'),('Fjord.S01E01','Fjord.E01')]:
            self.assertIsNone(self.choice([b+'.zh.en'],video=a)['winner'],(a,b))
        self.assertTrue(conflict(identify('A.S01E01.mkv'),identify('A.S01E02.srt')))
        self.assertFalse(evidence(identify('Fjord.2024.WEB-DL.mkv'),identify('Fjord.2024.WEB-DL.chs.srt')))

    def test_multiple_videos_same_episode_and_ambiguous_release(self):
        rows=rank([{'name':VIDEO+'.mkv'}, {'name':VIDEO+'.mp4'}],[candidate('a',VIDEO+'.chs.srt')],'bilingual')
        self.assertTrue(all(r['winner'] is None for r in rows))


@unittest.skipUnless(os.name=='nt','Uses the Windows no-replace and pinned-handle adapter')
class SidecarTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base=Path(temp.name).resolve()
        folder=base/'Folder';folder.mkdir()
        self.video=folder/(VIDEO+'.mkv')
        self.video.write_bytes(b'video')
        self.source=base/(VIDEO+'.chs.en.srt')
        self.source.write_text(DUAL,encoding='utf8')
        self.req={'cache':str(base/'cache'), 'receipts':str(base/'receipts'),'root':str(folder),
                  'staging':str(base),'language':'bilingual','sources':[candidate('a',self.source.name)],
                  'videos':[{'key':'1'*32,'file':self.video.name,'name':self.video.name,'size':5}]}
        self.row=process(dict(self.req,action='plan'))[0]
        self.source_info={'key':'a','kind':'remote','name':self.source.name,
                          'file':self.source.name,'size':self.source.stat().st_size}

    def do(self,action,manual=False,**kw):
        job={'row':self.row,'manual':manual,'source':self.source_info,**kw}
        return process(dict(self.req,action=action,jobs=[job]))[0]

    def create(self,manual=False):
        verified=self.do('verify',manual)
        self.assertIn('data',verified,verified)
        created=self.do('commit',manual,proof=verified['data'])
        self.assertIn('data',created,created)
        return self.video.with_name(created['data']['name'])

    def test_verified_payload_exact_idempotent_and_undo(self):
        dest=self.create()
        self.assertEqual(dest.read_bytes(),self.source.read_bytes())
        self.assertEqual(dest,self.create())
        self.assertEqual(len(list(self.video.parent.glob('*.srt'))),1)
        restored=process(dict(self.req,action='plan'))[0]
        self.assertEqual(restored['owned']['name'],dest.name)
        self.assertIn('data',self.do('undo'))
        self.assertFalse(dest.exists())
        self.assertEqual(self.video.read_bytes(),b'video')
        self.assertTrue(self.source.exists())

    def test_only_the_linked_video_can_review_generic_online_names(self):
        cached = [{'kind':'cache','key':'c','name':'subtitle.srt','folder':'暂存','associated':str(self.video)},
                  {'kind':'cache','key':'d','name':'other.srt','folder':'暂存','associated':str(self.source)},
                  {'kind':'cache','key':'e','name':'Fjord.S01E02.srt','folder':'暂存','associated':str(self.video)}]
        with patch('yingxu.desktop.pairing.inbox_sources',return_value=cached):
            plan=process(dict(self.req,action='plan',sources=[]))[0]
        self.assertIsNone(plan['winner'])
        self.assertEqual([item['key'] for item in plan['options']],['c'])
        self.assertIn('在线查找',plan['why'])

    def test_included_sibling_is_verified_without_a_new_file_or_ownership(self):
        sibling=self.video.parent/self.source.name
        sibling.write_bytes(self.source.read_bytes())
        self.source_info={**self.source_info,'kind':'included'}
        self.req['sources']=[self.source_info]
        self.row=process(dict(self.req,action='plan'))[0]
        self.assertEqual(self.row['winner'],'a')
        result=self.do('commit',proof=self.do('verify')['data'])
        self.assertFalse(result['data']['created'])
        self.assertEqual(list(self.video.parent.glob('*.srt')),[sibling])
        self.assertFalse(Path(self.req['receipts']).exists())
        self.req['sources'][0]['file']='elsewhere/'+sibling.name
        self.assertIsNone(process(dict(self.req,action='plan'))[0]['winner'])

    def test_late_existing_protected_and_manual_alternate(self):
        proof=self.do('verify')['data']
        protected=self.video.with_suffix('.zh-Hans.en.srt')
        protected.write_text('my own file')
        self.assertIn('error',self.do('commit',proof=proof))
        other=self.create(manual=True)
        self.assertNotEqual(other,protected)
        self.assertIn('data',self.do('undo'))
        self.assertEqual(protected.read_text(),'my own file')

    def test_changed_generated_file_is_not_undone(self):
        dest=self.create()
        dest.write_text('user edit')
        self.assertIn('error',self.do('undo'))
        self.assertEqual(dest.read_text(),'user edit')

    def test_malformed_binary_and_bad_label_are_refused(self):
        for content in (b'bad',b'\x00\x00',b'<html>oops</html>',b'1\n00:00:09,000 --> 00:00:05,000\ninvalid\n',
                        DUAL.replace('晚安，世界。','').replace('明天见！','').encode()):
            self.source.write_bytes(content)
            self.source_info['size']=len(content)
            self.assertIn('error',self.do('verify'))
        self.assertEqual(list(self.video.parent.glob('*.srt')),[])

    def test_manual_refuses_another_episode(self):
        other=self.source.with_name(self.source.name.replace('E01','E02'))
        self.source.rename(other)
        self.source_info.update(name=other.name, file=other.name)
        self.assertIn('error',self.do('verify',True))

    def test_changed_input_or_video_stops_commit(self):
        proof=self.do('verify')['data']
        self.source.write_bytes(self.source.read_bytes().replace(b'Good',b'Fare'))
        self.assertIn('error',self.do('commit',proof=proof))
        self.video.write_bytes(b'other video')
        self.assertIn('error',self.do('verify'))
        with self.assertRaises(ValueError):
            process(dict(self.req,action='plan'))

    def test_directory_escape_is_rejected(self):
        self.source_info['file']='../'+self.source.name
        self.assertIn('error',self.do('verify'))
        self.assertFalse(list(self.video.parent.glob('*.srt')))


if __name__=='__main__':
    unittest.main()
