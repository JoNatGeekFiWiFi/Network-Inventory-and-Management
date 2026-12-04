"""SQLite deploy snapshots or offline application-data recovery bundles (Linux)."""
import argparse
import contextlib
import datetime
import fcntl
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile

def snapshot(source, target):
    with contextlib.closing(sqlite3.connect(source.as_uri()+'?mode=ro', uri=True)) as src, \
         contextlib.closing(sqlite3.connect(target)) as dst:
        if not src.execute("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").fetchone():
            raise ValueError('refusing an empty database')
        required = src.execute('pragma page_count').fetchone()[0] * src.execute('pragma page_size').fetchone()[0]
        if shutil.disk_usage(target.parent).free < required * 1.2:
            raise OSError('insufficient space; existing backups retained')
        src.backup(dst)
        if dst.execute('pragma integrity_check').fetchall() != [('ok',)]:
            raise ValueError('database backup failed integrity check')

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('mode', choices=['deploy','offline'], help='offline requires ALL writers stopped')
    p.add_argument('db', type=Path)
    p.add_argument('dest', type=Path)
    args = p.parse_args()
    db=args.db.resolve(strict=True)
    dest=args.dest.resolve()
    keep=int(os.environ.get('KEEP_BACKUPS','3'))
    if keep<1: raise ValueError('KEEP_BACKUPS must be positive')
    os.umask(0o077)
    dest.mkdir(parents=True,exist_ok=True)
    with (dest/'.netinv-backup.lock').open('a') as lock, tempfile.TemporaryDirectory(dir=dest) as temp:
        fcntl.flock(lock,fcntl.LOCK_EX)
        stage=Path(temp)/'bundle'
        stage.mkdir()
        name=datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
        snapshot(db,stage/'data.db')
        if args.mode=='offline':
            for key in ('uploads','backups','packages'):
                source=Path(os.environ.get(key.upper()+'_DIR') or db.parent/key).resolve(strict=True)
                if dest==source or source in dest.parents: raise ValueError('backup destination inside data store')
                shutil.copytree(source,stage/key)
            final=dest/('recovery-'+name)
            stage.rename(final)
        else:
            final=dest/('data-'+name+'.db')
            (stage/'data.db').rename(final)
            # Publish and flush before touching any prior generation.
            with final.open('rb') as saved: os.fsync(saved.fileno())
            fd=os.open(dest,os.O_DIRECTORY)
            try: os.fsync(fd)
            finally: os.close(fd)
            older=sorted((f for f in dest.glob('data-*.db') if f!=final),reverse=True)
            for old in older[keep-1:]: old.unlink()
        print(final)

if __name__=='__main__': main()
