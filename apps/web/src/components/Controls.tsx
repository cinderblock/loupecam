import { Button } from 'react-aria-components'
import type { DeviceSummary, LiveStats, Location, Patch, Settings, StorageSettings, StorageStatus } from '../types'
import { canDisappear, LOCATIONS, planSave, statusOf } from '../storage'
import { formatBytes, formatExposure, parseExposureUs, parsePercentFraction } from '../format'
import { ChipGroup, Section, Segmented, Slider, Toggle } from './widgets'

interface Props {
  s: Settings
  device: DeviceSummary | null
  stats: LiveStats | null
  patch: (p: Patch<Settings>) => void
  onWhiteBalanceOnce: () => void
  onClearRoi: () => void
  canOperate?: boolean
}

/** The vendor software's default (color temperature 6503 K). */
const DAYLIGHT: [number, number, number] = [1.53, 1.0, 1.71]

export function Controls({ s, device, stats, patch, onWhiteBalanceOnce, onClearRoi, canOperate = true }: Props) {
  const maxGain = device?.maxGain ?? 16
  const resolutions = device?.resolutions ?? []
  const hardwareRoi = device?.hardwareRoi ?? false
  const disabled = !canOperate || !device
  const bitDepthOptions: [8 | 12, string][] =
    device && device.maxBitDepth < 12
      ? [[8, '8-bit']]
      : [
          [8, '8-bit'],
          [12, '12-bit'],
        ]

  const currentRes = resolutions[s.sizeIndex]
  const sensorSummary = currentRes ? `${currentRes[0]}×${currentRes[1]} · ${s.bitDepth}-bit` : 'No camera'
  const wbSummary = s.whiteBalance.mode === 'auto' ? 'Auto' : 'Manual'
  const colorSummary = s.color.monochrome ? 'Monochrome' : s.color.negative ? 'Negative' : s.color.correction ? 'Standard' : 'Uncorrected'
  const toneSummary = typeof s.tone.curve === 'number' ? `Gamma ${s.tone.curve.toFixed(1)}` : s.tone.curve === 'srgb' ? 'sRGB' : 'Linear'
  const orientParts = [
    s.orientation.rotation ? `${s.orientation.rotation}°` : null,
    s.orientation.flipHorizontal ? 'Flip H' : null,
    s.orientation.flipVertical ? 'Flip V' : null,
  ].filter(Boolean)
  const orientSummary = orientParts.length ? orientParts.join(' · ') : '0°'

  return (
    <>
      <Section
        title="Exposure"
        summary={s.autoExposure ? 'Auto' : formatExposure(stats?.exposureUs || s.exposureUs)}
        right={<Toggle label="Auto" checked={s.autoExposure} disabled={disabled} onChange={(v) => patch({ autoExposure: v })} />}
      >
        <Slider
          label="Time"
          value={stats?.exposureUs || s.exposureUs}
          min={50}
          max={2_000_000}
          log
          disabled={disabled || s.autoExposure}
          format={formatExposure}
          parse={parseExposureUs}
          onChange={(v) => patch({ exposureUs: Math.round(v) })}
        />
        <Slider
          label="Gain"
          value={s.gain}
          min={1}
          max={maxGain}
          log
          disabled={disabled || s.autoExposure}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(v) => patch({ gain: v })}
        />
        {s.autoExposure && (
          <>
            <Slider
              label="Target"
              value={s.aeTarget}
              min={0.02}
              max={0.6}
              log
              disabled={disabled}
              format={(v) => `${(v * 100).toFixed(0)}%`}
              parse={parsePercentFraction}
              hint="Mean brightness auto exposure aims for (linear; 18% is mid grey)."
              onChange={(v) => patch({ aeTarget: v })}
            />
            <Slider
              label="Max time"
              value={s.aeMaxExposureUs}
              min={1000}
              max={2_000_000}
              log
              disabled={disabled}
              format={formatExposure}
              parse={parseExposureUs}
              onChange={(v) => patch({ aeMaxExposureUs: Math.round(v) })}
            />
            <Slider
              label="Max gain"
              value={s.aeMaxGain}
              min={1}
              max={maxGain}
              log
              disabled={disabled}
              format={(v) => `${v.toFixed(1)}×`}
              onChange={(v) => patch({ aeMaxGain: v })}
            />
          </>
        )}
        <ChipGroup
          label="Anti-flicker"
          value={s.antiFlicker}
          disabled={disabled}
          options={[
            ['off', 'Off'],
            ['50hz', '50\u00A0Hz'],
            ['60hz', '60\u00A0Hz'],
          ]}
          onChange={(v) => patch({ antiFlicker: v })}
        />
      </Section>

      <Section title="Sensor" summary={sensorSummary}>
        {resolutions.length > 0 ? (
          <ChipGroup
            label="Resolution"
            value={s.sizeIndex}
            disabled={disabled}
            options={resolutions.map(([w, h], i) => [i, `${w}×${h}`] as [number, string])}
            onChange={(v) => patch({ sizeIndex: v, roi: null })}
          />
        ) : (
          <p className="hint">Connect a camera to choose sensor resolution.</p>
        )}
        <div className="chip-field">
          <span className="field-label">Bit depth</span>
          <Segmented
            ariaLabel="Sensor bit depth"
            value={s.bitDepth}
            disabled={disabled || bitDepthOptions.length < 2}
            options={bitDepthOptions}
            onChange={(v) => patch({ bitDepth: v })}
          />
        </div>
        <ChipGroup
          label="Readout speed"
          value={s.speed}
          disabled={disabled}
          hint="Slower readout reduces sensor noise."
          options={[
            [0, 'Slowest'],
            [1, 'Slow'],
            [2, 'Fast'],
            [3, 'Fastest'],
          ]}
          onChange={(v) => patch({ speed: v })}
        />
        {s.sizeIndex > 0 && (
          <Toggle
            label="Binning (sum pixels instead of skipping)"
            checked={s.binning}
            disabled={disabled}
            onChange={(v) => patch({ binning: v })}
          />
        )}
        <div className="row">
          <span className="muted">
            {device && !hardwareRoi
              ? 'ROI: not supported by this camera'
              : `ROI: ${s.roi ? `${s.roi.width}×${s.roi.height} at ${s.roi.x}, ${s.roi.y}` : 'full frame'}`}
          </span>
          {s.roi && hardwareRoi && (
            <Button className="ra-btn" isDisabled={disabled} onPress={onClearRoi}>
              Clear ROI
            </Button>
          )}
        </div>
      </Section>

      <Section
        title="White balance"
        summary={wbSummary}
        right={
          <Segmented
            ariaLabel="White balance mode"
            value={s.whiteBalance.mode}
            disabled={disabled}
            options={[
              ['manual', 'Manual'],
              ['auto', 'Auto'],
            ]}
            onChange={(v) => patch({ whiteBalance: { mode: v } })}
          />
        }
      >
        {(['Red', 'Green', 'Blue'] as const).map((name, i) => (
          <Slider
            key={name}
            label={name}
            value={s.whiteBalance.gains[i]}
            min={0.25}
            max={4}
            log
            disabled={disabled || s.whiteBalance.mode === 'auto'}
            format={(v) => v.toFixed(2)}
            onChange={(v) => {
              const g = [...s.whiteBalance.gains] as [number, number, number]
              g[i] = v
              patch({ whiteBalance: { gains: g } })
            }}
          />
        ))}
        <div className="row wrap">
          <Button className="ra-btn" isDisabled={disabled} onPress={() => patch({ whiteBalance: { mode: 'manual', gains: DAYLIGHT } })}>
            Daylight (6503 K)
          </Button>
          <Button className="ra-btn" isDisabled={disabled} onPress={onWhiteBalanceOnce}>
            Auto once
          </Button>
        </div>
        <p className="hint">Auto once balances across the full frame. For a specific area, pick White balance in the toolbar and drag over something white or grey.</p>
      </Section>

      <Section title="Color" summary={colorSummary} defaultOpen={false}>
        <Toggle label="Color correction matrix" checked={s.color.correction} disabled={!canOperate} onChange={(v) => patch({ color: { correction: v } })} />
        <Slider label="Saturation" value={s.color.saturation} min={0} max={2} disabled={!canOperate} onChange={(v) => patch({ color: { saturation: v } })} />
        <Slider label="Hue" value={s.color.hue} min={-180} max={180} step={1} disabled={!canOperate} format={(v) => `${v.toFixed(0)}°`} onChange={(v) => patch({ color: { hue: v } })} />
        <div className="row wrap">
          <Toggle label="Monochrome" checked={s.color.monochrome} disabled={!canOperate} onChange={(v) => patch({ color: { monochrome: v } })} />
          <Toggle label="Negative" checked={s.color.negative} disabled={!canOperate} onChange={(v) => patch({ color: { negative: v } })} />
        </div>
      </Section>

      <Section title="Tone" summary={toneSummary} defaultOpen={false}>
        <ChipGroup
          label="Curve"
          value={typeof s.tone.curve === 'number' ? 'gamma' : s.tone.curve}
          disabled={!canOperate}
          options={[
            ['srgb', 'sRGB'],
            ['linear', 'Linear'],
            ['gamma', 'Gamma'],
          ]}
          onChange={(v) => patch({ tone: { curve: v === 'gamma' ? 2.2 : v } })}
        />
        {typeof s.tone.curve === 'number' && <Slider label="Gamma" value={s.tone.curve} min={0.5} max={4} disabled={!canOperate} onChange={(v) => patch({ tone: { curve: v } })} />}
        <Slider label="Brightness" value={s.tone.brightness} min={-0.5} max={0.5} disabled={!canOperate} onChange={(v) => patch({ tone: { brightness: v } })} />
        <Slider label="Contrast" value={s.tone.contrast} min={-1} max={1} disabled={!canOperate} onChange={(v) => patch({ tone: { contrast: v } })} />
        <Slider
          label="Black point"
          value={s.tone.blackPoint}
          min={0}
          max={0.5}
          disabled={!canOperate}
          format={(v) => `${(v * 100).toFixed(1)}%`}
          parse={parsePercentFraction}
          onChange={(v) => patch({ tone: { blackPoint: Math.min(v, s.tone.whitePoint - 0.01) } })}
        />
        <Slider
          label="White point"
          value={s.tone.whitePoint}
          min={0.05}
          max={1}
          disabled={!canOperate}
          format={(v) => `${(v * 100).toFixed(1)}%`}
          parse={parsePercentFraction}
          onChange={(v) => patch({ tone: { whitePoint: Math.max(v, s.tone.blackPoint + 0.01) } })}
        />
        <Slider
          label="Black level"
          value={s.tone.blackLevel}
          min={0}
          max={512}
          step={1}
          disabled={!canOperate}
          hint="Sensor offset subtracted before processing (12-bit units)."
          onChange={(v) => patch({ tone: { blackLevel: Math.round(v) } })}
        />
      </Section>

      <Section title="Orientation" summary={orientSummary} defaultOpen={false}>
        <div className="row wrap">
          <Toggle label="Flip horizontal" checked={s.orientation.flipHorizontal} disabled={!canOperate} onChange={(v) => patch({ orientation: { flipHorizontal: v } })} />
          <Toggle label="Flip vertical" checked={s.orientation.flipVertical} disabled={!canOperate} onChange={(v) => patch({ orientation: { flipVertical: v } })} />
        </div>
        <div className="chip-field">
          <span className="field-label">Rotation</span>
          <Segmented
            ariaLabel="Image rotation"
            value={s.orientation.rotation}
            disabled={!canOperate}
            options={[
              [0, '0°'],
              [90, '90°'],
              [180, '180°'],
              [270, '270°'],
            ]}
            onChange={(v) => patch({ orientation: { rotation: v } })}
          />
        </div>
      </Section>

      <Section title="Preview" summary={`${s.preview.maxWidth === 4912 ? 'Full' : `${s.preview.maxWidth}\u00A0px`} · ${s.preview.maxFps}\u00A0fps`} defaultOpen={false}>
        <ChipGroup
          label="Max width"
          value={s.preview.maxWidth}
          disabled={!canOperate}
          options={[
            [640, '640\u00A0px'],
            [1280, '1280\u00A0px'],
            [1920, '1920\u00A0px'],
            [2560, '2560\u00A0px'],
            [4912, 'Full'],
          ]}
          onChange={(v) => patch({ preview: { maxWidth: v } })}
        />
        <Slider label="Quality" value={s.preview.jpegQuality} min={30} max={98} step={1} disabled={!canOperate} onChange={(v) => patch({ preview: { jpegQuality: Math.round(v) } })} />
        <Slider
          label="Max fps"
          value={s.preview.maxFps}
          min={1}
          max={60}
          step={1}
          disabled={!canOperate}
          format={(v) => `${v.toFixed(0)}\u00A0fps`}
          onChange={(v) => patch({ preview: { maxFps: Math.round(v) } })}
        />
        <ChipGroup
          label="Demosaic"
          value={s.preview.demosaic}
          disabled={!canOperate}
          hint="Superpixel is fastest (half resolution); Malvar-He-Cutler is sharpest."
          options={[
            ['superpixel', 'Superpixel'],
            ['bilinear', 'Bilinear'],
            ['mhc', 'Malvar-He-Cutler'],
          ]}
          onChange={(v) => patch({ preview: { demosaic: v } })}
        />
      </Section>
    </>
  )
}

