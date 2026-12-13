/**
 * Persistent user settings for `@natgurlain/dsh-hangar` stored in
 * `~/.dsh/hangar/settings.json` (or `$DSH_HOME/hangar/settings.json`).
 *
 * Allows changing the Hangar URL directly from the Settings -> Hangar UI
 * without hand-editing `cordis.patch.yml` or restarting DSH.
 *
 * @module @natgurlain/dsh-hangar/settings
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { normalizeBaseUrl } from './hangar-client.ts'

export interface PersistedSettings {
  readonly baseUrl?: string
}

export function defaultSettingsPath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'hangar', 'settings.json')
}

export function validateBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = normalizeBaseUrl(raw)
  if (normalized === '') return null
  try {
    const parsed = new URL(normalized)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.hostname === '') return null
    return normalized
  } catch {
    return null
  }
}

export async function loadSettings(filePath: string = defaultSettingsPath()): Promise<PersistedSettings> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const record = parsed as Record<string, unknown>
    const baseUrl = validateBaseUrl(record.baseUrl)
    return baseUrl === null ? {} : { baseUrl }
  } catch {
    return {}
  }
}

export async function saveSettings(
  settings: PersistedSettings,
  filePath: string = defaultSettingsPath(),
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  await rename(tmp, filePath)
}
