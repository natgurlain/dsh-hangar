/**
 * Status formatting, badge summarization, and slash-command parsing.
 *
 * @module @natgurlain/dsh-hangar/format
 */

import {
  HangarAction,
  ModelLocation,
  ModelState,
  type HangarModelStatus,
  type HangarSnapshot,
  type HangarStatus,
  type LocationBadge,
} from './types.ts'

export const HANGAR_COMMAND_HINT = '[status | up [profile|model] [profile] | down [model] | hold [model] | release [model]]'

export function dotForState(state: ModelState | 'unreachable'): string {
  switch (state) {
    case ModelState.Up: return '🟢'
    case ModelState.Starting: return '🟡'
    case ModelState.Stopping: return '🟠'
    case ModelState.Parked: return '⚫'
    case 'unreachable': return '🔴'
  }
}

export function formatDuration(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds))
  if (clamped < 60) return `${clamped}s`
  const minutes = Math.floor(clamped / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remMin = minutes % 60
  return remMin === 0 ? `${hours}h` : `${hours}h${remMin}m`
}

export function formatBusyTag(inflight: number, waiting: number): string {
  if (inflight <= 0 && waiting <= 0) return ''
  if (waiting <= 0) return `${inflight} active`
  return `${inflight} active + ${waiting}q`
}

export function formatModelBadgeDetail(model: HangarModelStatus): string {
  switch (model.state) {
    case ModelState.Up: {
      if (model.inflight > 0 || model.waiting > 0) {
        const busy = model.waiting > 0 ? `${model.inflight}+${model.waiting}q` : `${model.inflight} req`
        return model.held ? `📌 ${busy}` : busy
      }
      if (model.location === ModelLocation.Remote && model.idleTimeoutSeconds > 0) {
        const idle = formatDuration(model.idleSeconds)
        const limit = formatDuration(model.idleTimeoutSeconds)
        return model.held ? `📌 ${idle}/${limit}` : `${idle}/${limit}`
      }
      if (model.held) return '📌'
      return ''
    }
    case ModelState.Starting: {
      const elapsed = model.startingElapsedSeconds ?? model.uptimeSeconds
      return elapsed > 0 ? formatDuration(elapsed) : '…'
    }
    case ModelState.Stopping:
      return 'stopping'
    case ModelState.Parked:
      return ''
  }
}

function statePriority(state: ModelState): number {
  switch (state) {
    case ModelState.Starting: return 0
    case ModelState.Stopping: return 1
    case ModelState.Up: return 2
    case ModelState.Parked: return 3
  }
}

export function summarizeLocation(
  models: readonly HangarModelStatus[],
  location: ModelLocation,
  preferredModel?: string,
): LocationBadge {
  const label = location === ModelLocation.Gpu ? '3090' : 'G4'
  const scoped = models.filter((model) => model.location === location)
  if (scoped.length === 0) {
    return {
      location,
      label,
      dot: dotForState(ModelState.Parked),
      state: ModelState.Parked,
      model: null,
      profile: null,
      detail: '',
      held: false,
      inflight: 0,
      waiting: 0,
      error: null,
    }
  }

  // Pick the most informative model for this location:
  // active/transitioning states beat parked; within the same state, preferredModel wins.
  const picked = [...scoped].sort((a, b) => {
    const diff = statePriority(a.state) - statePriority(b.state)
    if (diff !== 0) return diff
    if (preferredModel !== undefined) {
      if (a.name === preferredModel && b.name !== preferredModel) return -1
      if (b.name === preferredModel && a.name !== preferredModel) return 1
    }
    return a.name.localeCompare(b.name)
  })[0]!

  return {
    location,
    label,
    dot: dotForState(picked.state),
    state: picked.state,
    model: picked.name,
    profile: picked.profile,
    detail: formatModelBadgeDetail(picked),
    held: picked.held,
    inflight: scoped.reduce((sum, item) => sum + item.inflight, 0),
    waiting: scoped.reduce((sum, item) => sum + item.waiting, 0),
    error: picked.error,
  }
}

