/**
 * Authenticated `/api/hangar.*` routes mounted on DSH's host connection.
 *
 * The browser client (`src/client.js`) talks exclusively to these routes so
 * requests never hit CORS/mixed-content issues and share the plugin's config.
 *
 * @module @natgurlain/dsh-hangar/api
 */

import { buildSnapshot, buildUnreachableSnapshot } from './format.ts'
import type { HangarClient } from './hangar-client.ts'
import { validateBaseUrl } from './settings.ts'
import { HangarAction, type HangarControlResult, type HangarSnapshot } from './types.ts'

export const STATUS_API_PATH = '/api/hangar.status'
export const CONTROL_API_PATH = '/api/hangar.control'
export const CONFIG_API_PATH = '/api/hangar.config'

export interface FetchRegistry {
  register(route: {
    readonly path: string
    readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
    readonly requestBody: 'buffered' | 'streaming'
    readonly fetch: (request: Request) => Promise<Response>
  }): () => unknown
}

export interface ApiMeta {
  readonly defaultRemoteModel: string
  readonly pollIntervalMs: number
}

const CONTROL_ACTIONS = new Set<string>([
  HangarAction.Up,
  HangarAction.Down,
  HangarAction.Hold,
  HangarAction.Release,
])

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

function isJsonRequest(request: Request): boolean {
  return /^application\/json\b/iu.test(request.headers.get('content-type') ?? '')
}

export async function fetchSnapshot(client: HangarClient, meta: ApiMeta): Promise<HangarSnapshot> {
  const metaWithUrl = {
    baseUrl: client.baseUrl,
    defaultRemoteModel: meta.defaultRemoteModel,
    pollIntervalMs: meta.pollIntervalMs,
  }
  try {
    const status = await client.status()
    return buildSnapshot(status, metaWithUrl)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return buildUnreachableSnapshot(message, metaWithUrl)
  }
}

export async function handleStatusRequest(
  request: Request,
  client: HangarClient,
  meta: ApiMeta,
): Promise<Response> {
  if (request.method === 'POST' && request.headers.get('content-type') !== null && !isJsonRequest(request)) {
    return json({ ok: false, error: 'unsupported-media-type' }, 415)
  }
  const snapshot = await fetchSnapshot(client, meta)
  return json(snapshot)
}

export async function handleControlRequest(
  request: Request,
  client: HangarClient,
  meta: ApiMeta,
): Promise<Response> {
  if (!isJsonRequest(request)) {
    return json({ ok: false, error: 'unsupported-media-type' }, 415)
  }

  let body: { action?: unknown; model?: unknown; profile?: unknown } | null
  try {
    body = await request.json() as { action?: unknown; model?: unknown; profile?: unknown } | null
  } catch {
    return json({ ok: false, error: 'invalid-json' }, 400)
  }

  const rawAction = typeof body?.action === 'string' ? body.action.trim().toLowerCase() : ''
  if (!CONTROL_ACTIONS.has(rawAction)) {
    return json({ ok: false, error: 'invalid-action', message: `Unsupported action "${rawAction}".` }, 400)
  }

  const model = typeof body?.model === 'string' && body.model.trim() !== ''
    ? body.model.trim()
    : meta.defaultRemoteModel
  const profile = typeof body?.profile === 'string' && body.profile.trim() !== ''
    ? body.profile.trim()
    : undefined

  let result: HangarControlResult
  try {
    switch (rawAction as Exclude<HangarAction, HangarAction.Status>) {
      case HangarAction.Up:
        result = await client.up(model, profile)
        break
      case HangarAction.Down:
        result = await client.down(model)
        break
      case HangarAction.Hold:
        result = await client.hold(model)
        break
      case HangarAction.Release:
        result = await client.release(model)
        break
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return json({ ok: false, error: 'request-failed', message }, 502)
  }

  const snapshot = await fetchSnapshot(client, meta)
  return json({
    ok: result.ok,
    result,
    snapshot,
    ...(result.ok ? {} : { error: 'hangar-error', message: result.message }),
  }, result.ok ? 200 : 502)
}

export async function handleConfigRequest(
  request: Request,
  client: HangarClient,
  meta: ApiMeta,
  onSaveBaseUrl: (baseUrl: string) => Promise<void>,
): Promise<Response> {
  if (!isJsonRequest(request)) {
    return json({ ok: false, error: 'unsupported-media-type' }, 415)
  }

  let body: { baseUrl?: unknown } | null
  try {
    body = await request.json() as { baseUrl?: unknown } | null
  } catch {
    return json({ ok: false, error: 'invalid-json' }, 400)
  }

  const validUrl = validateBaseUrl(body?.baseUrl)
  if (validUrl === null) {
    return json({ ok: false, error: 'invalid-url', message: 'Enter a valid http:// or https:// Hangar URL.' }, 400)
  }

  try {
    client.setBaseUrl(validUrl)
    await onSaveBaseUrl(validUrl)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return json({ ok: false, error: 'save-failed', message }, 500)
  }

  const snapshot = await fetchSnapshot(client, meta)
  return json({ ok: true, baseUrl: validUrl, snapshot })
}
