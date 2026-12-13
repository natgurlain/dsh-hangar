/**
 * Domain enums and contracts for the Hangar HTTP API and DSH bridge.
 *
 * @module @natgurlain/dsh-hangar/types
 */

export enum ModelState {
  Up = 'up',
  Starting = 'starting',
  Stopping = 'stopping',
  Parked = 'parked',
}

export enum ModelLocation {
  Gpu = 'gpu',
  Remote = 'remote',
}

export enum HangarAction {
  Status = 'status',
  Up = 'up',
  Down = 'down',
  Hold = 'hold',
  Release = 'release',
}

export interface HangarModelStatus {
  readonly name: string
  readonly state: ModelState
  readonly location: ModelLocation
  readonly gpus: readonly number[]
  readonly profile: string | null
  readonly profiles: readonly string[]
  readonly inflight: number
  readonly waiting: number
  readonly held: boolean
  readonly uptimeSeconds: number
  readonly idleSeconds: number
  readonly idleTimeoutSeconds: number
  readonly maxUptimeSeconds: number
  readonly autoStart: boolean
  readonly preferWhenUp: string | null
  readonly routedTo: string | null
  readonly error: string | null
  /** Elapsed seconds since `starting` was first observed (uses `uptimeSeconds` when > 0). */
  readonly startingElapsedSeconds?: number
}

export interface ColabQuota {
  readonly available: boolean
  readonly balanceCu: number | null
  readonly usageRateCuHr: number | null
  readonly activeAssignments: number
  readonly usedTodayCu: number
  readonly usedSessionCu: number
  readonly estHoursLeft: number | null
  readonly updatedAt: number | null
  readonly error: string | null
}

export interface HangarStatus {
  readonly up: readonly string[]
  readonly held: readonly string[]
  readonly draining: boolean
  readonly uptimeSeconds: number
  readonly inflight: Readonly<Record<string, number>>
  readonly queues: Readonly<Record<string, number>>
  readonly models: readonly HangarModelStatus[]
  readonly colabQuota: ColabQuota | null
}

export interface HangarControlResult {
  readonly ok: boolean
  readonly status: number
  readonly action: Exclude<HangarAction, HangarAction.Status>
  readonly model: string
  readonly profile?: string
  readonly state?: ModelState
  readonly message: string
}

export interface LocationBadge {
  readonly location: ModelLocation
  readonly label: string
  readonly dot: string
  readonly state: ModelState | 'unreachable'
  readonly model: string | null
  readonly profile: string | null
  readonly detail: string
  readonly held: boolean
  readonly inflight: number
  readonly waiting: number
  readonly error: string | null
}

export interface HangarSnapshot {
  readonly ok: true
  readonly reachable: boolean
  readonly fetchedAt: number
  readonly baseUrl: string
  readonly defaultRemoteModel: string
  readonly pollIntervalMs: number
  readonly draining: boolean
  readonly gpu: LocationBadge
  readonly remote: LocationBadge
  readonly models: readonly HangarModelStatus[]
  readonly colabQuota: ColabQuota | null
  readonly error: string | null
}

export const DEFAULT_BASE_URL = 'http://127.0.0.1:18081'
export const DEFAULT_POLL_INTERVAL_MS = 7_000
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000
export const DEFAULT_REMOTE_MODEL = 'qwen4-35b-a3b-colab'
export const DEFAULT_IGNORE_MODELS: readonly string[] = ['glm-5.3-flash-colab']
