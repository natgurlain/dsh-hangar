/**
 * Typed HTTP client for the Hangar API over Tailscale.
 *
 * @module @natgurlain/dsh-hangar/hangar-client
 */

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import {
  DEFAULT_IGNORE_MODELS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  HangarAction,
  ModelLocation,
  ModelState,
  type ColabQuota,
  type HangarControlResult,
  type HangarModelStatus,
  type HangarStatus,
} from './types.ts'

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface HangarClientOptions {
  readonly baseUrl: string
  readonly timeoutMs?: number
  readonly ignoreModels?: readonly string[]
  readonly fetchImpl?: FetchLike
  readonly now?: () => number
}

const VALID_STATES = new Set<string>(Object.values(ModelState))
const VALID_LOCATIONS = new Set<string>(Object.values(ModelLocation))

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function asNumberArray(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item)) : []
}

function asNumberRecord(value: unknown): Record<string, number> {
  const record = asRecord(value)
  if (record === null) return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === 'number' && Number.isFinite(raw)) out[key] = raw
  }
  return out
}

function parseModelState(value: unknown): ModelState {
  return typeof value === 'string' && VALID_STATES.has(value)
    ? value as ModelState
    : ModelState.Parked
}

function parseModelLocation(value: unknown): ModelLocation {
  return typeof value === 'string' && VALID_LOCATIONS.has(value)
    ? value as ModelLocation
    : ModelLocation.Gpu
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/u, '')
}

export class HangarClient {
  private _baseUrl: string
  private readonly timeoutMs: number
  private readonly ignored: ReadonlySet<string>
  private readonly fetchImpl: FetchLike
  private readonly preferIpv4: boolean
  private readonly now: () => number
  /** Tracks first-seen timestamp (ms) for models in `starting` state when Hangar reports `uptime_s == 0`. */
  private readonly startingSince = new Map<string, number>()
  private cachedIpv4: { readonly address: string; readonly expiresAt: number } | undefined

  constructor(options: HangarClientOptions) {
    this._baseUrl = normalizeBaseUrl(options.baseUrl)
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.ignored = new Set(options.ignoreModels ?? DEFAULT_IGNORE_MODELS)
    this.preferIpv4 = options.fetchImpl === undefined
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.now = options.now ?? (() => Date.now())
  }

  get baseUrl(): string {
    return this._baseUrl
  }

  setBaseUrl(baseUrl: string): void {
    const normalized = normalizeBaseUrl(baseUrl)
    if (normalized !== this._baseUrl) {
      this._baseUrl = normalized
      this.cachedIpv4 = undefined
    }
  }

  async status(): Promise<HangarStatus> {
    const response = await this.request('GET', '/hangar/status')
    const raw = await this.readJson(response)
    if (!response.ok) {
      throw new Error(extractErrorMessage(raw, `Hangar status failed with HTTP ${response.status}`))
    }
    return this.parseStatus(raw)
  }

  async up(model: string, profile?: string): Promise<HangarControlResult> {
    const payload = profile !== undefined && profile.trim() !== ''
      ? { model, profile: profile.trim() }
      : { model }
    const result = await this.control(HangarAction.Up, '/hangar/up', payload)
    if (result.ok && !this.startingSince.has(model)) {
      this.startingSince.set(model, this.now())
    }
    return result
  }

  async down(model: string): Promise<HangarControlResult> {
    this.startingSince.delete(model)
    return this.control(HangarAction.Down, '/hangar/down', { model })
  }

  async hold(model: string): Promise<HangarControlResult> {
    return this.control(HangarAction.Hold, '/hangar/hold', { model })
  }

  async release(model: string): Promise<HangarControlResult> {
    return this.control(HangarAction.Release, '/hangar/release', { model })
  }

