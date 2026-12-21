import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { create as contentDisposition } from 'content-disposition'
import type { DB } from './db.js'
import { Layout, openRegular } from './storage.js'
import { AppError } from '../shared/errors.js'
import { isUuid, safeBasename } from '../shared/text.js'
import { selectRange } from '../shared/range.js'
import { getRevision } from './repo.js'

const VERIFIED = new Set(['verified', 'encoding', 'ready', 'preview_failed', 'conflict'])

interface Asset { path: string; type: string; etag: string; disposition?: string }

/**
 * Byte-range delivery (RFC 9110 §14): HEAD mirrors GET headers without a body and ignores Range;
 * malformed or multi-range requests get the full 200; unsatisfiable single ranges get 416.
 */
async function serve(req: FastifyRequest, reply: FastifyReply, asset: Asset) {
  let fh
  try { fh = await openRegular(asset.path) } catch { throw new AppError(404, 'not_found', 'The audio file is missing on the server.') }
  let handedOff = false
  try {
    const size = (await fh.stat()).size
    reply.header('Accept-Ranges', 'bytes')
    reply.header('ETag', asset.etag)
    reply.header('Cache-Control', 'private, no-store, no-transform')
    reply.header('Content-Type', asset.type)
    if (asset.disposition) reply.header('Content-Disposition', asset.disposition)
    if (req.method === 'HEAD') {
      reply.header('Content-Length', String(size))
      return reply.code(200).send()
    }
    let range = selectRange(req.headers.range, size)
    const ifRange = req.headers['if-range']
    if (range !== null && ifRange !== undefined && ifRange !== asset.etag) range = null // strong comparison failed
    if (range === 416) {
      reply.header('Content-Range', `bytes */${size}`)
      return reply.code(416).send()
    }
    const start = range ? range.start : 0
    const end = range ? range.end : size - 1
    if (range) {
      reply.code(206)
      reply.header('Content-Range', `bytes ${start}-${end}/${size}`)
    } else reply.code(200)
    reply.header('Content-Length', String(end - start + 1))
    if (size === 0) return reply.send(Buffer.alloc(0))
    const stream = fh.createReadStream({ start, end, autoClose: true })
    handedOff = true
    req.raw.on('close', () => { if (!stream.destroyed) stream.destroy() })
    return reply.send(stream)
  } finally {
    if (!handedOff) await fh.close()
  }
}

export function registerMediaRoutes(app: FastifyInstance, db: DB, layout: Layout): void {
  app.route<{ Params: { id: string } }>({
    method: ['GET', 'HEAD'], url: '/api/revisions/:id/listen', exposeHeadRoute: false,
    handler: async (req, reply) => {
      if (!isUuid(req.params.id)) throw new AppError(404, 'not_found', 'Version not found.')
      const r = getRevision(db, req.params.id)
      if (!r) throw new AppError(404, 'not_found', 'Version not found.')
      if (!(r.phase === 'ready' || r.phase === 'conflict') || !r.recipe || !r.preview_sha256) {
        throw new AppError(409, 'not_eligible', 'The listening copy is not ready yet.', true)
      }
      const recipe = JSON.parse(r.recipe) as { file: string }
      return serve(req, reply, { path: layout.listenFile(r.id, recipe.file), type: 'audio/mp4', etag: `"${r.preview_sha256}"` })
    },
  })
  app.route<{ Params: { id: string } }>({
    method: ['GET', 'HEAD'], url: '/api/revisions/:id/original', exposeHeadRoute: false,
    handler: async (req, reply) => {
      if (!isUuid(req.params.id)) throw new AppError(404, 'not_found', 'Version not found.')
      const r = getRevision(db, req.params.id)
      if (!r) throw new AppError(404, 'not_found', 'Version not found.')
      if (!VERIFIED.has(r.phase)) {
        throw new AppError(409, 'not_eligible', r.phase === 'rejected' ? 'This file was not accepted, so there is nothing to download.' : 'The original is still being checked.', r.phase !== 'rejected')
      }
      return serve(req, reply, {
        path: layout.originalFile(r.id), type: 'audio/wav', etag: `"${r.sha256}"`,
        disposition: contentDisposition(safeBasename(r.source_name), { type: 'attachment' }),
      })
    },
  })
}