/** Where captures and recordings go. Hidden when the server has only one place. */
function SaveTo({
  s,
  storage,
  saveTo,
  patch,
  canOperate,
}: {
  s: Settings
  storage: StorageStatus
  saveTo?: Location
  patch: (p: Patch<Settings>) => void
  canOperate: boolean
}) {
  const { destination, fallback } = s.storage
  const places = storage.locations.map((l) => l.location)
  if (places.length < 2 && places[0] === destination) return null

  const plan = planSave(s.storage, storage)
  const target = plan.target ?? saveTo
  const shown = target ?? destination
  const free = statusOf(storage, shown)?.freeBytes ?? null
  const unavailable = LOCATIONS[destination].unavailable
  const parts: string[] = []
  if (!target) parts.push(`${unavailable}: capturing and recording are stopped.`)
  else if (plan.missing) parts.push(`${unavailable}: saving ${LOCATIONS[target].saved} until it's back.`)
  if (target && free !== null) {
    const minutes = Math.floor((free * 8) / (s.record.bitrateKbps * 1000) / 60)
    const length = minutes < 1 ? 'under 1\u00A0min' : `about ${minutes}\u00A0min`
    const video = shown === 'memory' && s.record.mode === 'video' && free > 0 ? `, ${length} of video` : ''
    parts.push(`${formatBytes(free)} free${video}.`)
  }
  if (target === 'memory') parts.push('Files are lost when this device restarts or loses power: download them first.')

  const fallbacks: [StorageSettings['fallback'] | 'none', string][] = [['none', 'Stop and tell me']]
  if (places.includes('internal')) fallbacks.push(['internal', 'Save on this device'])
  if (places.includes('memory')) fallbacks.push(['memory', 'Save to memory'])
  return (
    <>
      <ChipGroup
        label="Save to"
        disabled={!canOperate}
        value={destination}
        options={places.map((l) => [l, LOCATIONS[l].choice])}
        onChange={(v) => patch({ storage: { destination: v } })}
      />
      {parts.length > 0 && <p className={plan.missing || free === 0 || target === 'memory' ? 'hint warn' : 'hint'}>{parts.join(' ')}</p>}
      {canDisappear(destination) && fallbacks.length > 1 && (
        <ChipGroup
          label={destination === 'usb' ? 'If there’s no stick' : 'If it can’t be reached'}
          disabled={!canOperate}
          value={fallback ?? 'none'}
          options={fallbacks as [string, string][]}
          onChange={(v) => patch({ storage: { fallback: v === 'none' ? null : (v as StorageSettings['fallback']) } })}
        />
      )}
      {canDisappear(destination) && fallback === 'memory' && target !== 'memory' && (
        <p className="hint warn">Files saved to memory are lost when this device restarts or loses power.</p>
      )}
    </>
  )
}

