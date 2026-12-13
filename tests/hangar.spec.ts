import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BASE_URL,
  DEFAULT_REMOTE_MODEL,
  HangarAction,
  HangarClient,
  ModelLocation,
  ModelState,
  buildSnapshot,
  dotForState,
  formatDuration,
  formatModelBadgeDetail,
  handleConfigRequest,
  handleControlRequest,
  handleStatusRequest,
  parseHangarCommand,
  renderStatusReport,
  summarizeLocation,
  validateBaseUrl,
  type FetchLike,
} from '../src/index.ts'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const SAMPLE_HANGAR_PAYLOAD = {
  up: ['qwen4-35b-a3b'],
  inflight: {},
  queues: {},
  draining: false,
  uptime_s: 120,
  held: [],
  models: {
    'qwen4-35b-a3b': {
      state: 'up',
      location: 'gpu',
      gpus: [0],
      profile: '512k',
      profiles: ['256k', '512k', '1m'],
      inflight: 0,
      waiting: 0,
      held: false,
      uptime_s: 3600,
      idle_s: 600,
      idle_timeout_s: 0,
      max_uptime_s: 0,
      auto_start: true,
      error: null,
    },
    'qwen4-35b-a3b-colab': {
      state: 'parked',
      location: 'remote',
      gpus: [],
      profile: null,
      profiles: ['512k', '1m', 'nvfp4-512k'],
      inflight: 0,
      waiting: 0,
      held: false,
      uptime_s: 0,
      idle_s: 0,
      idle_timeout_s: 1800,
      max_uptime_s: 21600,
      auto_start: false,
      error: null,
    },
    'glm-5.3-flash-colab': {
      state: 'parked',
      location: 'remote',
      gpus: [],
      profile: null,
      profiles: ['3.05', '2.51'],
      inflight: 0,
      waiting: 0,
      held: false,
      uptime_s: 0,
      idle_s: 0,
      idle_timeout_s: 1800,
      max_uptime_s: 21600,
      auto_start: false,
      error: null,
    },
  },
}

describe('HangarClient', () => {
  it('parses status and filters out ignored GLM model by default', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse(SAMPLE_HANGAR_PAYLOAD)
    const client = new HangarClient({ baseUrl: DEFAULT_BASE_URL, fetchImpl })

    const status = await client.status()
    expect(status.models.map((m) => m.name)).toEqual([
      'qwen4-35b-a3b',
      'qwen4-35b-a3b-colab',
    ])
    expect(status.models[0]?.state).toBe(ModelState.Up)
    expect(status.models[0]?.location).toBe(ModelLocation.Gpu)
    expect(status.models[1]?.state).toBe(ModelState.Parked)
    expect(status.models[1]?.location).toBe(ModelLocation.Remote)
    expect(status.colabQuota).toBeNull()
  })

  it('parses colab_quota and routed_to metadata into status and report', async () => {
    const fetchImpl: FetchLike = async () => jsonResponse({
      ...SAMPLE_HANGAR_PAYLOAD,
      models: {
        ...SAMPLE_HANGAR_PAYLOAD.models,
        'qwen4-35b-a3b': {
          ...SAMPLE_HANGAR_PAYLOAD.models['qwen4-35b-a3b'],
          prefer_when_up: 'qwen4-35b-a3b-colab',
          routed_to: 'qwen4-35b-a3b-colab',
        },
      },
      colab_quota: {
        available: true,
        balance_cu: 2495.5,
        usage_rate_cu_hr: 10.05,
        active_assignments: 1,
        used_today_cu: 4.5,
        used_session_cu: 4.5,
        est_hours_left: 248.3,
        updated_at: 1797167778,
        error: null,
      },
    })
    const client = new HangarClient({ baseUrl: DEFAULT_BASE_URL, fetchImpl })
    const status = await client.status()
    expect(status.models[0]?.routedTo).toBe('qwen4-35b-a3b-colab')
    expect(status.colabQuota?.balanceCu).toBe(2495.5)
    expect(status.colabQuota?.estHoursLeft).toBe(248.3)

    const report = renderStatusReport(status, DEFAULT_BASE_URL)
    expect(report).toContain('→ qwen4-35b-a3b-colab')
    expect(report).toContain('2495.5 CU left')
    expect(report).toContain('10.05 CU/hr')
  })

  it('tracks elapsed time when a model is starting with uptime_s = 0', async () => {
    let clock = 1_000_000
    const fetchImpl: FetchLike = async () => jsonResponse({
      ...SAMPLE_HANGAR_PAYLOAD,
      models: {
        'qwen4-35b-a3b-colab': {
          ...SAMPLE_HANGAR_PAYLOAD.models['qwen4-35b-a3b-colab'],
          state: 'starting',
          uptime_s: 0,
        },
      },
    })
    const client = new HangarClient({ baseUrl: DEFAULT_BASE_URL, fetchImpl, now: () => clock })

    const first = await client.status()
    expect(first.models[0]?.startingElapsedSeconds).toBe(0)

    clock += 45_000
    const second = await client.status()
    expect(second.models[0]?.startingElapsedSeconds).toBe(45)
  })

  it('sends POST /hangar/up with optional profile and handles 202 response', async () => {
    const calls: Array<{ url: string; body: unknown }> = []
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
      return jsonResponse({ state: 'starting' }, 202)
    }
    const client = new HangarClient({ baseUrl: 'http://gpu-host:18081/', fetchImpl })

    const result = await client.up(DEFAULT_REMOTE_MODEL, '1m')
    expect(result.ok).toBe(true)
    expect(result.status).toBe(202)
    expect(result.state).toBe(ModelState.Starting)
    expect(calls).toEqual([
      { url: 'http://gpu-host:18081/hangar/up', body: { model: DEFAULT_REMOTE_MODEL, profile: '1m' } },
    ])
  })

  it('waits until model reaches up state', async () => {
    let step = 0
    const fetchImpl: FetchLike = async () => {
      step += 1
      return jsonResponse({
        ...SAMPLE_HANGAR_PAYLOAD,
        models: {
          'qwen4-35b-a3b-colab': {
            ...SAMPLE_HANGAR_PAYLOAD.models['qwen4-35b-a3b-colab'],
            state: step < 2 ? 'starting' : 'up',
            profile: '512k',
          },
        },
      })
    }
    const client = new HangarClient({ baseUrl: DEFAULT_BASE_URL, fetchImpl })
    const ready = await client.waitUntilUp(DEFAULT_REMOTE_MODEL, { pollMs: 5, timeoutMs: 5_000 })
    expect(ready.state).toBe(ModelState.Up)
    expect(ready.profile).toBe('512k')
  })
})

