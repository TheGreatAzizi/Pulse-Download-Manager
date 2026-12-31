import { useEffect, useMemo, useRef, useState } from 'react'
import { Cable, ChevronDown, ChevronRight, Globe, Network, Signal, Smartphone, Wifi, WifiOff } from 'lucide-react'
import type { ChunkVisual, DownloadTask, LaneEffectiveBinding, LaneTelemetry } from '@shared/types'
import { friendlyAdapterDescription } from '@shared/network'
import type { Dict } from '../i18n'
import { useApp } from '../state'
import { allocatePercents, cn, formatBytes, formatSpeed, formatUnifiedVolumes } from '../lib/format'
import { buildLaneToneMap, isLightTheme, type LaneTone } from '../lib/laneColors'

function LaneIcon({ lane }: { lane: LaneTelemetry }): React.JSX.Element {
  if (lane.kind === 'proxy') return <Globe size={11} className="shrink-0 text-faint" />
  if (lane.adapterKind === 'cellular') return <Signal size={11} className="shrink-0 text-faint" />
  if (lane.isPhone || lane.adapterKind === 'usb' || lane.transport === 'cellular') {
    return <Smartphone size={11} className="shrink-0 text-faint" />
  }
  if (lane.adapterKind === 'wifi') return <Wifi size={11} className="shrink-0 text-faint" />
  if (lane.adapterKind === 'ethernet') return <Cable size={11} className="shrink-0 text-faint" />
  return <Network size={11} className="shrink-0 text-faint" />
}

interface LaneMonitorProps {
  t: Dict
  task: DownloadTask
}

const CHART_WIDTH = 320
const CHART_HEIGHT = 76
const CHART_PAD_TOP = 8
const CHART_PAD_BOTTOM = 16
const MAX_SECONDS = 60

function roundScale(maxVal: number): number {
  if (maxVal <= 0) return 1024 * 1024
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxVal)))
  const norm = maxVal / magnitude
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return nice * magnitude
}

function bindingLabel(t: Dict, mode?: LaneEffectiveBinding): string | null {
  if (!mode) return null
  return t.detail.laneBinding[mode]
}

/**
 * 60-second stacked per-lane throughput chart (calm SVG, zero looping animation).
 * Hovering displays a crosshair and per-lane breakdown directly inside the header readout.
 */
