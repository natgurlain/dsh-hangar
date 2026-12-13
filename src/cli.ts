#!/usr/bin/env node
/**
 * Terminal CLI for `@natgurlain/dsh-hangar`.
 *
 * Usage:
 *   dsh-hangar [status]
 *   dsh-hangar up [profile | model] [profile]
 *   dsh-hangar down [model]
 *   dsh-hangar hold [model]
 *   dsh-hangar release [model]
 *
 * Environment overrides:
 *   HANGAR_URL          (default: http://127.0.0.1:18081)
 *   HANGAR_REMOTE_MODEL (default: qwen4-35b-a3b-colab)
 */

import { HANGAR_COMMAND_HINT, parseHangarCommand, renderStatusReport } from './format.ts'
import { HangarClient } from './hangar-client.ts'
import { DEFAULT_BASE_URL, DEFAULT_IGNORE_MODELS, DEFAULT_REMOTE_MODEL, HangarAction } from './types.ts'

async function main(): Promise<void> {
  const baseUrl = process.env.HANGAR_URL?.trim() || DEFAULT_BASE_URL
  const defaultRemoteModel = process.env.HANGAR_REMOTE_MODEL?.trim() || DEFAULT_REMOTE_MODEL
  const client = new HangarClient({ baseUrl, ignoreModels: DEFAULT_IGNORE_MODELS })

  const args = process.argv.slice(2)
  if (args.includes('-h') || args.includes('--help')) {
    console.log(`Usage: dsh-hangar ${HANGAR_COMMAND_HINT}`)
    return
  }

  const raw = args.join(' ')
  const current = await client.status().catch(() => undefined)
  const parsed = parseHangarCommand(raw, defaultRemoteModel, current?.models ?? [])
  if (typeof parsed === 'string') {
    console.error(`${parsed}\nUsage: dsh-hangar ${HANGAR_COMMAND_HINT}`)
    process.exitCode = 1
    return
  }

  if (parsed.action === HangarAction.Status) {
    const status = current ?? await client.status()
    console.log(renderStatusReport(status, client.baseUrl))
    return
  }

  const model = parsed.model ?? defaultRemoteModel
  let result
  switch (parsed.action) {
    case HangarAction.Up:
      result = await client.up(model, parsed.profile)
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

  console.log(result.message)
  if (!result.ok) process.exitCode = 1
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
