"""Optional tests for the standard-library portable reviewer."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ENTRY = Path(__file__).resolve().parent.parent / 'evaluation' / 'portable_verify.py'
SPEC = importlib.util.spec_from_file_location('portable_review_fixture', ENTRY)
PORTABLE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PORTABLE)


def spec(name, data):
    return {'file': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


class PortableTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='Kairos 便携 检查 ')
        self.addCleanup(self.temp.cleanup)
        self.dir = Path(self.temp.name)
        self.a, self.b = b'recovery excerpt', b'lab replay excerpt'
        self.sa, self.sb = b'old sample origin', b'new sample origin'
        self.rows = [
            {'id': 'old', 'revision': '1'*40, 'recipe': 'fixed fixture old', 'kind': 'offline-replay',
             'artifact': spec('old.html',self.a), 'source': spec('old.bundle',self.sa)},
            {'id': 'new', 'revision': '2'*40, 'recipe': 'fixed fixture new', 'kind': 'offline-replay',
             'artifact': spec('new.html',self.b), 'source': spec('new.bundle',self.sb)},
        ]
        self.table = {'schema': 'fixture', 'references': self.rows}

    def check(self, pair=False):
        return PORTABLE.check(self.table,self.dir,self.rows[1],pair)

    def test_exact_content_does_not_imply_source_or_identity(self):
        (self.dir/'new.html').write_bytes(self.b)
        self.assertEqual(self.check()['assessment'],'content-match')
        self.assertEqual(self.check()['source']['status'],'not-checked')
        self.assertFalse(self.check()['identity_verified'])
        self.assertFalse(self.check()['reran_experiment'])
        self.assertEqual(self.check(True)['assessment'],'not-verified')
        self.assertEqual(self.check(True)['source']['status'],'missing')
        (self.dir/'new.bundle').write_bytes(self.sb)
        self.assertEqual(self.check(True)['assessment'],'content-and-source-match')

    def test_both_directions_of_a_mismatched_pair(self):
        (self.dir/'new.html').write_bytes(self.a)
        (self.dir/'new.bundle').write_bytes(self.sb)
        r = self.check(True)
        self.assertEqual(r['assessment'],'not-verified')
        self.assertEqual(r['artifact']['status'],'different-reference')
        self.assertEqual(r['artifact']['also_matches'],['old'])
        self.assertEqual(r['source']['status'],'match')
        (self.dir/'new.html').write_bytes(self.b)
        (self.dir/'new.bundle').write_bytes(self.sa)
        r = self.check(True)
        self.assertEqual(r['artifact']['status'],'match')
        self.assertEqual(r['source']['status'],'different-reference')
        self.assertEqual(r['source']['also_matches'],['old'])
        self.assertEqual(r['assessment'],'not-verified')

    def test_missing_or_unknown_content_cannot_borrow_a_valid_source(self):
        (self.dir/'new.bundle').write_bytes(self.sb)
        self.assertEqual(self.check(True)['artifact']['status'],'missing')
        self.assertEqual(self.check(True)['assessment'],'not-verified')
        (self.dir/'new.html').write_bytes(b'unknown')
        self.assertEqual(self.check(True)['artifact']['status'],'digest-mismatch')
        self.assertEqual(self.check(True)['assessment'],'not-verified')
        (self.dir/'new.html').write_bytes(b'x'*(PORTABLE.LIMIT+1))
        self.assertEqual(self.check()['artifact']['status'],'over-limit')

    def test_sibling_name_and_regular_files_only(self):
        self.assertEqual(PORTABLE.read_digest(self.dir,'../private')['status'],'not-regular')
        outside = self.dir/'private-fixture'
        outside.write_bytes(self.b)
        try:
            (self.dir/'new.html').symlink_to(outside)
        except (OSError,NotImplementedError):
            self.skipTest('Symlinks not available on this host')
        row=self.check()['artifact']
        self.assertEqual(row['status'],'not-regular')
        self.assertNotIn('sha256',row)

    def test_standalone_list_has_pins_and_ignores_cwd_and_unselected_paths(self):
        app=self.dir/'portable_verify.py'
        shutil.copyfile(ENTRY,app)
        out=subprocess.run([sys.executable,'-I','-B',str(app),'--list','--json'],cwd=self.dir.parent,
            env={**os.environ,'PATH':''},capture_output=True,text=True,timeout=10)
        self.assertEqual(out.returncode,0,out.stderr)
        table=json.loads(out.stdout)
        self.assertEqual(table,PORTABLE.CATALOG)
        receipt=(json.dumps(table,indent=2,ensure_ascii=False)+'\n').encode()
        self.assertEqual(hashlib.sha256(receipt).hexdigest(),'f994f20a5d6d708d267362434cf05a0059db59d8e89a31d182e49874bdcd6139')
        for args in [('../private',),('lab-v30','elsewhere'),('--list','--source')]:
            result=subprocess.run([sys.executable,'-I','-B',str(app),*args,'--json'],cwd=self.dir.parent,
                env={**os.environ,'PATH':''},capture_output=True,text=True,timeout=10)
            self.assertEqual(result.returncode,2)
            self.assertIn('error',json.loads(result.stdout))


if __name__=='__main__':
    unittest.main()