function LaneThroughputChart({
  t,
  lanes,
  history,
  toneMap
}: {
  t: Dict
  lanes: LaneTelemetry[]
  history: Record<string, number[]>
  toneMap: Map<string, LaneTone>
}): React.JSX.Element {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const { sampleCount, maxTotal, series } = useMemo(() => {
    const count = Math.min(
      MAX_SECONDS,
      Math.max(0, ...lanes.map((l) => history[l.laneId]?.length ?? 0))
    )
    if (count < 2) {
      return { sampleCount: count, maxTotal: 0, series: [] }
    }
    const totals = new Array<number>(count).fill(0)
    const stacked = lanes.map((lane) => {
      const raw = history[lane.laneId] ?? []
      const pad = count - raw.length
      const values = new Array<number>(count)
      for (let i = 0; i < count; i++) {
        const v = i < pad ? 0 : Math.max(0, raw[i - pad] ?? 0)
        values[i] = v
        totals[i] += v
      }
      return { lane, values }
    })
    const peak = Math.max(0, ...totals)
    return { sampleCount: count, maxTotal: roundScale(peak), series: stacked }
  }, [lanes, history])

  if (sampleCount < 2) {
    return (
      <div className="rounded-lg border border-line/60 bg-elev/25 px-2.5 py-2 text-[10px] text-faint">
        {t.detail.laneChartWaiting}
      </div>
    )
  }

  const plotH = CHART_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM
  const xFor = (i: number): number =>
    (i / Math.max(1, sampleCount - 1)) * CHART_WIDTH
  const yFor = (val: number): number =>
    CHART_PAD_TOP + plotH - Math.min(1, Math.max(0, val / maxTotal)) * plotH

  // Compute cumulative stacked polygons (bottom-up).
  const baseLine = new Array<number>(sampleCount).fill(0)
  const layers = series.map(({ lane, values }) => {
    const lower = [...baseLine]
    const upper = values.map((v, i) => lower[i] + v)
    for (let i = 0; i < sampleCount; i++) baseLine[i] = upper[i]

    const topPoints = upper.map((v, i) => `${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`)
    const botPoints = lower
      .map((v, i) => `${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`)
      .reverse()
    const areaPath = `M ${topPoints.join(' L ')} L ${botPoints.join(' L ')} Z`
    const linePath = `M ${topPoints.join(' L ')}`
    return {
      lane,
      values,
      areaPath,
      linePath,
      tone: toneMap.get(lane.laneId)!
    }
  })

  const hovered = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < sampleCount ? hoverIdx : null
  const secondsAgo = hovered !== null ? sampleCount - 1 - hovered : 0
  const lastSampleTotal = layers.reduce((sum, l) => sum + (l.values[sampleCount - 1] ?? 0), 0)

  return (
    <div className="rounded-lg border border-line/60 bg-elev/25 px-2.5 py-2">
      <div className="mb-1 flex items-center justify-between gap-2 text-[9.5px] text-muted">
        <span className="truncate font-medium">
          {hovered !== null
            ? t.detail.laneChartAt.replace('{seconds}', String(secondsAgo))
            : t.detail.laneChartTitle.replace('{seconds}', String(sampleCount))}
        </span>
        <span className="shrink-0 text-faint tabular" dir="ltr">
          {formatSpeed(
            hovered !== null
              ? layers.reduce((sum, l) => sum + (l.values[hovered] ?? 0), 0)
              : lastSampleTotal
          )}
        </span>
      </div>

      <svg
        direction="ltr"
        style={{ direction: 'ltr' }}
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        className="block h-[76px] w-full select-none"
        role="img"
        aria-label={t.detail.laneChartTitle.replace('{seconds}', String(sampleCount))}
        onMouseMove={(e) => {
          const svg = e.currentTarget
          const ctm = svg.getScreenCTM()
          let ratio: number
          if (ctm) {
            const pt = svg.createSVGPoint()
            pt.x = e.clientX
            pt.y = e.clientY
            const local = pt.matrixTransform(ctm.inverse())
            ratio = Math.max(0, Math.min(1, local.x / CHART_WIDTH))
          } else {
            const rect = svg.getBoundingClientRect()
            if (rect.width <= 0) return
            ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
          }
          setHoverIdx(Math.round(ratio * (sampleCount - 1)))
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {/* Horizontal scale ticks */}
        <line
          x1={0}
          y1={yFor(maxTotal)}
          x2={CHART_WIDTH}
          y2={yFor(maxTotal)}
          stroke="var(--c-line2)"
          strokeWidth={1}
          strokeDasharray="2 3"
        />
        <line
          x1={0}
          y1={yFor(maxTotal / 2)}
          x2={CHART_WIDTH}
          y2={yFor(maxTotal / 2)}
          stroke="var(--c-line)"
          strokeWidth={1}
        />
        <line
          x1={0}
          y1={yFor(0)}
          x2={CHART_WIDTH}
          y2={yFor(0)}
          stroke="var(--c-line2)"
          strokeWidth={1}
        />

        {layers.map((layer) => (
          <g key={layer.lane.laneId}>
            <path d={layer.areaPath} fill={layer.tone.fill} />
            <path
              d={layer.linePath}
              fill="none"
              stroke={layer.tone.solid}
              strokeWidth={1.35}
              strokeLinejoin="round"
            />
          </g>
        ))}

      {hovered !== null ? (
          <line
            x1={xFor(hovered)}
            y1={CHART_PAD_TOP}
            x2={xFor(hovered)}
            y2={CHART_PAD_TOP + plotH}
            stroke="var(--c-text)"
            strokeOpacity={0.35}
            strokeWidth={1}
          />
        ) : null}

        <text
          x={0}
          y={CHART_HEIGHT - 3}
          fill="var(--c-faint)"
          fontSize={8.5}
          fontFamily="inherit"
        >
          -{Math.max(0, sampleCount - 1)}s
        </text>
        <text
          x={CHART_WIDTH}
          y={CHART_HEIGHT - 3}
          textAnchor="end"
          fill="var(--c-faint)"
          fontSize={8.5}
          fontFamily="inherit"
        >
          0s
        </text>
      </svg>

      {sampleCount > 1 ? (
        <input
          type="range"
          min={0}
          max={sampleCount - 1}
          value={hovered ?? sampleCount - 1}
          onChange={(e) => setHoverIdx(Number(e.target.value))}
          onBlur={() => setHoverIdx(null)}
          aria-label={t.detail.laneChartTitle.replace('{seconds}', String(sampleCount))}
          aria-valuetext={t.detail.laneChartAt.replace('{seconds}', String(secondsAgo))}
          className="sr-only focus:not-sr-only focus:mt-1 focus:block focus:h-3 focus:w-full focus:accent-[var(--c-brand)]"
          dir="ltr"
        />
      ) : null}

      {hovered !== null ? (
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 border-t border-line/50 pt-1 text-[9px] text-muted tabular">
          {layers.map((layer) => (
            <span key={layer.lane.laneId} className="inline-flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-[2px]"
                style={{ backgroundColor: layer.tone.solid }}
              />
              <span className="max-w-[100px] truncate"><bdi>{layer.lane.label}</bdi></span>
              <span className="text-ink" dir="ltr">
                {formatSpeed(layer.values[hovered] ?? 0)}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Interactive Chunk Map inspired by Plexo's BlockGrid:
 * Fixed-size square cells colored by dominant contributing lane, with a stable hover
 * readout line below the grid (avoids Chromium's broken native title tooltip reset).
 */
function LaneChunkGrid({
  t,
  chunks,
  laneLabels,
  toneMap
}: {
  t: Dict
  chunks: ChunkVisual[]
  laneLabels: Map<string, string>
  toneMap: Map<string, LaneTone>
}): React.JSX.Element {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null)
  const [activeIdx, setActiveIdx] = useState(0)
  const cellRefs = useRef<Array<HTMLDivElement | null>>([])
  const safeActiveIdx = Math.min(Math.max(0, activeIdx), Math.max(0, chunks.length - 1))
  const inspectedIdx = hoveredIdx ?? focusedIdx
  const inspected =
    inspectedIdx !== null && inspectedIdx >= 0 && inspectedIdx < chunks.length
      ? chunks[inspectedIdx]
      : null

  const breakdown = useMemo(() => {
    if (!inspected) return []
    const total = Math.max(1, inspected.downloaded)
    return Object.entries(inspected.lanes)
      .filter(([, bytes]) => bytes > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([laneId, bytes]) => ({
        laneId,
        label: laneLabels.get(laneId) || (laneId === 'other' ? t.usage.byLane.other : laneId),
        pct: Math.round((bytes / total) * 100),
        tone: toneMap.get(laneId)
      }))
  }, [inspected, laneLabels, toneMap, t.usage.byLane.other])

  const moveFocus = (nextIndex: number): void => {
    const clamped = Math.max(0, Math.min(chunks.length - 1, nextIndex))
    setActiveIdx(clamped)
    setFocusedIdx(clamped)
    cellRefs.current[clamped]?.focus()
  }

  return (
    <div className="rounded-lg border border-line/60 bg-elev/25 px-2.5 py-2">
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[9.5px] text-muted">
        <span className="font-medium">{t.detail.laneChunkMap}</span>
        <span className="text-faint tabular" dir="ltr">
          {chunks.filter((c) => c.state === 'completed').length} / {chunks.length}
        </span>
      </div>
      <div
        role="grid"
        aria-label={t.detail.laneChunkMap}
        onMouseLeave={() => setHoveredIdx(null)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setFocusedIdx(null)
          }
        }}
        onKeyDown={(e) => {
          if (chunks.length === 0) return
          const isRtl =
            typeof window !== 'undefined' &&
            window.getComputedStyle(e.currentTarget).direction === 'rtl'
          if (e.key === 'ArrowRight') {
            e.preventDefault()
            moveFocus(safeActiveIdx + (isRtl ? -1 : 1))
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            moveFocus(safeActiveIdx + (isRtl ? 1 : -1))
          } else if (e.key === 'Home') {
            e.preventDefault()
            moveFocus(0)
          } else if (e.key === 'End') {
            e.preventDefault()
            moveFocus(chunks.length - 1)
          }
        }}
      >
        <div role="row" className="flex flex-wrap gap-[2px]">
        {chunks.map((chunk, i) => {
          const pct = Math.max(0, Math.min(100, (chunk.downloaded / Math.max(1, chunk.length)) * 100))
          const tone = chunk.dominantLaneId ? toneMap.get(chunk.dominantLaneId) : undefined
          const isInspected = inspected?.index === chunk.index
          return (
            <div
              key={chunk.index}
              ref={(el) => {
                cellRefs.current[i] = el
              }}
              role="gridcell"
              aria-label={`#${chunk.index + 1}: ${formatBytes(chunk.downloaded)} / ${formatBytes(chunk.length)}`}
              onMouseEnter={() => setHoveredIdx(i)}
              onFocus={() => {
                setActiveIdx(i)
                setFocusedIdx(i)
              }}
              tabIndex={i === safeActiveIdx ? 0 : -1}
              className={cn(
                'relative h-[9px] w-[9px] overflow-hidden rounded-[2px] bg-elev2 outline-none focus-visible:ring-1 focus-visible:ring-brand',
                chunk.state === 'active' && 'ring-1 ring-line2',
                isInspected && 'ring-1 ring-ink'
              )}
            >
              {pct > 0 ? (
                <div
                  className="h-full"
                  style={{
                    width: `${pct}%`,
                    backgroundColor: tone?.solid || 'var(--c-brand)',
                    opacity: chunk.state === 'completed' ? 1 : 0.72
                  }}
                />
              ) : null}
            </div>
          )
        })}
        </div>
      </div>
      <div className="mt-1.5 min-h-[14px] text-[9px] text-faint tabular">
        {inspected ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium text-ink" dir="ltr">
              #{inspected.index + 1} · {formatBytes(inspected.downloaded)} / {formatBytes(inspected.length)}
            </span>
            {breakdown.map((b) => (
              <span key={b.laneId} className="inline-flex items-center gap-1">
                <span
                  className="inline-block h-1.5 w-1.5 rounded-[1px]"
                  style={{ backgroundColor: b.tone?.solid || 'var(--c-brand)' }}
                />
                <span className="truncate"><bdi>{b.label}</bdi></span>
                <span dir="ltr">{b.pct}%</span>
              </span>
            ))}
          </span>
        ) : (
          <span>{t.detail.laneChunkHover}</span>
        )}
      </div>
    </div>
  )
}

export function LaneMonitor({ t, task }: LaneMonitorProps): React.JSX.Element | null {
  const { settings } = useApp()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [light, setLight] = useState<boolean>(() => isLightTheme())
  const rawLanes = task.lanes ?? []
  // Always display the user's latest custom label from General -> Multi-Network.
  const customLabelById = useMemo(() => {
    const map = new Map<string, string>()
    for (const cfg of settings.networkLanes || []) {
      if (cfg.id && cfg.label) map.set(cfg.id, cfg.label)
    }
    return map
  }, [settings.networkLanes])
  const lanes = useMemo(
    () =>
      rawLanes.map((l) => ({
        ...l,
        label: customLabelById.get(l.laneId) || l.label
      })),
    [rawLanes, customLabelById]
  )
  const shareItems = useMemo(() => {
    const active = lanes.filter((l) => l.bytesDownloaded > 0).sort((a, b) => b.bytesDownloaded - a.bytesDownloaded)
    if (!active.length) return []
    const percents = allocatePercents(active.map((l) => l.bytesDownloaded))
    const volumes = formatUnifiedVolumes(active.map((l) => l.bytesDownloaded))
    return active.map((lane, i) => ({
      lane,
      pct: percents[i],
      volume: volumes[i]
    }))
  }, [lanes])

  const [showAdvanced, setShowAdvanced] = useState(false)
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = (): void => setLight(isLightTheme())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  const toneMap = useMemo(
    () => buildLaneToneMap(lanes.map((l) => l.laneId), light),
    [lanes, light]
  )
  const laneLabels = useMemo(
    () => new Map(lanes.map((l) => [l.laneId, l.label])),
    [lanes]
  )

  if (lanes.length === 0) return null

  const toggleLane = (laneId: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(laneId)) next.delete(laneId)
      else next.add(laneId)
      return next
    })
  }

  return (
    <div className="mt-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[10px] font-semibold text-muted">
          <Network size={12} />
          {t.detail.lanesTitle}
        </span>
        <span className="flex items-center gap-1">
          {showAdvanced && task.diskLimited ? (
            <span className="chip border-warn/35! py-0! text-[8.5px]! text-warn!">
              {t.detail.diskLimited}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="chip cursor-pointer py-0! text-[9px]! transition hover:border-brand/40! hover:text-ink!"
            aria-expanded={showAdvanced}
          >
            {showAdvanced ? t.detail.laneSimple : t.detail.laneAdvanced}
          </button>
        </span>
      </div>

      {shareItems.length > 0 ? (
        <div className="rounded-xl border border-line/60 bg-elev/30 px-2.5 py-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-[9.5px] text-muted">
            <span className="font-semibold">{t.detail.laneShareTitle}</span>
            <span className="text-faint tabular" dir="ltr">
              {formatUnifiedVolumes([shareItems.reduce((s, x) => s + x.lane.bytesDownloaded, 0)])[0]}
            </span>
          </div>
          <div className="flex h-2 w-full gap-[2px] overflow-hidden rounded-full bg-elev2/80">
            {shareItems.map(({ lane, pct }) => {
              const tone = toneMap.get(lane.laneId)
              return (
                <div
                  key={lane.laneId}
                  className="h-full transition-[width]"
                  style={{
                    width: `${Math.max(pct, 2)}%`,
                    backgroundColor: tone?.solid || 'var(--c-brand)'
                  }}
                  title={`${lane.label} · ${pct}%`}
                />
              )
            })}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {shareItems.map(({ lane, pct, volume }) => {
              const tone = toneMap.get(lane.laneId)
              return (
                <div
                  key={lane.laneId}
                  className="rounded-lg border border-line/50 bg-panel/45 px-2 py-1.5"
                >
                  <div className="flex items-center gap-1 text-[9.5px]">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: tone?.solid || 'var(--c-brand)' }}
                      aria-hidden="true"
                    />
                    <LaneIcon lane={lane} />
                    <span className="min-w-0 flex-1 truncate font-medium text-ink" title={lane.label}>
                      <bdi>{lane.label}</bdi>
                    </span>
                    <span className="shrink-0 font-semibold text-ink tabular" dir="ltr">
                      {pct}%
                    </span>
                  </div>
                  <div className="mt-0.5 ps-3.5 text-[9.5px] text-faint tabular" dir="ltr">
                    {volume}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {showAdvanced && task.speedHistoryByLane ? (
        <LaneThroughputChart
          t={t}
          lanes={lanes}
          history={task.speedHistoryByLane}
          toneMap={toneMap}
        />
      ) : null}

      {showAdvanced && task.chunkMap && task.chunkMap.length > 0 ? (
        <LaneChunkGrid
          t={t}
          chunks={task.chunkMap}
          laneLabels={laneLabels}
          toneMap={toneMap}
        />
      ) : null}

      <div className="space-y-1.5">
        {lanes.map((lane) => {
          const tone = toneMap.get(lane.laneId)!
          const statusKey =
            lane.vpnBlocked
              ? 'vpnBlocked'
              : lane.disconnected
                ? 'disconnected'
                : lane.noInternet
                  ? 'noInternet'
                  : lane.quotaReached
                    ? 'quotaReached'
                    : lane.taskLimitReached
                      ? 'taskLimitReached'
                      : lane.taskStatus === 'banned-for-task'
                        ? 'banned'
                        : lane.taskStatus === 'completed'
                          ? 'completed'
                          : lane.standby
                            ? 'standby'
                            : lane.health
          const statusReason =
            statusKey === 'vpnBlocked'
              ? t.detail.laneReasons.vpnBlocked
              : statusKey === 'quotaReached'
                ? t.detail.laneReasons.quotaReached
                : statusKey === 'taskLimitReached'
                  ? t.detail.laneReasons.taskLimitReached
                  : statusKey === 'standby'
                    ? t.detail.laneReasons.standby
                    : statusKey === 'noInternet'
                      ? t.detail.laneReasons.noInternet
                      : statusKey === 'disconnected'
                        ? t.detail.laneReasons.disconnected
                        : statusKey === 'cooldown'
                          ? t.detail.laneReasons.cooldown
                          : statusKey === 'banned'
                            ? lane.lastError && /407/.test(lane.lastError)
                              ? t.detail.laneReasons.proxyAuth
                              : t.detail.laneReasons.banned
                            : null
          const statusClass =
            statusKey === 'completed'
              ? 'text-ok'
              : statusKey === 'offline' ||
                  statusKey === 'banned' ||
                  statusKey === 'disconnected' ||
                  statusKey === 'noInternet'
                ? 'text-bad'
                : statusKey === 'cooldown' ||
                    statusKey === 'degraded' ||
                    statusKey === 'quotaReached' ||
                    statusKey === 'vpnBlocked' ||
                    statusKey === 'taskLimitReached'
                  ? 'text-warn'
                  : statusKey === 'standby'
                    ? 'text-muted'
                    : 'text-brand'
          const isOfflineBadge =
            statusKey === 'disconnected' || statusKey === 'offline' || statusKey === 'noInternet'
          const isOpen = expanded.has(lane.laneId)
          const hasStreams = showAdvanced && !!(lane.streams && lane.streams.length > 0)
          const bindText = bindingLabel(t, lane.bindingMode)

          const rowHeaderContent = (
            <>
                <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1 text-[10px]">
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                    {hasStreams ? (
                      isOpen ? (
                        <ChevronDown size={11} className="shrink-0 text-faint" />
                      ) : (
                        <ChevronRight size={11} className="shrink-0 text-faint rtl:rotate-180" />
                      )
                    ) : null}
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px]"
                      style={{ backgroundColor: tone.solid }}
                      aria-hidden="true"
                    />
                    <LaneIcon lane={lane} />
                    <span className="truncate font-medium text-ink">
                      <bdi>{lane.label}</bdi>
                    </span>
                    {lane.ssid ? (
                      <span className="chip border-brand/30! py-0! text-[8.5px]! text-brand!">
                        <bdi>{lane.ssid}</bdi>
                      </span>
                    ) : null}
                    <span className="chip py-0! text-[8.5px]!">
                      {lane.kind === 'proxy' ? t.detail.laneProxy : t.detail.laneDirect}
                    </span>
                    {showAdvanced && bindText ? (
                      <span
                        className={cn(
                          'chip py-0! text-[8.5px]!',
                          lane.bindingMode === 'os-bound' && 'border-ok/30! text-ok!'
                        )}
                      >
                        {bindText}
                      </span>
                    ) : null}
                    {lane.metered ? (
                      <span className="chip border-warn/30! py-0! text-[8.5px]! text-warn!">
                        {t.detail.laneMetered}
                      </span>
                    ) : null}
                    {lane.adapterKind === 'cellular' ? (
                      <span className="chip py-0! text-[8.5px]!">
                        {t.detail.laneSim}
                      </span>
                    ) : lane.isPhone ? (
                      <span className="chip py-0! text-[8.5px]!">
                        {t.detail.lanePhone}
                      </span>
                    ) : null}
                    {lane.cooling ? (
                      <span className="chip border-warn/35! py-0! text-[8.5px]! text-warn! tabular">
                        {t.detail.laneCooling.replace('{mbps}', formatSpeed((lane.coolMbps || 20) * 125_000))}
                      </span>
                    ) : null}
                  </span>
                  {isOfflineBadge ? (
                    <span className="chip inline-flex shrink-0 items-center gap-1 border-bad/40! bg-bad/12! py-0! text-[9px]! font-semibold text-bad!">
                      <WifiOff size={9.5} />
                      <span>{t.detail.laneStates[statusKey]}</span>
                    </span>
                  ) : (
                    <span className={cn('shrink-0 text-[9.5px] font-medium', statusClass)}>
                      {t.detail.laneStates[statusKey]}
                    </span>
                  )}
                </div>

                {statusReason ? (
                  <div className="mt-0.5 text-[8.5px] leading-relaxed text-muted">
                    {statusReason}
                  </div>
                ) : null}

                {lane.modelName || lane.description ? (
                  <div
                    className="mt-0.5 truncate text-[8.5px] text-faint"
                    title={lane.description || lane.modelName}
                    dir="ltr"
                  >
                    {lane.modelName ||
                      friendlyAdapterDescription(lane.description, lane.adapterKind, lane.isPhone)}
                  </div>
                ) : null}

                <div className="progress-track mt-1.5 h-1">
                  <div
                    className="h-full rounded-full transition-[width]"
                    style={{
                      width: `${Math.min(100, Math.max(0, lane.sharePercent))}%`,
                      backgroundColor: statusKey === 'completed' ? 'var(--c-ok)' : tone.solid
                    }}
                  />
                </div>

                <div className="mt-1 flex items-center justify-between gap-2 text-[9px] text-faint tabular" dir="ltr">
                  <span>
                    {formatBytes(lane.bytesDownloaded)} ({lane.sharePercent}%)
                    {showAdvanced && lane.autoTarget ? ` · ${lane.activeChunks}/${lane.autoTarget}` : ''}
                    {showAdvanced && lane.weight !== undefined && lanes.length > 1 ? ` · w ${lane.weight.toFixed(2)}` : ''}
                  </span>
                  <span className="font-medium text-ink">
                    {lane.speedBps > 0 ? formatSpeed(lane.speedBps) : '-'}
                  </span>
                </div>

                {lane.quotaLimit ? (
                  <div className="mt-1 flex items-center gap-2 text-[8.5px] tabular" dir="ltr">
                    <span className={cn('shrink-0', lane.quotaReached ? 'text-bad' : 'text-warn')}>
                      {t.detail.laneQuotaOf
                        .replace('{used}', formatBytes(lane.quotaUsed || 0))
                        .replace('{limit}', formatBytes(lane.quotaLimit))}{' '}
                      ({t.detail.laneQuotaPeriods[lane.quotaPeriod || 'monthly']})
                    </span>
                    <span className="h-1 flex-1 overflow-hidden rounded-full bg-elev2">
                      <span
                        className={cn(
                          'block h-full rounded-full',
                          lane.quotaReached
                            ? 'bg-bad'
                            : ((lane.quotaUsed || 0) / lane.quotaLimit) >= 0.85
                              ? 'bg-warn'
                              : 'bg-brand'
                        )}
                        style={{
                          width: `${Math.min(100, ((lane.quotaUsed || 0) / lane.quotaLimit) * 100)}%`
                        }}
                      />
                    </span>
                  </div>
                ) : lane.quotaUsed && lane.quotaUsed > 0 ? (
                  <div className="mt-0.5 text-[8.5px] text-faint tabular" dir="ltr">
                    {t.detail.laneQuotaUsed.replace('{used}', formatBytes(lane.quotaUsed))} (
                    {t.detail.laneQuotaPeriods[lane.quotaPeriod || 'monthly']})
                  </div>
                ) : null}

                {showAdvanced && lane.meteredLimit ? (
                  <div className="mt-1 flex items-center gap-2 text-[8.5px] text-warn tabular" dir="ltr">
                    <span className="shrink-0">
                      {formatBytes(lane.meteredUsed || 0)} / {formatBytes(lane.meteredLimit)}
                    </span>
                    <span className="h-1 flex-1 overflow-hidden rounded-full bg-elev2">
                      <span
                        className="block h-full rounded-full bg-warn"
                        style={{
                          width: `${Math.min(100, ((lane.meteredUsed || 0) / lane.meteredLimit) * 100)}%`
                        }}
                      />
                    </span>
                  </div>
                ) : null}

                {showAdvanced && (lane.retries > 0 || lane.lastError) ? (
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[8.5px]">
                    {lane.retries > 0 ? (
                      <span className="text-muted tabular">
                        {t.detail.laneRetries.replace('{count}', String(lane.retries))}
                      </span>
                    ) : null}
                    {lane.lastError ? (
                      <span className="truncate text-bad" dir="ltr" title={lane.lastError}>
                        {lane.lastError}
                      </span>
                    ) : null}
                  </div>
                ) : null}
            </>
          )

          return (
            <div
              key={lane.laneId}
              className={cn(
                'overflow-hidden rounded-lg border bg-elev/30 transition-opacity',
                isOfflineBadge ? 'border-bad/40 bg-bad/6' : 'border-line/60',
                lane.disconnected && 'opacity-80'
              )}
            >
              {hasStreams ? (
                <button
                  type="button"
                  onClick={() => toggleLane(lane.laneId)}
                  className="block w-full cursor-pointer px-2.5 py-2 text-start outline-none transition hover:bg-elev/60 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand"
                  aria-expanded={isOpen}
                >
                  {rowHeaderContent}
                </button>
              ) : (
                <div className="block w-full px-2.5 py-2 text-start">
                  {rowHeaderContent}
                </div>
              )}

              {showAdvanced && isOpen && lane.streams && lane.streams.length > 0 ? (
                <div className="divide-y divide-line/50 border-t border-line/50 bg-panel/35 px-2.5 py-1">
                  {lane.streams.map((st) => (
                    <div
                      key={`${st.streamId}-${st.chunkId}-${st.kind}`}
                      className="flex items-center justify-between gap-2 py-1 text-[9px] text-muted tabular"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="text-faint" dir="ltr">
                          #{st.streamId + 1} · {st.chunkId}
                        </span>
                        {st.kind !== 'primary' ? (
                          <span className="chip py-0! text-[8px]!">
                            {t.detail.laneStreamSplit}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-ink" dir="ltr">
                        {formatSpeed(st.speedBps)} · {formatBytes(st.bytesDelivered)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
