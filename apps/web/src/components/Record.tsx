import { useEffect, useState } from 'react'
import { Button } from 'react-aria-components'
import { api } from '../api'
import { bytesParts, formatBitrate, formatDuration, formatInterval, parseBitrateKbps, parseIntervalSeconds } from '../format'
import type { DeviceSummary, Location, Patch, RecordMode, RecordPreset, RecordSettings, RecordStatus, Settings } from '../types'
import { LOCATIONS } from '../storage'
import { ChipGroup, Segmented, Slider, Timestamp, Toggle, UnitValue } from './widgets'

type Presets = Partial<Record<RecordPreset, RecordSettings>>

const PRESETS: [Exclude<RecordPreset, 'custom'>, string, string][] = [
  ['smooth', 'Smooth', 'High frame rate at the current stream size.'],
  ['detailed', 'Detailed', 'A larger stream size, up to 1920×1080, at a lower frame rate.'],
  ['timelapse', 'Timelapse', 'A frame every few seconds, played back fast.'],
]

const SIZES: [number, number][] = [
  [640, 480],
  [1280, 960],
  [1920, 1080],
  [2560, 1920],
  [3840, 2160],
]

/** The usual size limits, plus the current one if it's something else. */
function sizeOptions(r: RecordSettings): [string, string][] {
  const sizes = SIZES.some(([w, h]) => w === r.maxWidth && h === r.maxHeight) ? SIZES : [...SIZES, [r.maxWidth, r.maxHeight] as [number, number]]
  return sizes.map(([w, h]) => [`${w}x${h}`, `${w}×${h}`])
}

/** Why video can't be recorded, and what still works. */
const noEncoderText = (why: string) =>
  `${why} To save a timelapse as images, choose Timelapse in Recording and turn on “Also save each frame as a still.”`

/** The toolbar's record / stop button, with the elapsed time while recording. */
export function RecordButton({
  status,
  mode = 'video',
  timelapseStills = false,
  disabled,
  location,
  onError,
}: {
  status: RecordStatus | null
  mode?: RecordMode
  timelapseStills?: boolean
  disabled: boolean
  location?: Location
  onError: (m: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const active = status?.active
  // Still pressable when there's no encoder, so pressing it can say why.
  const blocked = !active && (mode === 'video' || !timelapseStills) ? (status?.encoderMissing ?? null) : null

  const toggle = async () => {
    if (blocked) return onError(noEncoderText(blocked))
    setBusy(true)
    try {
      if (active) await api.stopRecording()
      else await api.startRecording(undefined, location)
    } catch (e) {
      onError(`Recording: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button
      className={active ? 'ra-btn record active' : blocked ? 'ra-btn record unavailable' : 'ra-btn record'}
      isDisabled={busy || (disabled && !active)}
      aria-label={
        active
          ? `Stop recording (${formatDuration(active.seconds)} elapsed)`
          : blocked
            ? 'Record (unavailable: no video encoder)'
            : 'Start recording'
      }
      onPress={toggle}
    >
      <span className="record-dot" aria-hidden="true" />
      <span className="mono">{active ? `${formatDuration(active.seconds)} · Stop` : busy ? 'Starting…' : 'Record'}</span>
    </Button>
  )
}

/** Record settings: presets plus the individual knobs. */
export function RecordPanel({
  s,
  device,
  status,
  patch,
  canOperate = true,
}: {
  s: Settings
  device: DeviceSummary | null
  status: RecordStatus | null
  patch: (p: Patch<Settings>) => void
  canOperate?: boolean
}) {
  const [presets, setPresets] = useState<Presets>({})
  useEffect(() => {
    api.record().then((r) => setPresets(r.presets), () => {})
  }, [])
  const r = s.record
  // Editing a knob makes the settings custom.
  const set = (p: Partial<RecordSettings>) => patch({ record: { ...p, preset: 'custom' } })
  const recording = !!status?.active
  const resolutions = device?.resolutions ?? []
  return (
    <>
      {status?.encoderMissing && <p className="hint warn">{noEncoderText(status.encoderMissing)}</p>}
      <Segmented
        ariaLabel="Recording preset"
        value={r.preset}
        disabled={!canOperate}
        options={PRESETS.map(([p, label]) => [p, label] as [RecordPreset, string])}
        onChange={(p) => {
          const next = presets[p]
          if (next) patch({ record: next })
        }}
      />
      <p className="hint">{PRESETS.find(([p]) => p === r.preset)?.[2] ?? 'Custom settings.'}</p>
      <Segmented
        ariaLabel="Recording mode"
        value={r.mode}
        disabled={!canOperate}
        options={[
          ['video', 'Video'],
          ['timelapse', 'Timelapse'],
        ]}
        onChange={(v) => set({ mode: v })}
      />
      {r.mode === 'video' ? (
        <Slider
          label="Max fps"
          value={r.maxFps}
          min={1}
          max={60}
          step={1}
          disabled={!canOperate}
          format={(v) => `${v.toFixed(0)}\u00A0fps`}
          onChange={(v) => set({ maxFps: Math.round(v) })}
        />
      ) : (
        <>
          <Slider
            label="Every"
            value={r.timelapseIntervalS}
            min={0.5}
            max={3600}
            log
            disabled={!canOperate}
            format={formatInterval}
            parse={parseIntervalSeconds}
            onChange={(v) => set({ timelapseIntervalS: v })}
          />
          <Slider
            label="Playback"
            value={r.timelapseFps}
            min={1}
            max={60}
            step={1}
            disabled={!canOperate}
            format={(v) => `${v.toFixed(0)}\u00A0fps`}
            onChange={(v) => set({ timelapseFps: Math.round(v) })}
          />
          <Toggle label="Also save each frame as a still" checked={r.timelapseStills} disabled={!canOperate} onChange={(v) => set({ timelapseStills: v })} />
        </>
      )}
      <ChipGroup
        label="Max size"
        value={`${r.maxWidth}x${r.maxHeight}`}
        disabled={!canOperate}
        options={sizeOptions(r)}
        onChange={(v) => {
          const [w, h] = v.split('x').map(Number)
          set({ maxWidth: w, maxHeight: h })
        }}
      />
      <ChipGroup
        label="Stream"
        value={r.streamSizeIndex ?? -1}
        disabled={!canOperate}
        options={[[-1, 'Keep current'] as [number, string]].concat(resolutions.map(([w, h], i) => [i, `${w}×${h}`] as [number, string]))}
        onChange={(v) => set({ streamSizeIndex: v < 0 ? null : v })}
      />
      <Slider
        label="Bitrate"
        value={r.bitrateKbps}
        min={500}
        max={50_000}
        log
        disabled={!canOperate}
        format={formatBitrate}
        parse={parseBitrateKbps}
        onChange={(v) => set({ bitrateKbps: Math.round(v) })}
      />
      {recording && <p className="hint">Changes apply to the next recording.</p>}
      {status?.endedBy === 'full' && status.last && !status.active && (
        <p className="hint warn">The last recording stopped because {LOCATIONS[status.last.location].full}.</p>
      )}
      {status?.error && <p className="hint warn">Last recording failed: {status.error}</p>}
      {status?.last && !status.active && (
        <p className="hint record-last">
          <span>
            Last: {status.last.name ?? `${status.last.stills} stills`} · {formatDuration(status.last.seconds)} · {status.last.frames} frames
            {status.last.bytes ? (
              <>
                {' '}· <UnitValue value={bytesParts(status.last.bytes)} />
              </>
            ) : null}
          </span>
          <Timestamp value={status.last.started} />
        </p>
      )}
    </>
  )
}
