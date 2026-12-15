import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import fastifyStatic from '@fastify/static'
import type { Config } from '../config.js'
import { toErrorBody } from '../errors.js'
import { ApiError } from '../errors.js'

/**
 * Serve the built SPA (apps/web/dist) with an index.html fallback for client
 * routes. API and auth prefixes never fall back to HTML: unknown API paths get
 * the JSON error contract.
 */
export interface StaticServing {
  enabled: boolean
  root: string | null
}

/** Resolve the web build directory from WEB_DIST or the monorepo default. */
export function resolveWebDist(config: Config): string | null {
  const candidates: string[] = []
  if (config.webDist) candidates.push(resolve(config.webDist))

  // src/plugins/static.ts and dist/plugins/static.js are both one level below
  // the package root, so `../../` is apps/api/ in dev and in the build.
  try {
    const packageRoot = fileURLToPath(new URL('../../', import.meta.url))
    candidates.push(resolve(packageRoot, '../web/dist'))
  } catch {
    // ignore: the explicit WEB_DIST candidate may still exist
  }

  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'index.html'))) return candidate
  }
  return null
}

export async function registerStaticServing(
  app: FastifyInstance,
  config: Config,
): Promise<StaticServing> {
  const root = resolveWebDist(config)

  app.setNotFoundHandler(async (request: FastifyRequest, reply: FastifyReply) => {
    const pathname = (request.raw.url ?? request.url).split('?')[0] ?? '/'
    const isRead = request.method === 'GET' || request.method === 'HEAD'
    const isApiPath =
      pathname.startsWith('/api') ||
      pathname.startsWith('/auth') ||
      pathname.startsWith('/.well-known')
    const lastSegment = pathname.split('/').pop() ?? ''
    // SPA repository/blob/settings/user/admin routes may end in a dotted file
    // name (e.g. /repos/o/r/blob/main/src/App.tsx). Those are client routes,
    // not static assets; only unknown dotted paths outside the app stay JSON.
    const isSpaAppPath =
      pathname === '/' ||
      pathname.startsWith('/repos/') ||
      pathname.startsWith('/users/') ||
      pathname.startsWith('/settings/') ||
      pathname.startsWith('/admin/') ||
      pathname.startsWith('/dashboard')
    const looksLikeAsset = lastSegment.includes('.') && !isSpaAppPath

    if (!root || !isRead || isApiPath || looksLikeAsset) {
      return sendJsonNotFound(reply)
    }

    reply.type('text/html; charset=utf-8')
    reply.header('cache-control', 'no-cache')
    return reply.sendFile('index.html')
  })

  if (!root) {
    app.log.warn(
      'Web build not found (WEB_DIST unset and apps/web/dist missing); serving the API only.',
    )
    return { enabled: false, root: null }
  }

  await app.register(fastifyStatic, {
    root,
    prefix: '/',
    index: ['index.html'],
    wildcard: true,
    cacheControl: false,
    dotfiles: 'deny',
  })

  app.addHook('onSend', async (request, reply, payload) => {
    const pathname = (request.raw.url ?? request.url).split('?')[0] ?? '/'
    if (reply.statusCode !== 200) return payload
    if (pathname.startsWith('/assets/')) {
      // Vite emits content-hashed asset filenames.
      reply.header('cache-control', 'public, max-age=31536000, immutable')
    } else if (pathname === '/' || pathname.endsWith('.html')) {
      reply.header('cache-control', 'no-cache')
    }
    return payload
  })

  app.log.info({ webDist: root }, 'Serving ForgeLite web build')
  return { enabled: true, root }
}

function sendJsonNotFound(reply: FastifyReply): FastifyReply {
  const error = new ApiError(404, 'not_found', 'The requested resource was not found.')
  return reply.code(404).type('application/json; charset=utf-8').send(toErrorBody(error))
}