export function CaptureSettingsPanel({
  s,
  storage,
  saveTo,
  patch,
  canOperate = true,
}: {
  s: Settings
  storage: StorageStatus | null
  /** Where captures go for now, when the chosen destination isn't available. */
  saveTo?: Location
  patch: (p: Patch<Settings>) => void
  canOperate?: boolean
}) {
  const c = s.capture
  return (
    <>
      {storage && <SaveTo s={s} storage={storage} saveTo={saveTo} patch={patch} canOperate={canOperate} />}
      <div className="chip-field">
        <span className="field-label">Format</span>
        <Segmented
          ariaLabel="Capture file format"
          value={c.format}
          disabled={!canOperate}
          options={[
            ['png', 'PNG'],
            ['tiff', 'TIFF'],
            ['jpeg', 'JPEG'],
          ]}
          onChange={(v) => patch({ capture: { format: v } })}
        />
      </div>
      {c.format === 'jpeg' ? (
        <Slider label="Quality" value={c.jpegQuality} min={50} max={100} step={1} disabled={!canOperate} onChange={(v) => patch({ capture: { jpegQuality: Math.round(v) } })} />
      ) : (
        <Toggle label="16 bits per channel" checked={c.sixteenBit} disabled={!canOperate} onChange={(v) => patch({ capture: { sixteenBit: v } })} />
      )}
      <Toggle label="Full resolution" checked={c.fullResolution} disabled={!canOperate} onChange={(v) => patch({ capture: { fullResolution: v } })} />
      <Toggle label="Also save raw sensor data (TIFF)" checked={c.saveRaw} disabled={!canOperate} onChange={(v) => patch({ capture: { saveRaw: v } })} />
      <ChipGroup
        label="Demosaic"
        value={c.demosaic}
        disabled={!canOperate}
        hint="Malvar-He-Cutler gives the sharpest stills; Superpixel is half resolution."
        options={[
          ['mhc', 'Malvar-He-Cutler'],
          ['bilinear', 'Bilinear'],
          ['superpixel', 'Superpixel'],
        ]}
        onChange={(v) => patch({ capture: { demosaic: v } })}
      />
    </>
  )
}