export function unreachableBadge(location: ModelLocation): LocationBadge {
  return {
    location,
    label: location === ModelLocation.Gpu ? '3090' : 'G4',
    dot: dotForState('unreachable'),
    state: 'unreachable',
    model: null,
    profile: null,
    detail: 'offline',
    held: false,
    inflight: 0,
    waiting: 0,
    error: null,
  }
}

export function buildSnapshot(
  status: HangarStatus,
  meta: {
    readonly baseUrl: string
    readonly defaultRemoteModel: string
    readonly pollIntervalMs: number
    readonly fetchedAt?: number
  },
): HangarSnapshot {
  return {
    ok: true,
    reachable: true,
    fetchedAt: meta.fetchedAt ?? Date.now(),
    baseUrl: meta.baseUrl,
    defaultRemoteModel: meta.defaultRemoteModel,
    pollIntervalMs: meta.pollIntervalMs,
    draining: status.draining,
    gpu: summarizeLocation(status.models, ModelLocation.Gpu),
    remote: summarizeLocation(status.models, ModelLocation.Remote, meta.defaultRemoteModel),
    models: status.models,
    colabQuota: status.colabQuota,
    error: null,
  }
}

export function buildUnreachableSnapshot(
  error: string,
  meta: {
    readonly baseUrl: string
    readonly defaultRemoteModel: string
    readonly pollIntervalMs: number
    readonly fetchedAt?: number
  },
): HangarSnapshot {
  return {
    ok: true,
    reachable: false,
    fetchedAt: meta.fetchedAt ?? Date.now(),
    baseUrl: meta.baseUrl,
    defaultRemoteModel: meta.defaultRemoteModel,
    pollIntervalMs: meta.pollIntervalMs,
    draining: false,
    gpu: unreachableBadge(ModelLocation.Gpu),
    remote: unreachableBadge(ModelLocation.Remote),
    models: [],
    colabQuota: null,
    error,
  }
}

export function renderStatusReport(status: HangarStatus, baseUrl: string): string {
  const gpu = summarizeLocation(status.models, ModelLocation.Gpu)
  const remote = summarizeLocation(status.models, ModelLocation.Remote)
  const headline = [
    `${gpu.dot} ${gpu.label}${gpu.detail === '' ? '' : ` ${gpu.detail}`}`,
    `${remote.dot} ${remote.label}${remote.detail === '' ? '' : ` ${remote.detail}`}`,
  ].join('   ')

  const lines: string[] = [
    `Hangar (${baseUrl}) — ${headline}`,
  ]

  if (status.draining) {
    lines.push('Warning: Hangar is draining.')
  }

  const gpuModels = status.models.filter((m) => m.location === ModelLocation.Gpu)
  const remoteModels = status.models.filter((m) => m.location === ModelLocation.Remote)

  if (gpuModels.length > 0) {
    lines.push('', 'Local GPU (RTX 3090):')
    for (const model of gpuModels) lines.push(formatModelLine(model))
  }

  if (remoteModels.length > 0) {
    lines.push('', 'Remote (Google Colab G4):')
    for (const model of remoteModels) lines.push(formatModelLine(model))
  }

  if (status.colabQuota !== null) {
    const q = status.colabQuota
    if (q.available && q.balanceCu !== null) {
      const parts = [
        `${q.balanceCu.toFixed(1)} CU left`,
        `${(q.usageRateCuHr ?? 0).toFixed(2)} CU/hr`,
        `today ${q.usedTodayCu.toFixed(2)} CU`,
      ]
      if (q.usedSessionCu > 0) parts.push(`session ${q.usedSessionCu.toFixed(2)} CU`)
      if (q.estHoursLeft !== null) parts.push(`~${q.estHoursLeft.toFixed(1)}h left`)
      parts.push(`VMs: ${q.activeAssignments}`)
      lines.push('', `Colab Quota: ${parts.join(' · ')}`)
    } else if (q.error !== null) {
      lines.push('', `Colab Quota: unavailable (${q.error})`)
    }
  }

  if (status.models.length === 0) {
    lines.push('', 'No visible models reported by Hangar.')
  }

  return lines.join('\n')
}

