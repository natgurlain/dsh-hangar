/**
 * Browser half of `@natgurlain/dsh-hangar`:
 * - Always-visible GPU (RTX 3090) + Colab G4 status dots in `sidebar.footer.action`
 *   with a one-click popover to Start (with profile), Stop, and Hold/Release Colab G4.
 * - Full **Hangar** control page in Settings (`settings.section`).
 *
 * Hand-written for DSH's module loader (no build step): `npm run build` copies
 * this file directly to `lib/client.js`.
 */
window.__ModuleLoader__.load({
  id: '@natgurlain/dsh-hangar',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const STATUS_ROUTE = 'api/hangar.status'
    const CONTROL_ROUTE = 'api/hangar.control'
    const CONFIG_ROUTE = 'api/hangar.config'
    const NS = 'hangar'
    const SECTION_ID = 'hangar'
    const STYLE_ID = '@natgurlain/dsh-hangar/styles'
    const DEFAULT_POLL_MS = 7_000
    const TRANSITION_POLL_MS = 2_500
    const inject = ['slots', 'locale']

    const ModelState = Object.freeze({
      UP: 'up',
      STARTING: 'starting',
      STOPPING: 'stopping',
      PARKED: 'parked',
      UNREACHABLE: 'unreachable',
    })

    const ModelLocation = Object.freeze({
      GPU: 'gpu',
      REMOTE: 'remote',
    })

    const HangarAction = Object.freeze({
      UP: 'up',
      DOWN: 'down',
      HOLD: 'hold',
      RELEASE: 'release',
    })

    const dictionaries = {
      en: {
        nav: 'Hangar',
        title: 'Hangar GPUs',
        subtitle: 'Live RTX 3090 & Google Colab G4 status and controls',
        refresh: 'Refresh',
        updated: 'Updated {0}',
        unreachable: 'Hangar unreachable',
        unavailable: 'The hangar plugin is not running on this host. Restart DSH after installing it.',
        draining: 'Hangar is draining new requests.',
        'group.gpu': 'Local GPU (RTX 3090)',
        'group.remote': 'Google Colab G4',
        'action.start': 'Start',
        'action.stop': 'Stop',
        'action.hold': 'Hold',
        'action.release': 'Release',
        'state.up': 'Up',
        'state.starting': 'Starting',
        'state.stopping': 'Stopping',
        'state.parked': 'Parked',
        'state.unreachable': 'Offline',
        'meta.profile': 'Profile',
        'meta.uptime': 'Uptime',
        'meta.idle': 'Idle',
        'meta.busy': 'Active',
        'meta.held': 'Held (no auto-stop)',
        'meta.routed': 'Routing → {0}',
        'quota.title': 'Colab Quota',
        'quota.left': '{0} CU left',
        'quota.rate': '{0} CU/hr',
        'quota.today': 'Today: {0} CU',
        'quota.session': 'Session: {0} CU',
        'quota.hours': '~{0}h left',
        'quota.vms': 'VMs: {0}',
        'quota.orphan': 'Active Colab VM detected while G4 is parked!',
        'config.url': 'Hangar URL',
        'config.placeholder': 'http://your-gpu-host:18081',
        'config.save': 'Save',
        'config.saving': 'Saving…',
        'config.saved': 'Saved Hangar URL.',
        'empty.models': 'No models reported by Hangar.',
        'tip.open': 'Open Hangar GPU controls',
      },
      zh: {
        nav: 'Hangar',
        title: 'Hangar GPU',
        subtitle: '本地 RTX 3090 与 Google Colab G4 实时状态与控制',
        refresh: '刷新',
        updated: '更新于 {0}',
        unreachable: '无法连接 Hangar',
        unavailable: '此主机未运行 hangar 插件，安装后请重启 DSH。',
        draining: 'Hangar 正在排空请求。',
        'group.gpu': '本地 GPU (RTX 3090)',
        'group.remote': 'Google Colab G4',
        'action.start': '启动',
        'action.stop': '停止',
        'action.hold': '锁定',
        'action.release': '解除锁定',
        'state.up': '运行中',
        'state.starting': '启动中',
        'state.stopping': '停止中',
        'state.parked': '已停止',
        'state.unreachable': '离线',
        'meta.profile': '配置',
        'meta.uptime': '运行时间',
        'meta.idle': '空闲',
        'meta.busy': '活跃请求',
        'meta.held': '已锁定（不自动停止）',
        'meta.routed': '路由至 → {0}',
        'quota.title': 'Colab 配额',
        'quota.left': '剩余 {0} CU',
        'quota.rate': '{0} CU/小时',
        'quota.today': '今日已用：{0} CU',
        'quota.session': '本次已用：{0} CU',
        'quota.hours': '约剩余 {0} 小时',
        'quota.vms': '活跃 VM：{0}',
        'quota.orphan': '检测到活跃 Colab VM，但 G4 显示已停止！',
        'config.url': 'Hangar 地址',
        'config.placeholder': 'http://your-gpu-host:18081',
        'config.save': '保存',
        'config.saving': '保存中…',
        'config.saved': '已保存 Hangar 地址。',
        'empty.models': 'Hangar 未报告任何模型。',
        'tip.open': '打开 Hangar GPU 控制面板',
      },
    }

    function translator(t) {
      return typeof t === 'function' ? t : (key) => dictionaries.en[key] ?? key
    }

    function fill(template, ...values) {
      return values.reduce((text, value, i) => text.replace(`{${i}}`, String(value)), template)
    }

    function dotFor(state) {
      switch (state) {
        case ModelState.UP: return '🟢'
        case ModelState.STARTING: return '🟡'
        case ModelState.STOPPING: return '🟠'
        case ModelState.PARKED: return '⚫'
        default: return '🔴'
      }
    }

    function formatDuration(seconds) {
      const s = Math.max(0, Math.floor(Number(seconds) || 0))
      if (s < 60) return `${s}s`
      const m = Math.floor(s / 60)
      if (m < 60) return `${m}m`
      const hrs = Math.floor(m / 60)
      const rem = m % 60
      return rem === 0 ? `${hrs}h` : `${hrs}h${rem}m`
    }

    function sendApi(route, payload) {
      const transport = window.__DSH_TRANSPORT__
      const fetchFn = typeof transport?.fetch === 'function'
        ? transport.fetch
        : (input, init) => fetch(input, init)
      return fetchFn(route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: AbortSignal.timeout(20_000),
      })
    }

    /**
     * Shared polling store across the sidebar footer pill and Settings page so
     * only one timer polls `/api/hangar.status` at a time.
     */
    function createHangarStore() {
      let state = {
        snapshot: null,
        loading: true,
        unavailable: false,
        busyModel: null,
        notice: null,
        error: null,
      }
      const listeners = new Set()
      let timer = null
      let inFlight = null

      const emit = () => {
        for (const listener of listeners) listener()
      }

      const setState = (patch) => {
        state = { ...state, ...patch }
        emit()
      }

      const scheduleNext = () => {
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
        if (listeners.size === 0 || state.unavailable) return
        const models = state.snapshot?.models ?? []
        const transitioning = models.some(
          (m) => m.state === ModelState.STARTING || m.state === ModelState.STOPPING,
        )
        const configured = state.snapshot?.pollIntervalMs ?? DEFAULT_POLL_MS
        const delay = transitioning ? Math.min(TRANSITION_POLL_MS, configured) : configured
        timer = setTimeout(() => {
          timer = null
          if (typeof document === 'undefined' || document.visibilityState === 'visible') {
            void refresh()
          } else {
            scheduleNext()
          }
        }, delay)
      }

      const refresh = async () => {
        if (inFlight !== null) return inFlight
        inFlight = (async () => {
          try {
            const response = await sendApi(STATUS_ROUTE, {})
            if (response.status === 404) {
              setState({ loading: false, unavailable: true, error: null })
              return
            }
            const body = await response.json().catch(() => null)
            if (body === null || body.ok !== true) {
              throw new Error(body?.message ?? body?.error ?? `HTTP ${response.status}`)
            }
            setState({
              snapshot: body,
              loading: false,
              unavailable: false,
              error: body.reachable ? null : (body.error ?? 'Unreachable'),
            })
          } catch (error) {
            setState({
              loading: false,
              error: error instanceof Error ? error.message : String(error),
            })
          } finally {
            inFlight = null
            scheduleNext()
          }
        })()
        return inFlight
      }

      const control = async (action, model, profile) => {
        setState({ busyModel: model, notice: null, error: null })
        try {
          const payload = { action, model, ...(profile ? { profile } : {}) }
          const response = await sendApi(CONTROL_ROUTE, payload)
          const body = await response.json().catch(() => null)
          if (body?.snapshot?.ok === true) {
            setState({ snapshot: body.snapshot })
          }
          if (!response.ok || body?.ok !== true) {
            throw new Error(body?.message ?? body?.result?.message ?? `HTTP ${response.status}`)
          }
          setState({
            busyModel: null,
            notice: body?.result?.message ?? null,
            error: null,
          })
          scheduleNext()
        } catch (error) {
          setState({
            busyModel: null,
            error: error instanceof Error ? error.message : String(error),
          })
          void refresh()
        }
      }

      const onVisibility = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible' && listeners.size > 0) {
          void refresh()
        }
      }

      const subscribe = (listener) => {
        const wasEmpty = listeners.size === 0
        listeners.add(listener)
        if (wasEmpty) {
          if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onVisibility)
          }
          void refresh()
        }
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) {
            if (timer !== null) {
              clearTimeout(timer)
              timer = null
            }
            if (typeof document !== 'undefined') {
              document.removeEventListener('visibilitychange', onVisibility)
            }
          }
        }
      }

      const saveBaseUrl = async (baseUrl) => {
        setState({ notice: null, error: null })
        const response = await sendApi(CONFIG_ROUTE, { baseUrl })
        const body = await response.json().catch(() => null)
        if (!response.ok || body?.ok !== true) {
          const message = body?.message ?? body?.error ?? `HTTP ${response.status}`
          setState({ error: message })
          throw new Error(message)
        }
        if (body?.snapshot?.ok === true) {
          setState({
            snapshot: body.snapshot,
            error: body.snapshot.reachable ? null : (body.snapshot.error ?? 'Unreachable'),
            notice: null,
          })
        }
        scheduleNext()
      }

      return {
        getSnapshot: () => state,
        subscribe,
        refresh,
        control,
        saveBaseUrl,
      }
    }

    const hangarStore = createHangarStore()

    function useHangar() {
      const [state, setState] = useState(() => hangarStore.getSnapshot())
      useEffect(() => {
        setState(hangarStore.getSnapshot())
        return hangarStore.subscribe(() => {
          setState(hangarStore.getSnapshot())
        })
      }, [])
      return {
        ...state,
        refresh: hangarStore.refresh,
        control: hangarStore.control,
        saveBaseUrl: hangarStore.saveBaseUrl,
      }
    }

    function installStyle() {
      if (typeof document === 'undefined') return () => {}
      if (document.querySelector(`style[data-plugin-css=${JSON.stringify(STYLE_ID)}]`) !== null) return () => {}
      const style = document.createElement('style')
      style.dataset.plugin = '@natgurlain/dsh-hangar'
      style.dataset.pluginCss = STYLE_ID
      style.textContent = [
        '.dshHgWrap{position:relative;display:flex;width:100%;min-width:0;padding:2px 8px 6px;box-sizing:border-box}',
        '.dshHgWrap[data-wide=false]{width:auto;padding:4px 0;justify-content:center}',
        '.dshHgPill{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-width:0;height:30px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;overflow:hidden}',
        '.dshHgPill:hover,.dshHgPill[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}',
        '.dshHgPillRail{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:36px;height:36px;padding:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform);cursor:pointer;font-size:10px;line-height:10px}',
        '.dshHgPillRail:hover,.dshHgPillRail[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover)}',
        '.dshHgBadges{display:flex;align-items:center;gap:10px;min-width:0;overflow:hidden}',
        '.dshHgBadge{display:inline-flex;align-items:center;gap:4px;min-width:0}',
        '.dshHgBadgeLabel{font-weight:500;color:var(--dsw-alias-label-primary)}',
        '.dshHgBadgeDetail{color:var(--dsw-alias-label-tertiary);font-size:11px;overflow:hidden;text-overflow:ellipsis}',
        '.dshHgPopover{position:fixed;left:12px;bottom:56px;z-index:2147482500;width:min(340px,calc(100vw - 24px));max-height:min(70vh,520px);overflow-y:auto;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-base,Canvas);box-shadow:0 10px 30px rgba(0,0,0,.22);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;display:flex;flex-direction:column;gap:10px}',
        '.dshHgPopHead{display:flex;align-items:center;justify-content:space-between;gap:8px}',
        '.dshHgPopTitle{margin:0;font-size:13px;font-weight:600;line-height:20px}',
        '.dshHgPopSub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}',
        '.dshHgBtn{height:26px;padding:0 10px;border:none;border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
        '.dshHgBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
        '.dshHgBtn:disabled{opacity:.55;cursor:default}',
        '.dshHgBtnPrimary{background:#16a34a;color:#fff}',
        '.dshHgBtnPrimary:hover:not(:disabled){background:#15803d}',
        '.dshHgBtnDanger{background:rgba(220,38,38,.14);color:var(--dsw-alias-state-error-primary,#dc2626)}',
        '.dshHgBtnDanger:hover:not(:disabled){background:rgba(220,38,38,.22)}',
        '.dshHgGroupTitle{margin:0;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary)}',
        '.dshHgModel{display:flex;flex-direction:column;gap:6px;padding:9px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-settings-card-fill,transparent)}',
        '.dshHgModelRow{display:flex;align-items:center;justify-content:space-between;gap:8px}',
        '.dshHgModelName{display:inline-flex;align-items:center;gap:6px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.dshHgStateTag{color:var(--dsw-alias-label-tertiary);font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums}',
        '.dshHgMeta{display:flex;flex-wrap:wrap;gap:6px 10px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums}',
        '.dshHgProfiles{display:flex;flex-wrap:wrap;gap:4px}',
        '.dshHgProfileChip{height:22px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}',
        '.dshHgProfileChip[aria-pressed=true]{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary);font-weight:600}',
        '.dshHgActions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
        '.dshHgErr{margin:0;color:var(--dsw-alias-state-error-primary,#dc2626);font-size:11px;line-height:16px;overflow-wrap:anywhere}',
        '.dshHgNotice{margin:0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
        '.dshHgPage{display:flex;flex-direction:column;gap:16px;padding:8px 0 24px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
        '.dshHgPageHead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}',
        '.dshHgPageTitle{margin:0;font-size:16px;font-weight:600;line-height:24px}',
        '.dshHgPageSub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
        '.dshHgCards{display:flex;flex-direction:column;gap:8px}',
        '.dshHgQuota{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-module-platform);font-variant-numeric:tabular-nums}',
        '.dshHgQuotaTop{display:flex;align-items:baseline;justify-content:space-between;gap:8px}',
        '.dshHgQuotaVal{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}',
        '.dshHgQuotaRate{font-size:11px;color:var(--dsw-alias-label-tertiary)}',
        '.dshHgQuotaRate[data-burning=true]{color:#d97706;font-weight:600}',
        '.dshHgWarn{margin:0;color:#d97706;font-size:11px;line-height:16px;font-weight:500}',
        '.dshHgRouteTag{display:inline-flex;align-items:center;padding:0 6px;height:18px;border-radius:6px;background:rgba(22,163,74,.14);color:#16a34a;font-size:11px;font-weight:600}',
        '.dshHgConfigForm{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-settings-card-fill,transparent)}',
        '.dshHgConfigLabel{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
        '.dshHgConfigInput{flex:1 1 220px;min-width:160px;height:30px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:400 12px/18px ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}',
      ].join('\n')
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    function ModelCard({ model, busy, onControl, tr }) {
      const [selectedProfile, setSelectedProfile] = useState(
        () => model.profile ?? model.profiles[0] ?? '',
      )

      useEffect(() => {
        if (model.profile && model.profile !== selectedProfile) {
          setSelectedProfile(model.profile)
        } else if (!selectedProfile && model.profiles.length > 0) {
          setSelectedProfile(model.profiles[0])
        }
      }, [model.profile, model.profiles, selectedProfile])

      const isUp = model.state === ModelState.UP
      const isStarting = model.state === ModelState.STARTING
      const isStopping = model.state === ModelState.STOPPING
      const isParked = model.state === ModelState.PARKED
      const isRemote = model.location === ModelLocation.REMOTE

      const metaItems = []
      if (model.profile) metaItems.push(`${tr('meta.profile')}: ${model.profile}`)
      if (isUp && model.uptimeSeconds > 0) metaItems.push(`${tr('meta.uptime')}: ${formatDuration(model.uptimeSeconds)}`)
      if (isUp && model.idleTimeoutSeconds > 0) {
        metaItems.push(`${tr('meta.idle')}: ${formatDuration(model.idleSeconds)}/${formatDuration(model.idleTimeoutSeconds)}`)
      }
      if (isStarting) {
        const elapsed = model.startingElapsedSeconds ?? model.uptimeSeconds
        if (elapsed > 0) metaItems.push(`${tr('state.starting')}: ${formatDuration(elapsed)}`)
      }
      if (model.inflight > 0 || model.waiting > 0) {
        const busyText = model.waiting > 0 ? `${model.inflight} + ${model.waiting}q` : String(model.inflight)
        metaItems.push(`${tr('meta.busy')}: ${busyText}`)
      }
      if (model.held) metaItems.push(`📌 ${tr('meta.held')}`)

      return h('div', { className: 'dshHgModel' },
        h('div', { className: 'dshHgModelRow' },
          h('span', { className: 'dshHgModelName', title: model.name },
            h('span', { 'aria-hidden': true }, dotFor(model.state)),
            model.name),
          h('span', { className: 'dshHgStateTag' }, tr(`state.${model.state}`))),
        model.routedTo ? h('div', null, h('span', { className: 'dshHgRouteTag' }, fill(tr('meta.routed'), model.routedTo))) : null,
        metaItems.length === 0 ? null : h('div', { className: 'dshHgMeta' },
          metaItems.map((item) => h('span', { key: item }, item))),
        model.error ? h('p', { className: 'dshHgErr', role: 'alert' }, model.error) : null,
        (isParked || isRemote) && model.profiles.length > 0 && isParked
          ? h('div', { className: 'dshHgProfiles', role: 'group', 'aria-label': tr('meta.profile') },
            model.profiles.map((prof) => h('button', {
              key: prof,
              type: 'button',
              className: 'dshHgProfileChip',
              'aria-pressed': selectedProfile === prof ? 'true' : 'false',
              disabled: busy,
              onClick: () => { setSelectedProfile(prof) },
            }, prof)))
          : null,
        h('div', { className: 'dshHgActions' },
          isParked ? h('button', {
            type: 'button',
            className: 'dshHgBtn dshHgBtnPrimary',
            disabled: busy,
            onClick: () => { void onControl(HangarAction.UP, model.name, selectedProfile || undefined) },
          }, selectedProfile ? `${tr('action.start')} (${selectedProfile})` : tr('action.start')) : null,
          (isUp || isStarting) ? h('button', {
            type: 'button',
            className: 'dshHgBtn dshHgBtnDanger',
            disabled: busy,
            onClick: () => { void onControl(HangarAction.DOWN, model.name) },
          }, tr('action.stop')) : null,
          isUp && isRemote ? h('button', {
            type: 'button',
            className: 'dshHgBtn',
            disabled: busy,
            onClick: () => { void onControl(model.held ? HangarAction.RELEASE : HangarAction.HOLD, model.name) },
          }, model.held ? tr('action.release') : tr('action.hold')) : null,
          isStopping ? h('span', { className: 'dshHgStateTag' }, `${tr('state.stopping')}…`) : null),
      )
    }

    function QuotaCard({ snapshot, tr }) {
      const q = snapshot?.colabQuota
      if (!q) return null
      if (!q.available || q.balanceCu === null) {
        return q.error ? h('p', { className: 'dshHgErr' }, `${tr('quota.title')}: ${q.error}`) : null
      }
      const burning = (q.usageRateCuHr ?? 0) > 0
      const remoteParked = snapshot?.remote?.state === ModelState.PARKED
      const orphanVm = remoteParked && q.activeAssignments > 0
      const meta = [
        fill(tr('quota.today'), q.usedTodayCu.toFixed(2)),
        ...(q.usedSessionCu > 0 ? [fill(tr('quota.session'), q.usedSessionCu.toFixed(2))] : []),
        ...(q.estHoursLeft !== null ? [fill(tr('quota.hours'), q.estHoursLeft.toFixed(1))] : []),
        fill(tr('quota.vms'), q.activeAssignments),
      ]
      return h('div', { className: 'dshHgQuota' },
        h('div', { className: 'dshHgQuotaTop' },
          h('span', { className: 'dshHgQuotaVal' }, fill(tr('quota.left'), q.balanceCu.toLocaleString(undefined, { maximumFractionDigits: 1 }))),
          h('span', { className: 'dshHgQuotaRate', 'data-burning': burning ? 'true' : undefined },
            fill(tr('quota.rate'), (q.usageRateCuHr ?? 0).toFixed(2)))),
        h('div', { className: 'dshHgMeta' }, meta.map((item) => h('span', { key: item }, item))),
        orphanVm ? h('p', { className: 'dshHgWarn', role: 'alert' }, tr('quota.orphan')) : null,
      )
    }

    function ModelGroups({ snapshot, busyModel, onControl, tr }) {
      const models = snapshot?.models ?? []
      if (models.length === 0) {
        return h('p', { className: 'dshHgPopSub' }, tr('empty.models'))
      }
      const remoteModels = models.filter((m) => m.location === ModelLocation.REMOTE)
      const gpuModels = models.filter((m) => m.location === ModelLocation.GPU)

      return h(React.Fragment, null,
        h(QuotaCard, { snapshot, tr }),
        remoteModels.length === 0 ? null : h('div', { className: 'dshHgCards' },
          h('div', { className: 'dshHgGroupTitle' }, tr('group.remote')),
          remoteModels.map((model) => h(ModelCard, {
            key: model.name,
            model,
            busy: busyModel === model.name,
            onControl,
            tr,
          }))),
        gpuModels.length === 0 ? null : h('div', { className: 'dshHgCards' },
          h('div', { className: 'dshHgGroupTitle' }, tr('group.gpu')),
          gpuModels.map((model) => h(ModelCard, {
            key: model.name,
            model,
            busy: busyModel === model.name,
            onControl,
            tr,
          }))),
      )
    }

    function FooterStatusWidget({ wide, t }) {
      const tr = translator(t)
      const { snapshot, loading, unavailable, busyModel, notice, error, refresh, control } = useHangar()
      const [open, setOpen] = useState(false)
      const wrapRef = useRef(null)

      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          if (wrapRef.current !== null && !wrapRef.current.contains(event.target)) {
            setOpen(false)
          }
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      if (unavailable) return null

      const gpu = snapshot?.gpu ?? { dot: '⚫', label: '3090', detail: loading ? '…' : '' }
      const remote = snapshot?.remote ?? { dot: '⚫', label: 'G4', detail: '' }
      const tooltip = [
        `${gpu.dot} ${gpu.label}${gpu.detail ? ` ${gpu.detail}` : ''}`,
        `${remote.dot} ${remote.label}${remote.detail ? ` ${remote.detail}` : ''}`,
        error ? `(${error})` : '',
      ].filter(Boolean).join('  ·  ')

      const toggle = useCallback(() => {
        setOpen((prev) => !prev)
      }, [])

      const trigger = wide === false
        ? h('button', {
            type: 'button',
            className: 'dshHgPillRail',
            title: tooltip || tr('tip.open'),
            'aria-label': tooltip || tr('tip.open'),
            'aria-expanded': open ? 'true' : 'false',
            onClick: toggle,
          },
          h('span', { 'aria-hidden': true }, gpu.dot),
          h('span', { 'aria-hidden': true }, remote.dot))
        : h('button', {
            type: 'button',
            className: 'dshHgPill',
            title: tooltip || tr('tip.open'),
            'aria-expanded': open ? 'true' : 'false',
            onClick: toggle,
          },
          h('span', { className: 'dshHgBadges' },
            h('span', { className: 'dshHgBadge' },
              h('span', { 'aria-hidden': true }, gpu.dot),
              h('span', { className: 'dshHgBadgeLabel' }, gpu.label),
              gpu.detail ? h('span', { className: 'dshHgBadgeDetail' }, gpu.detail) : null),
            h('span', { className: 'dshHgBadge' },
              h('span', { 'aria-hidden': true }, remote.dot),
              h('span', { className: 'dshHgBadgeLabel' }, remote.label),
              remote.detail ? h('span', { className: 'dshHgBadgeDetail' }, remote.detail) : null)))

      const popover = !open ? null : h('div', {
        className: 'dshHgPopover',
        role: 'dialog',
        'aria-label': tr('title'),
      },
        h('div', { className: 'dshHgPopHead' },
          h('div', null,
            h('h3', { className: 'dshHgPopTitle' }, tr('title')),
            h('p', { className: 'dshHgPopSub' }, snapshot?.baseUrl ?? '')),
          h('button', {
            type: 'button',
            className: 'dshHgBtn',
            onClick: () => { void refresh() },
          }, tr('refresh'))),
        snapshot?.draining ? h('p', { className: 'dshHgErr' }, tr('draining')) : null,
        error ? h('p', { className: 'dshHgErr', role: 'alert' }, `${tr('unreachable')}: ${error}`) : null,
        notice ? h('p', { className: 'dshHgNotice', role: 'status' }, notice) : null,
        snapshot?.reachable ? h(ModelGroups, { snapshot, busyModel, onControl: control, tr }) : null,
      )

      return h('div', {
        ref: wrapRef,
        className: 'dshHgWrap',
        'data-wide': wide === false ? 'false' : 'true',
      }, trigger, popover)
    }

    function HangarSettingsSection({ t }) {
      const tr = translator(t)
      const { snapshot, unavailable, busyModel, notice, error, refresh, control, saveBaseUrl } = useHangar()
      const [urlDraft, setUrlDraft] = useState(() => snapshot?.baseUrl ?? '')
      const [savingUrl, setSavingUrl] = useState(false)
      const [savedNote, setSavedNote] = useState(null)
      const lastServerUrl = useRef(snapshot?.baseUrl ?? '')

      useEffect(() => {
        const nextUrl = snapshot?.baseUrl ?? ''
        if (nextUrl && nextUrl !== lastServerUrl.current) {
          lastServerUrl.current = nextUrl
          setUrlDraft(nextUrl)
        }
      }, [snapshot?.baseUrl])

      const onSubmitUrl = async (event) => {
        event.preventDefault()
        if (savingUrl) return
        setSavingUrl(true)
        setSavedNote(null)
        try {
          await saveBaseUrl(urlDraft)
          setSavedNote(tr('config.saved'))
        } catch {
          // Error is surfaced by the store.
        } finally {
          setSavingUrl(false)
        }
      }

      const updatedText = snapshot?.fetchedAt
        ? fill(tr('updated'), new Date(snapshot.fetchedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }))
        : ''

      return h('section', { className: 'dshHgPage', 'aria-label': tr('title') },
        h('div', { className: 'dshHgPageHead' },
          h('div', null,
            h('h2', { className: 'dshHgPageTitle' }, tr('title')),
            h('p', { className: 'dshHgPageSub' }, [tr('subtitle'), snapshot?.baseUrl, updatedText].filter(Boolean).join(' · '))),
          h('button', {
            type: 'button',
            className: 'dshHgBtn',
            onClick: () => { void refresh() },
          }, tr('refresh'))),
        unavailable ? null : h('form', { className: 'dshHgConfigForm', onSubmit: onSubmitUrl },
          h('label', { className: 'dshHgConfigLabel', htmlFor: 'dsh-hangar-url' }, tr('config.url')),
          h('input', {
            id: 'dsh-hangar-url',
            type: 'url',
            className: 'dshHgConfigInput',
            placeholder: tr('config.placeholder'),
            value: urlDraft,
            disabled: savingUrl,
            onChange: (event) => { setUrlDraft(event.target.value); setSavedNote(null) },
          }),
          h('button', {
            type: 'submit',
            className: 'dshHgBtn dshHgBtnPrimary',
            disabled: savingUrl || urlDraft.trim() === '',
          }, savingUrl ? tr('config.saving') : tr('config.save'))),
        savedNote ? h('p', { className: 'dshHgNotice', role: 'status' }, savedNote) : null,
        unavailable ? h('p', { className: 'dshHgPopSub' }, tr('unavailable')) : null,
        snapshot?.draining ? h('p', { className: 'dshHgErr' }, tr('draining')) : null,
        error ? h('p', { className: 'dshHgErr', role: 'alert' }, `${tr('unreachable')}: ${error}`) : null,
        notice ? h('p', { className: 'dshHgNotice', role: 'status' }, notice) : null,
        !unavailable && snapshot?.reachable ? h(ModelGroups, { snapshot, busyModel, onControl: control, tr }) : null,
      )
    }

    function HangarIcon({ size }) {
      const s = typeof size === 'number' ? size : 16
      return h('svg', { width: s, height: s, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
        h('rect', { x: 1.5, y: 3, width: 13, height: 10, rx: 2.2, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('circle', { cx: 5.5, cy: 8, r: 1.6, fill: '#22c55e' }),
        h('circle', { cx: 10.5, cy: 8, r: 1.6, fill: 'currentColor', opacity: 0.45 }))
    }

    function apply(ctx) {
      ctx.effect(() => installStyle(), 'hangar: styles')
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'hangar: dictionaries')
      const t = ctx.locale.bind(NS)

      // Always-visible GPU & Colab G4 status dots at the bottom of the sidebar.
      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: 'hangar-status',
        order: 10,
        locale: NS,
      }, FooterStatusWidget))

      // Full Hangar dashboard in Settings.
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: 65,
        label: () => t('nav'),
        locale: NS,
      }, HangarSettingsSection))

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: SECTION_ID,
      }, HangarIcon))
    }

    module.exports.apply = apply
    module.exports.inject = inject
    return module.exports
  },
})
