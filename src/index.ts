/**
 * `@natgurlain/dsh-hangar`: Hangar GPU & Google Colab G4 monitor and controls
 * for DeepSeek Harness.
 *
 * - Always-visible GPU + Colab G4 status dots in the DSH sidebar footer + Settings panel.
 * - `/hangar` slash command for status, start, stop, hold, and release.
 * - `hangar_status` (read-only) and `hangar_control` agent tools.
 *
 * @module @natgurlain/dsh-hangar
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  CONFIG_API_PATH,
  CONTROL_API_PATH,
  handleConfigRequest,
  handleControlRequest,
  handleStatusRequest,
  STATUS_API_PATH,
  type FetchRegistry,
} from './api.ts'
import {
  HANGAR_COMMAND_HINT,
  parseHangarCommand,
  renderStatusReport,
} from './format.ts'
import { HangarClient } from './hangar-client.ts'
import { defaultSettingsPath, loadSettings, saveSettings } from './settings.ts'
import {
  DEFAULT_BASE_URL,
  DEFAULT_IGNORE_MODELS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_REMOTE_MODEL,
  DEFAULT_REQUEST_TIMEOUT_MS,
  HangarAction,
  type HangarControlResult,
} from './types.ts'

export * from './types.ts'
export { HangarClient, normalizeBaseUrl, type FetchLike, type HangarClientOptions } from './hangar-client.ts'
export {
  buildSnapshot,
  buildUnreachableSnapshot,
  dotForState,
  formatBusyTag,
  formatDuration,
  formatModelBadgeDetail,
  HANGAR_COMMAND_HINT,
  parseHangarCommand,
  renderStatusReport,
  summarizeLocation,
  unreachableBadge,
  type ParsedHangarCommand,
} from './format.ts'
export {
  CONFIG_API_PATH,
  CONTROL_API_PATH,
  fetchSnapshot,
  handleConfigRequest,
  handleControlRequest,
  handleStatusRequest,
  STATUS_API_PATH,
  type ApiMeta,
  type FetchRegistry,
} from './api.ts'
export { defaultSettingsPath, loadSettings, saveSettings, validateBaseUrl, type PersistedSettings } from './settings.ts'

export const name = 'hangar'
export const inject = ['tools']

export interface Config {
  baseUrl?: string
  pollIntervalMs?: number
  requestTimeoutMs?: number
  defaultRemoteModel?: string
  ignoreModels?: string[]
}

export interface ResolvedConfig {
  baseUrl: string
  pollIntervalMs: number
  requestTimeoutMs: number
  defaultRemoteModel: string
  ignoreModels: string[]
}

export const Config: z<Config, ResolvedConfig> = z.object({
  baseUrl: z.string()
    .default(DEFAULT_BASE_URL)
    .description('Hangar HTTP base URL, e.g. http://127.0.0.1:18081 or http://gpu-host:18081.'),
  pollIntervalMs: z.number()
    .min(2_000)
    .max(60_000)
    .default(DEFAULT_POLL_INTERVAL_MS)
    .description('How often the UI polls /hangar/status in milliseconds (default 7000).'),
  requestTimeoutMs: z.number()
    .min(1_000)
    .max(60_000)
    .default(DEFAULT_REQUEST_TIMEOUT_MS)
    .description('HTTP request timeout to Hangar in milliseconds (default 10000).'),
  defaultRemoteModel: z.string()
    .default(DEFAULT_REMOTE_MODEL)
    .description('Default Colab G4 model targeted when no model is specified.'),
  ignoreModels: z.array(z.string())
    .default([...DEFAULT_IGNORE_MODELS])
    .description('Model names to hide from status dots and controls (e.g. glm-5.3-flash-colab).'),
}) as unknown as z<Config, ResolvedConfig>

type CommandResult = { kind: 'success' | 'error'; text: string }

interface CommandRegistryLike {
  register(definition: {
    name: string
    description: string
    input?: { hint: string }
    handler: (invocation: { rawInput: string }) => Promise<CommandResult>
  }): () => void
}

const TEXT_OUTPUT = {
  schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: (value as { text: string }).text }],
} as const

const CONTROL_ACTION_VALUES = [
  HangarAction.Up,
  HangarAction.Down,
  HangarAction.Hold,
  HangarAction.Release,
] as const

async function runControlAction(
  client: HangarClient,
  action: Exclude<HangarAction, HangarAction.Status>,
  model: string,
  profile?: string,
): Promise<HangarControlResult> {
  switch (action) {
    case HangarAction.Up:
      return client.up(model, profile)
    case HangarAction.Down:
      return client.down(model)
    case HangarAction.Hold:
      return client.hold(model)
    case HangarAction.Release:
      return client.release(model)
  }
}

export function apply(ctx: Context, config: ResolvedConfig): void {
  const settingsFile = defaultSettingsPath()
  const client = new HangarClient({
    baseUrl: config.baseUrl,
    timeoutMs: config.requestTimeoutMs,
    ignoreModels: config.ignoreModels,
  })
  // Load any user-saved URL from ~/.dsh/hangar/settings.json without blocking plugin startup.
  const settingsReady = loadSettings(settingsFile).then((saved) => {
    if (saved.baseUrl !== undefined) {
      client.setBaseUrl(saved.baseUrl)
    }
  }).catch(() => undefined)

  const apiMeta = {
    defaultRemoteModel: config.defaultRemoteModel,
    pollIntervalMs: config.pollIntervalMs,
  }

  const mountRoutes = (connection: { fetch?: FetchRegistry } | undefined): (() => void) => {
    const registry = connection?.fetch
    if (typeof registry?.register !== 'function') return () => undefined

    const disposeStatus = registry.register({
      path: STATUS_API_PATH,
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        await settingsReady
        return handleStatusRequest(request, client, apiMeta)
      },
    })
    const disposeControl = registry.register({
      path: CONTROL_API_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        await settingsReady
        return handleControlRequest(request, client, apiMeta)
      },
    })
    const disposeConfig = registry.register({
      path: CONFIG_API_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        await settingsReady
        return handleConfigRequest(request, client, apiMeta, async (baseUrl) => {
          await saveSettings({ baseUrl }, settingsFile)
        })
      },
    })
    return () => {
      disposeStatus()
      disposeControl()
      disposeConfig()
    }
  }

  const withInject = ctx as unknown as { inject?: (deps: string[], callback: (inner: Context) => void) => unknown }
  if (typeof withInject.inject === 'function') {
    withInject.inject(['connection'], (inner) => {
      inner.effect(
        () => mountRoutes(inner.get('connection' as never) as { fetch?: FetchRegistry } | undefined),
        'hangar: /api/hangar.* routes',
      )
    })
  } else {
    ctx.effect(
      () => mountRoutes(ctx.get('connection' as never) as { fetch?: FetchRegistry } | undefined),
      'hangar: /api/hangar.* routes',
    )
  }

  const commands = ctx.get('commands' as never) as CommandRegistryLike | undefined
  if (typeof commands?.register === 'function') {
    ctx.effect(() => commands.register({
      name: 'hangar',
      description: 'Check Hangar GPU / Colab G4 status or start, stop, hold, and release models',
      input: { hint: HANGAR_COMMAND_HINT },
      handler: async (invocation) => {
        try {
          await settingsReady
          const current = await client.status().catch(() => undefined)
          const parsed = parseHangarCommand(invocation.rawInput, config.defaultRemoteModel, current?.models ?? [])
          if (typeof parsed === 'string') {
            return { kind: 'error', text: `${parsed} Usage: /hangar ${HANGAR_COMMAND_HINT}` }
          }
          if (parsed.action === HangarAction.Status) {
            const status = current ?? await client.status()
            return { kind: 'success', text: renderStatusReport(status, client.baseUrl) }
          }
          const model = parsed.model ?? config.defaultRemoteModel
          const result = await runControlAction(client, parsed.action, model, parsed.profile)
          return { kind: result.ok ? 'success' : 'error', text: result.message }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'hangar: /hangar command')
  }

  const statusTool: ToolDefinition = defineTool({
    name: 'hangar_status',
    description: 'Check live GPU (local RTX 3090) and Google Colab G4 model status from Hangar, including state (up/starting/stopping/parked), active profile, available profiles, inflight/queued counts, idle countdown, and held flag. Read-only.',
    parameters: {},
    timeoutMs: 20_000,
    output: TEXT_OUTPUT,
    execute: async () => {
      await settingsReady
      const status = await client.status()
      return { text: renderStatusReport(status, client.baseUrl) }
    },
  })

  const controlTool: ToolDefinition = defineTool({
    name: 'hangar_control',
    description: 'Start (up), stop (down), hold (pin from 30-min idle auto-stop), or release a Hangar model such as Google Colab G4 (default: qwen4-35b-a3b-colab). Stopping Colab stops billing.',
    parameters: {
      action: {
        type: 'string',
        enum: [...CONTROL_ACTION_VALUES],
        required: true,
        description: 'Action to run: up, down, hold, or release.',
      },
      model: {
        type: 'string',
        description: `Model name (defaults to "${config.defaultRemoteModel}").`,
      },
      profile: {
        type: 'string',
        description: 'Optional profile when action is "up" (e.g. 512k, 1m, nvfp4-512k).',
      },
      wait: {
        type: 'boolean',
        description: 'When action is "up", wait until the model reaches state "up" (or fails). Defaults to false.',
      },
    },
    timeoutMs: 610_000,
    output: TEXT_OUTPUT,
    execute: async (args) => {
      await settingsReady
      const input = args as { action: Exclude<HangarAction, HangarAction.Status>; model?: string; profile?: string; wait?: boolean }
      const model = input.model !== undefined && input.model.trim() !== ''
        ? input.model.trim()
        : config.defaultRemoteModel
      const profile = input.profile !== undefined && input.profile.trim() !== ''
        ? input.profile.trim()
        : undefined
      const result = await runControlAction(client, input.action, model, profile)
      if (!result.ok) {
        throw new Error(result.message)
      }
      if (input.action === HangarAction.Up && input.wait === true) {
        const upModel = await client.waitUntilUp(model)
        const profileTag = upModel.profile === null ? '' : ` (profile=${upModel.profile})`
        return { text: `🟢 ${upModel.name} is up${profileTag}.` }
      }
      return { text: result.message }
    },
  })

  ctx.effect(() => ctx.tools.register(statusTool), 'hangar: hangar_status tool')
  ctx.effect(() => ctx.tools.register(controlTool), 'hangar: hangar_control tool')
}