function formatModelLine(model: HangarModelStatus): string {
  const parts: string[] = [`  ${dotForState(model.state)} ${model.name} — ${model.state}`]
  if (model.routedTo !== null) parts.push(`→ ${model.routedTo}`)
  if (model.profile !== null) parts.push(`profile=${model.profile}`)
  if (model.inflight > 0 || model.waiting > 0) {
    parts.push(formatBusyTag(model.inflight, model.waiting))
  }
  if (model.state === ModelState.Up) {
    if (model.uptimeSeconds > 0) parts.push(`up ${formatDuration(model.uptimeSeconds)}`)
    if (model.idleTimeoutSeconds > 0) {
      parts.push(`idle ${formatDuration(model.idleSeconds)}/${formatDuration(model.idleTimeoutSeconds)}`)
    }
    if (model.held) parts.push('HELD')
  } else if (model.state === ModelState.Starting) {
    const elapsed = model.startingElapsedSeconds ?? model.uptimeSeconds
    if (elapsed > 0) parts.push(`elapsed ${formatDuration(elapsed)}`)
  } else if (model.profiles.length > 0) {
    parts.push(`profiles: ${model.profiles.join(', ')}`)
  }
  if (model.error !== null) parts.push(`ERROR: ${model.error}`)
  return parts.join(' · ')
}

export interface ParsedHangarCommand {
  readonly action: HangarAction
  readonly model?: string
  readonly profile?: string
}

const ACTION_ALIASES: Readonly<Record<string, HangarAction>> = {
  status: HangarAction.Status,
  st: HangarAction.Status,
  up: HangarAction.Up,
  start: HangarAction.Up,
  down: HangarAction.Down,
  stop: HangarAction.Down,
  hold: HangarAction.Hold,
  pin: HangarAction.Hold,
  release: HangarAction.Release,
  unpin: HangarAction.Release,
}

/**
 * Parse `/hangar` command arguments.
 *
 * Examples:
 * - "" / "status" -> status
 * - "up" -> up defaultRemoteModel
 * - "up 1m" -> up defaultRemoteModel with profile "1m" (when arg matches a known profile or has no model match)
 * - "up qwen4-35b-a3b-colab nvfp4-512k" -> up model with profile
 * - "down" / "down qwen4-35b-a3b-colab" -> down
 */
export function parseHangarCommand(
  rawInput: string,
  defaultRemoteModel: string,
  knownModels: readonly HangarModelStatus[] = [],
): ParsedHangarCommand | string {
  const words = rawInput.trim().split(/\s+/u).filter((word) => word !== '')
  if (words.length === 0) return { action: HangarAction.Status }

  const first = words[0]!.toLowerCase()
  const action = ACTION_ALIASES[first]
  if (action === undefined) {
    return `Unknown hangar command "${words[0]}".`
  }

  if (action === HangarAction.Status) {
    return { action }
  }

  const arg1 = words[1]
  const arg2 = words[2]

  if (arg1 === undefined) {
    return { action, model: defaultRemoteModel }
  }

  if (action === HangarAction.Up) {
    if (arg2 !== undefined) {
      return { action, model: arg1, profile: arg2 }
    }
    // Single argument to `up`: determine if it's a profile for the default remote model or an explicit model name.
    const defaultEntry = knownModels.find((m) => m.name === defaultRemoteModel)
    const isKnownModel = knownModels.some((m) => m.name === arg1)
    if (!isKnownModel && (defaultEntry?.profiles.includes(arg1) === true || /^(?:64k|128k|256k|384k|512k|1m|nvfp4-\S+|nothink)$/iu.test(arg1))) {
      return { action, model: defaultRemoteModel, profile: arg1 }
    }
    return { action, model: arg1 }
  }

  return { action, model: arg1 }
}