describe('formatting and command parsing', () => {
  it('maps states to status dots and formats durations', () => {
    expect(dotForState(ModelState.Up)).toBe('🟢')
    expect(dotForState(ModelState.Starting)).toBe('🟡')
    expect(dotForState(ModelState.Stopping)).toBe('🟠')
    expect(dotForState(ModelState.Parked)).toBe('⚫')
    expect(dotForState('unreachable')).toBe('🔴')

    expect(formatDuration(45)).toBe('45s')
    expect(formatDuration(720)).toBe('12m')
    expect(formatDuration(5400)).toBe('1h30m')
  })

  it('formats remote idle countdown, held flag, and busy counts', () => {
    const base = {
      name: DEFAULT_REMOTE_MODEL,
      state: ModelState.Up,
      location: ModelLocation.Remote,
      gpus: [],
      profile: '512k',
      profiles: ['512k', '1m'],
      inflight: 0,
      waiting: 0,
      held: false,
      uptimeSeconds: 900,
      idleSeconds: 720,
      idleTimeoutSeconds: 1800,
      maxUptimeSeconds: 21600,
      autoStart: false,
      preferWhenUp: null,
      routedTo: null,
      error: null,
    }

    expect(formatModelBadgeDetail(base)).toBe('12m/30m')
    expect(formatModelBadgeDetail({ ...base, held: true })).toBe('📌 12m/30m')
    expect(formatModelBadgeDetail({ ...base, inflight: 2, waiting: 1 })).toBe('2+1q')
    expect(formatModelBadgeDetail({ ...base, state: ModelState.Starting, startingElapsedSeconds: 32 })).toBe('32s')
    expect(formatModelBadgeDetail({ ...base, state: ModelState.Stopping })).toBe('stopping')
  })

  it('summarizes GPU and remote locations distinctly', async () => {
    const client = new HangarClient({
      baseUrl: DEFAULT_BASE_URL,
      fetchImpl: async () => jsonResponse(SAMPLE_HANGAR_PAYLOAD),
    })
    const status = await client.status()
    const gpu = summarizeLocation(status.models, ModelLocation.Gpu)
    const remote = summarizeLocation(status.models, ModelLocation.Remote, DEFAULT_REMOTE_MODEL)

    expect(gpu.dot).toBe('🟢')
    expect(gpu.label).toBe('3090')
    expect(remote.dot).toBe('⚫')
    expect(remote.label).toBe('G4')

    const report = renderStatusReport(status, DEFAULT_BASE_URL)
    expect(report).toContain('Local GPU (RTX 3090):')
    expect(report).toContain('Remote (Google Colab G4):')
    expect(report).not.toContain('glm-5.3-flash-colab')
  })

  it('parses /hangar command variants including profile shorthand', () => {
    expect(parseHangarCommand('', DEFAULT_REMOTE_MODEL)).toEqual({ action: HangarAction.Status })
    expect(parseHangarCommand('up', DEFAULT_REMOTE_MODEL)).toEqual({
      action: HangarAction.Up,
      model: DEFAULT_REMOTE_MODEL,
    })
    expect(parseHangarCommand('up 1m', DEFAULT_REMOTE_MODEL)).toEqual({
      action: HangarAction.Up,
      model: DEFAULT_REMOTE_MODEL,
      profile: '1m',
    })
    expect(parseHangarCommand('up qwen4-35b-a3b-colab nvfp4-512k', DEFAULT_REMOTE_MODEL)).toEqual({
      action: HangarAction.Up,
      model: 'qwen4-35b-a3b-colab',
      profile: 'nvfp4-512k',
    })
    expect(parseHangarCommand('stop', DEFAULT_REMOTE_MODEL)).toEqual({
      action: HangarAction.Down,
      model: DEFAULT_REMOTE_MODEL,
    })
    expect(parseHangarCommand('pin', DEFAULT_REMOTE_MODEL)).toEqual({
      action: HangarAction.Hold,
      model: DEFAULT_REMOTE_MODEL,
    })
    expect(parseHangarCommand('unpin', DEFAULT_REMOTE_MODEL)).toEqual({
      action: HangarAction.Release,
      model: DEFAULT_REMOTE_MODEL,
    })
    expect(typeof parseHangarCommand('wat', DEFAULT_REMOTE_MODEL)).toBe('string')
  })
})

