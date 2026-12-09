import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

const CHUNK = 1024 * 1024

/**
 * Stable identifier for a video, independent of its file name: SHA-1 of
 * (size + first 1 MB + last 1 MB). Fast even on multi-GB files. Must stay
 * byte-for-byte compatible with the Python version — it names the project
 * folder under data/.
 */
export function computeVideoId(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const hash = createHash('sha1')
    const sizeBytes = Buffer.alloc(8)
    sizeBytes.writeBigUInt64LE(BigInt(size))
    hash.update(sizeBytes)
    const head = Buffer.alloc(Math.min(CHUNK, size))
    readSync(fd, head, 0, head.length, 0)
    hash.update(head)
    if (size > CHUNK * 2) {
      const tail = Buffer.alloc(CHUNK)
      readSync(fd, tail, 0, CHUNK, size - CHUNK)
      hash.update(tail)
    }
    return `sha1p:${hash.digest('hex')}`
  } finally {
    closeSync(fd)
  }
}
