import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isUuid } from '../shared/text.js'

/**
 * Data root layout. Every path is derived from validated internal UUIDs only.
 *   db/gallery.sqlite
 *   originals/<shard>/<revision-id>/source.wav   (immutable, 0440)
 *   listen/<shard>/<revision-id>/<recipe>.m4a     (immutable, 0440)
 *   staging/<transfer-id>/<index>.chunk           (transient)
 *   work/<lease-id>/                              (per-attempt encoder workspace)
 *   orphans/                                      (unreferenced files set aside, never auto-deleted)
 */
export class Layout {
  constructor(readonly root: string) {}
  get dbFile() { return path.join(this.root, 'db', 'gallery.sqlite') }
  shard(id: string) { if (!isUuid(id)) throw new Error('invalid id'); return id.replace(/-/g, '').slice(0, 2) }
  originalDir(revId: string) { return path.join(this.root, 'originals', this.shard(revId), revId) }
  originalFile(revId: string) { return path.join(this.originalDir(revId), 'source.wav') }
  listenDir(revId: string) { return path.join(this.root, 'listen', this.shard(revId), revId) }
  listenFile(revId: string, fileName: string) {
    if (!/^[a-z0-9-]{1,64}\.m4a$/.test(fileName)) throw new Error('invalid listen file name')
    return path.join(this.listenDir(revId), fileName)
  }
  stagingDir(transferId: string) { if (!isUuid(transferId)) throw new Error('invalid id'); return path.join(this.root, 'staging', transferId) }
  chunkFile(transferId: string, idx: number) { return path.join(this.stagingDir(transferId), `${idx}.chunk`) }
  workDir(leaseId: string) { if (!isUuid(leaseId)) throw new Error('invalid id'); return path.join(this.root, 'work', leaseId) }
  get orphansDir() { return path.join(this.root, 'orphans') }

  ensure(): void {
    for (const d of ['db', 'originals', 'listen', 'staging', 'work', 'orphans']) {
      fs.mkdirSync(path.join(this.root, d), { recursive: true, mode: 0o700 })
    }
  }
}

export async function fsyncPath(p: string): Promise<void> {
  const fh = await fsp.open(p, 'r')
  try { await fh.sync() } finally { await fh.close() }
}

/** Publish tmp at final without clobbering. Returns false if final already existed (tmp is left). */
export async function publishNoClobber(tmp: string, final: string): Promise<boolean> {
  try {
    await fsp.link(tmp, final)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw e
  }
  await fsp.unlink(tmp)
  await fsyncPath(path.dirname(final))
  return true
}

/** Open only regular, non-symlink files. */
export async function openRegular(p: string): Promise<fsp.FileHandle> {
  const st = await fsp.lstat(p)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error('not a regular file')
  const fh = await fsp.open(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  const st2 = await fh.stat()
  if (!st2.isFile() || st2.ino !== st.ino) { await fh.close(); throw new Error('file changed during open') }
  return fh
}

export function freeBytes(root: string): number {
  const s = fs.statfsSync(root)
  return Number(s.bavail) * Number(s.bsize)
}