describe('DSH HTTP bridge routes', () => {
  const meta = { defaultRemoteModel: DEFAULT_REMOTE_MODEL, pollIntervalMs: 7_000 }

  it('returns reachable snapshot from handleStatusRequest', async () => {
    const client = new HangarClient({
      baseUrl: DEFAULT_BASE_URL,
      fetchImpl: async () => jsonResponse(SAMPLE_HANGAR_PAYLOAD),
    })
    const req = new Request('http://localhost/api/hangar.status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const res = await handleStatusRequest(req, client, meta)
    expect(res.status).toBe(200)
    const body = await res.json() as ReturnType<typeof buildSnapshot>
    expect(body.ok).toBe(true)
    expect(body.reachable).toBe(true)
    expect(body.gpu.dot).toBe('🟢')
    expect(body.remote.dot).toBe('⚫')
  })

  it('returns unreachable snapshot without 500 when Hangar is offline', async () => {
    const client = new HangarClient({
      baseUrl: DEFAULT_BASE_URL,
      fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    })
    const req = new Request('http://localhost/api/hangar.status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const res = await handleStatusRequest(req, client, meta)
    expect(res.status).toBe(200)
    const body = await res.json() as { reachable: boolean; gpu: { dot: string }; error: string }
    expect(body.reachable).toBe(false)
    expect(body.gpu.dot).toBe('🔴')
    expect(body.error).toContain('ECONNREFUSED')
  })

  it('rejects unsupported actions in handleControlRequest', async () => {
    const client = new HangarClient({
      baseUrl: DEFAULT_BASE_URL,
      fetchImpl: async () => jsonResponse(SAMPLE_HANGAR_PAYLOAD),
    })
    const req = new Request('http://localhost/api/hangar.control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'destroy' }),
    })
    const res = await handleControlRequest(req, client, meta)
    expect(res.status).toBe(400)
  })

  it('executes control action and returns refreshed snapshot', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith('/hangar/up')) return jsonResponse({ state: 'starting' }, 202)
      return jsonResponse({
        ...SAMPLE_HANGAR_PAYLOAD,
        models: {
          ...SAMPLE_HANGAR_PAYLOAD.models,
          'qwen4-35b-a3b-colab': {
            ...SAMPLE_HANGAR_PAYLOAD.models['qwen4-35b-a3b-colab'],
            state: 'starting',
          },
        },
      })
    }
    const client = new HangarClient({ baseUrl: DEFAULT_BASE_URL, fetchImpl })
    const req = new Request('http://localhost/api/hangar.control', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: HangarAction.Up, profile: '512k' }),
    })
    const res = await handleControlRequest(req, client, meta)
    expect(res.status).toBe(200)
    const body = await res.json() as { ok: boolean; snapshot: { remote: { dot: string } } }
    expect(body.ok).toBe(true)
    expect(body.snapshot.remote.dot).toBe('🟡')
  })

  it('validates and updates baseUrl via handleConfigRequest', async () => {
    expect(validateBaseUrl('http://gpu-host:18081/')).toBe('http://gpu-host:18081')
    expect(validateBaseUrl('ftp://gpu-host:18081')).toBeNull()
    expect(validateBaseUrl('not-a-url')).toBeNull()

    const seenUrls: string[] = []
    const client = new HangarClient({
      baseUrl: DEFAULT_BASE_URL,
      fetchImpl: async (url) => {
        seenUrls.push(url)
        return jsonResponse(SAMPLE_HANGAR_PAYLOAD)
      },
    })
    let saved = ''
    const req = new Request('http://localhost/api/hangar.config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'http://gpu-host:18081/' }),
    })
    const res = await handleConfigRequest(req, client, meta, async (url) => { saved = url })
    expect(res.status).toBe(200)
    expect(saved).toBe('http://gpu-host:18081')
    expect(client.baseUrl).toBe('http://gpu-host:18081')
    expect(seenUrls).toEqual(['http://gpu-host:18081/hangar/status'])
  })
})
