"""Disposable CLI recovery drills: python3 test/backup-recovery.py"""
import os, sqlite3, subprocess, tempfile, unittest, hashlib, shutil
from contextlib import closing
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
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute('create table documents(signed_stored_name, signed_sha256)')
            db.execute('insert into documents values (?,?)', ('signed.pdf', hashlib.sha256(self.contents).hexdigest()))
    def call(self, mode, keep='1', driver=None):
        env = {k:v for k,v in os.environ.items() if k not in
               ('UPLOADS_DIR','BACKUPS_DIR','PACKAGES_DIR','KEEP_BACKUPS')}
        if keep is not None:
            env['KEEP_BACKUPS'] = keep
        return subprocess.run(['python3', *(driver or []), str(tool), mode, str(self.db), str(self.dest)],
                              capture_output=True,text=True, env=env,timeout=15)

    def test_default_retention_keeps_latest_three_real_snapshots(self):
        copies=[]
        for version in range(4):
            with closing(sqlite3.connect(self.db)) as db, db:
                db.execute(f'pragma user_version={version}')
            result=self.call('deploy',keep=None)
            self.assertEqual(result.returncode,0,result.stderr)
            copies.append(Path(result.stdout.strip()))
        self.assertEqual(set(self.dest.glob('data-*.db')),set(copies[-3:]))
        for version, copy in enumerate(copies[-3:],1):
            with closing(sqlite3.connect(copy)) as db:
                self.assertEqual(db.execute('pragma user_version').fetchone()[0],version)

    def test_low_space_retains_only_good_snapshot(self):
        first=self.call('deploy')
        self.assertEqual(first.returncode,0,first.stderr)
        good=Path(first.stdout.strip())
        before=good.read_bytes()
        # Simulate only the filesystem capacity reading; perform real SQLite and file I/O.
        driver=['-c', "import runpy,shutil,sys; from types import SimpleNamespace; "
                "shutil.disk_usage=lambda _:SimpleNamespace(free=0); "
                "sys.argv=sys.argv[1:]; runpy.run_path(sys.argv[0],run_name='__main__')"]
        failure=self.call('deploy',driver=driver)
        self.assertNotEqual(failure.returncode,0)
        self.assertIn('insufficient space',failure.stderr)
        self.assertEqual(list(self.dest.glob('data-*.db')),[good])
        self.assertEqual(good.read_bytes(),before)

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
        with closing(sqlite3.connect(restore/'data.db')) as db:
            name,digest=db.execute('select * from documents').fetchone()
        self.assertEqual(hashlib.sha256((restore/'uploads'/name).read_bytes()).hexdigest(),digest)
        self.assertEqual((restore/'uploads/certificate.pdf').read_bytes(),b'certificate')
        self.assertEqual((restore/'backups/example.rsc').read_bytes(),b'router')
        self.assertEqual((restore/'packages/demo.npk').read_bytes(),b'package')
if __name__=='__main__': unittest.main()
