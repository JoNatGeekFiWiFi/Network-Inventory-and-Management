"""Disposable CLI recovery drills: python3 test/backup-recovery.py"""
import os, sqlite3, subprocess, tempfile, unittest, hashlib, shutil
from pathlib import Path

tool = Path(__file__).resolve().parents[1] / 'deploy' / 'backup.py'

class Recovery(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db = self.root / 'live.db'
        self.dest = self.root / 'copies'
        self.contents = b'%PDF-1.4\nsynthetic signing evidence\n%%EOF'
        with sqlite3.connect(self.db) as db:
            db.execute('create table documents(signed_stored_name, signed_sha256)')
            db.execute('insert into documents values (?,?)', ('signed.pdf', hashlib.sha256(self.contents).hexdigest()))
    def call(self, mode):
        return subprocess.run(['python3',str(tool),mode,str(self.db),str(self.dest)], capture_output=True,text=True,
                              env={**os.environ,'KEEP_BACKUPS':'1'})
    def test_last_good_copy_survives_failure(self):
        first=self.call('deploy'); self.assertEqual(first.returncode,0,first.stderr)
        good=Path(first.stdout.strip()); before=good.read_bytes()
        self.db.write_bytes(b'not a database')
        self.assertNotEqual(self.call('deploy').returncode,0)
        self.assertEqual(good.read_bytes(),before)
    def test_restore_into_empty_directory(self):
        for name,data in [('uploads/signed.pdf',self.contents),('uploads/certificate.pdf',b'certificate'),('backups/example.rsc',b'router'),('packages/demo.npk',b'package')]:
            f=self.root/name; f.parent.mkdir(exist_ok=True); f.write_bytes(data)
        p=self.call('offline'); self.assertEqual(p.returncode,0,p.stderr)
        restore=self.root/'restored'
        shutil.copytree(p.stdout.strip(),restore)
        with sqlite3.connect(restore/'data.db') as db:
            name,digest=db.execute('select * from documents').fetchone()
        self.assertEqual(hashlib.sha256((restore/'uploads'/name).read_bytes()).hexdigest(),digest)
        self.assertEqual((restore/'uploads/certificate.pdf').read_bytes(),b'certificate')
        self.assertEqual((restore/'backups/example.rsc').read_bytes(),b'router')
        self.assertEqual((restore/'packages/demo.npk').read_bytes(),b'package')
if __name__=='__main__': unittest.main()