  async waitUntilUp(
    model: string,
    options: { readonly pollMs?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
  ): Promise<HangarModelStatus> {
    const pollMs = options.pollMs ?? 3_000
    const timeoutMs = options.timeoutMs ?? 600_000
    const deadline = this.now() + timeoutMs

    while (true) {
      if (options.signal?.aborted === true) {
        throw new Error(`Aborted while waiting for ${model} to start`)
      }
      const snapshot = await this.status()
      const entry = snapshot.models.find((item) => item.name === model)
      if (entry === undefined) {
        throw new Error(`Model "${model}" was not found in Hangar status`)
      }
      if (entry.error !== null && entry.error !== '') {
        throw new Error(`Model "${model}" failed to start: ${entry.error}`)
      }
      if (entry.state === ModelState.Up) {
        return entry
      }
      if (entry.state === ModelState.Parked) {
        throw new Error(`Model "${model}" returned to parked state before coming up`)
      }
      if (this.now() >= deadline) {
        throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${model} (state: ${entry.state})`)
      }
      await sleep(pollMs, options.signal)
    }
  }

  private async control(
    action: Exclude<HangarAction, HangarAction.Status>,
    path: string,
    payload: { readonly model: string; readonly profile?: string },
  ): Promise<HangarControlResult> {
    const response = await this.request('POST', path, payload)
    const raw = await this.readJson(response)
    const record = asRecord(raw)
    const state = record?.state !== undefined ? parseModelState(record.state) : undefined

    if (!response.ok) {
      const message = extractErrorMessage(raw, `Hangar ${action} failed with HTTP ${response.status}`)
      return {
        ok: false,
        status: response.status,
        action,
        model: payload.model,
        ...(payload.profile === undefined ? {} : { profile: payload.profile }),
        ...(state === undefined ? {} : { state }),
        message,
      }
    }

    const defaultMessage = buildActionSuccessMessage(action, payload.model, payload.profile, state)
    const detail = typeof record?.message === 'string' && record.message !== ''
      ? record.message
      : defaultMessage

    return {
      ok: true,
      status: response.status,
      action,
      model: payload.model,
      ...(payload.profile === undefined ? {} : { profile: payload.profile }),
      ...(state === undefined ? {} : { state }),
      message: detail,
    }
  }

  private async resolveRequestUrl(path: string): Promise<string> {
    const raw = `${this.baseUrl}${path}`
    if (!this.preferIpv4) return raw
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      return raw
    }
    if (parsed.protocol !== 'http:' || isIP(parsed.hostname) !== 0) return raw
    const nowMs = this.now()
    if (this.cachedIpv4 !== undefined && this.cachedIpv4.expiresAt > nowMs) {
      parsed.hostname = this.cachedIpv4.address
      return parsed.toString()
    }
    try {
      const { address } = await lookup(parsed.hostname, { family: 4 })
      this.cachedIpv4 = { address, expiresAt: nowMs + 300_000 }
      parsed.hostname = address
      return parsed.toString()
    } catch {
      return raw
    }
  }

  private async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    const url = await this.resolveRequestUrl(path)
    const init: RequestInit = {
      method,
      headers: body === undefined
        ? { accept: 'application/json' }
        : { accept: 'application/json', 'content-type': 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }
    return this.fetchImpl(url, init)
  }

  private async readJson(response: Response): Promise<unknown> {
    const text = await response.text()
    if (text.trim() === '') return null
    try {
      return JSON.parse(text) as unknown
    } catch {
      return { error: text.slice(0, 300) }
    }
  }

  private parseStatus(raw: unknown): HangarStatus {
    const root = asRecord(raw)
    if (root === null) {
      throw new Error('Hangar returned an invalid JSON payload')
    }
    const rawModels = asRecord(root.models) ?? {}
    const nowMs = this.now()
    const models: HangarModelStatus[] = []

    for (const [name, entryRaw] of Object.entries(rawModels)) {
      if (this.ignored.has(name)) continue
      const entry = asRecord(entryRaw)
      if (entry === null) continue
      const state = parseModelState(entry.state)
      const uptimeSeconds = asNumber(entry.uptime_s)

      let startingElapsedSeconds: number | undefined
      if (state === ModelState.Starting) {
        if (!this.startingSince.has(name)) {
          this.startingSince.set(name, nowMs)
        }
        const tracked = Math.max(0, Math.floor((nowMs - (this.startingSince.get(name) ?? nowMs)) / 1000))
        startingElapsedSeconds = uptimeSeconds > 0 ? uptimeSeconds : tracked
      } else {
        this.startingSince.delete(name)
      }

      models.push({
        name,
        state,
        location: parseModelLocation(entry.location),
        gpus: asNumberArray(entry.gpus),
        profile: typeof entry.profile === 'string' && entry.profile !== '' ? entry.profile : null,
        profiles: asStringArray(entry.profiles),
        inflight: asNumber(entry.inflight),
        waiting: asNumber(entry.waiting),
        held: entry.held === true,
        uptimeSeconds,
        idleSeconds: asNumber(entry.idle_s),
        idleTimeoutSeconds: asNumber(entry.idle_timeout_s),
        maxUptimeSeconds: asNumber(entry.max_uptime_s),
        autoStart: entry.auto_start === true,
        preferWhenUp: typeof entry.prefer_when_up === 'string' && entry.prefer_when_up !== '' ? entry.prefer_when_up : null,
        routedTo: typeof entry.routed_to === 'string' && entry.routed_to !== '' ? entry.routed_to : null,
        error: typeof entry.error === 'string' && entry.error !== '' ? entry.error : null,
        ...(startingElapsedSeconds === undefined ? {} : { startingElapsedSeconds }),
      })
    }

    // Sort: remote models after local GPU models; within each group, active states first, then alphabetically.
    models.sort((a, b) => {
      if (a.location !== b.location) return a.location === ModelLocation.Gpu ? -1 : 1
      const rankDiff = stateRank(a.state) - stateRank(b.state)
      if (rankDiff !== 0) return rankDiff
      return a.name.localeCompare(b.name)
    })

    return {
      up: asStringArray(root.up).filter((name) => !this.ignored.has(name)),
      held: asStringArray(root.held).filter((name) => !this.ignored.has(name)),
      draining: root.draining === true,
      uptimeSeconds: asNumber(root.uptime_s),
      inflight: asNumberRecord(root.inflight),
      queues: asNumberRecord(root.queues),
      models,
      colabQuota: parseColabQuota(root.colab_quota),
    }
  }
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseColabQuota(raw: unknown): ColabQuota | null {
  const record = asRecord(raw)
  if (record === null) return null
  return {
    available: record.available === true,
    balanceCu: asNullableNumber(record.balance_cu),
    usageRateCuHr: asNullableNumber(record.usage_rate_cu_hr),
    activeAssignments: asNumber(record.active_assignments),
    usedTodayCu: asNumber(record.used_today_cu),
    usedSessionCu: asNumber(record.used_session_cu),
    estHoursLeft: asNullableNumber(record.est_hours_left),
    updatedAt: asNullableNumber(record.updated_at),
    error: typeof record.error === 'string' && record.error !== '' ? record.error : null,
  }
}

function stateRank(state: ModelState): number {
  switch (state) {
    case ModelState.Up: return 0
    case ModelState.Starting: return 1
    case ModelState.Stopping: return 2
    case ModelState.Parked: return 3
  }
}

function extractErrorMessage(raw: unknown, fallback: string): string {
  const record = asRecord(raw)
  if (record === null) return fallback
  if (typeof record.error === 'string' && record.error !== '') return record.error
  if (typeof record.detail === 'string' && record.detail !== '') return record.detail
  if (typeof record.message === 'string' && record.message !== '') return record.message
  return fallback
}

function buildActionSuccessMessage(
  action: Exclude<HangarAction, HangarAction.Status>,
  model: string,
  profile: string | undefined,
  state: ModelState | undefined,
): string {
  const suffix = profile === undefined ? '' : ` (profile: ${profile})`
  const stateNote = state === undefined ? '' : ` [${state}]`
  switch (action) {
    case HangarAction.Up:
      return `Requested start for ${model}${suffix}${stateNote}`
    case HangarAction.Down:
      return `Requested stop for ${model}${stateNote}`
    case HangarAction.Hold:
      return `Pinned ${model} (idle auto-stop disabled)`
    case HangarAction.Release:
      return `Released hold on ${model} (idle auto-stop active)`
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
