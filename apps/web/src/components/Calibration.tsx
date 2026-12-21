import { useEffect, useState } from 'react'
import { Button, Radio, RadioGroup } from 'react-aria-components'
import { api } from '../api'
import type { CalibrationProfile, CalibrationStatus, DeviceSummary, Light, Patch, ScaleSource, Settings, StepRequest } from '../types'
import { ChipGroup, ConfirmButton, ProgressBar, Segmented, TextInput, Timestamp, Toggle, UnitValue } from './widgets'

interface Props {
  s: Settings
  device: DeviceSummary | null
  status: CalibrationStatus | null
  patch: (p: Patch<Settings>) => void
  /** Switch the viewer to the chart-box tool; the region comes back via onChartRegion. */
  startChartBox: () => void
  flash: (m: string) => void
}

const LINE_PRESETS: [number, string][] = [
  [1000, '1\u00A0mm (ruler)'],
  [500, '0.5\u00A0mm'],
  [100, '0.1\u00A0mm'],
  [10, '10\u00A0µm'],
]

/** Optional calibration: every step is independent and the app works without any. */
export function CalibrationPanel({ s, device, status, patch, startChartBox, flash }: Props) {
  const [profile, setProfile] = useState<CalibrationProfile | null>(null)
  const [targetConnected, setTargetConnected] = useState(false)
  const [gainLight, setGainLight] = useState<Light>('physical')
  const [flatLight, setFlatLight] = useState<Light>('physical')
  const [presetName, setPresetName] = useState('')
  const [scaleKind, setScaleKind] = useState<'lines' | 'screen'>('lines')
  const [spacing, setSpacing] = useState(1000)
  const [diagonalText, setDiagonalText] = useState('24')
  const [screenRes, setScreenRes] = useState('1920x1080')
  const [periodText, setPeriodText] = useState('16')

  const lastAt = status?.last?.at
  useEffect(() => {
    api.calibration().then(
      (r) => {
        setProfile(r.profile)
        setTargetConnected(r.targetConnected)
      },
      () => {},
    )
  }, [lastAt, device?.serial])

  const running = status?.running ?? null
  const run = (req: StepRequest) => api.runCalibration(req).catch((e) => flash((e as Error).message))
  const forget = (section: string) =>
    api.deleteCalibration(section).then(
      () => api.calibration().then((r) => setProfile(r.profile)),
      (e) => flash((e as Error).message),
    )
  const c = s.calibration
  const sizeName = (i: number | string) => {
    const r = device?.resolutions[Number(i)]
    return r ? `${r[0]}×${r[1]}` : `size ${i}`
  }
  const diagonal = Number(diagonalText)
  const period = Math.max(4, Math.round(Number(periodText) || 0))
  const [rw, rh] = screenRes.split(/[x×]/).map(Number)
  const pitchUm = diagonal > 0 && rw > 0 && rh > 0 ? (diagonal * 25400) / Math.hypot(rw, rh) : 0

  const lightChoice = (ariaLabel: string, v: Light, set: (l: Light) => void) => (
    <Segmented
      ariaLabel={ariaLabel}
      value={v}
      options={[
        ['physical', 'Scope light'],
        ['screen', 'Screen target'],
      ]}
      onChange={set}
    />
  )

  return (
    <div className="calibration">
      <p className="hint">Optional. LoupeCam works without calibration; each step improves one thing and can be switched off or forgotten.</p>

      {running ? (
        <div className="calib-running">
          <ProgressBar label={running} detail={status?.message} value={status?.progress ?? 0} />
          <div className="row">
            <Button className="ra-btn" onPress={() => api.cancelCalibration()}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        status?.last && (
          <p className={status.last.ok ? 'calib-ok' : 'calib-err'} role="status">
            {status.last.ok ? '✓' : '✕'} {status.last.summary}
          </p>
        )
      )}

      <div className="calib-target-note">
        <span className={targetConnected ? 'status-pill ok' : 'status-pill'}>
          <span className="status-dot" aria-hidden="true" />
          <span>{targetConnected ? 'Screen target connected' : 'Screen target not open'}</span>
        </span>
        <p className="hint">
          <a href="/target" target="_blank" rel="noreferrer">
            Open the target page
          </a>{' '}
          on a screen placed under the scope (any device can open <code>{location.origin}/target</code>).
        </p>
      </div>

      <h4>1. Black level &amp; defective pixels</h4>
      <p className="hint">Cover the lens, or turn the light off. Takes about 20&nbsp;s.</p>
      <div className="row wrap">
        <Button className="ra-btn" isDisabled={!!running || !device} onPress={() => run({ step: 'dark' })}>
          Measure
        </Button>
        {profile?.dark && (
          <ConfirmButton question="Forget dark calibration?" yes="Forget" onConfirm={() => forget('dark')}>
            Forget
          </ConfirmButton>
        )}
      </div>
      {profile?.dark && (
        <>
          <div className="calib-meta">
            <span className="hint">
              Black {profile.dark.blackLevel.map((b) => b.toFixed(0)).join(' / ')}; defects{' '}
              {Object.entries(profile.dark.defects)
                .map(([k, v]) => `${sizeName(k)}: ${v.length}`)
                .join(', ')}
            </span>
            <Timestamp value={profile.dark.measuredAt} />
          </div>
          <div className="row wrap">
            <Toggle label="Subtract black level" checked={c.blackLevel} onChange={(v) => patch({ calibration: { blackLevel: v } })} />
            <Toggle label="Fix defective pixels" checked={c.defects} onChange={(v) => patch({ calibration: { defects: v } })} />
          </div>
        </>
      )}

      <h4>2. Gain</h4>
      <p className="hint">Point at something plain and evenly lit (paper or a blank slide), or use the screen target. Measures the sensor's real analog gain steps.</p>
      {lightChoice('Gain calibration light source', gainLight, setGainLight)}
      <div className="row wrap">
        <Button className="ra-btn" isDisabled={!!running || !device} onPress={() => run({ step: 'gain', light: gainLight })}>
          Measure
        </Button>
        {profile?.gain && (
          <ConfirmButton question="Forget gain calibration?" yes="Forget" onConfirm={() => forget('gain')}>
            Forget
          </ConfirmButton>
        )}
      </div>
      {profile?.gain && (
        <>
          <div className="calib-meta">
            <span className="hint">
              Stages {profile.gain.stages.map(([, m]) => `${m.toFixed(2)}×`).join(', ')}; linear within {(profile.gain.linearityError * 100).toFixed(1)}%
            </span>
            <Timestamp value={profile.gain.measuredAt} />
          </div>
          <Toggle label="Use measured gain" checked={c.gainStages} onChange={(v) => patch({ calibration: { gainStages: v } })} />
        </>
      )}

      <h4>3. Flat field</h4>
      <p className="hint">
        Removes vignetting, dust shadows, and color shading. Defocus fully on a plain white surface lit the way you work. Measured for the current resolution ({sizeName(s.sizeIndex)}); re-measure if you move the light.
      </p>
      {lightChoice('Flat-field light source', flatLight, setFlatLight)}
      <div className="row wrap">
        <Button className="ra-btn" isDisabled={!!running || !device} onPress={() => run({ step: 'flatField', light: flatLight })}>
          Measure for {sizeName(s.sizeIndex)}
        </Button>
      </div>
      {profile && Object.keys(profile.flatField).length > 0 && (
        <>
          <ul className="calib-list">
            {Object.entries(profile.flatField).map(([k, f]) => (
              <li key={k} className="row">
                <span>
                  {sizeName(k)} <Timestamp value={f.measuredAt} />
                </span>
                <ConfirmButton question={`Forget ${sizeName(k)}?`} yes="Forget" onConfirm={() => forget(`flatField-${k}`)}>
                  Forget
                </ConfirmButton>
              </li>
            ))}
          </ul>
          <Toggle label="Apply flat field" checked={c.flatField} onChange={(v) => patch({ calibration: { flatField: v } })} />
        </>
      )}

      <h4>4. Scale</h4>
      <p className="hint">Calibrates the scale bar for one zoom setting. Repeat for each setting you use, and give each a name.</p>
      <TextInput label="Preset name" value={presetName} placeholder="e.g. 2× zoom" onChange={setPresetName} />
      <Segmented
        ariaLabel="Scale reference"
        value={scaleKind}
        options={[
          ['lines', 'Ruler / micrometer'],
          ['screen', 'Screen grid'],
        ]}
        onChange={setScaleKind}
      />
      {scaleKind === 'lines' ? (
        <>
          <p className="hint">Focus on evenly spaced lines filling the view (several lines visible).</p>
          <ChipGroup label="Line spacing" value={spacing} options={LINE_PRESETS} onChange={setSpacing} />
        </>
      ) : (
        <>
          <p className="hint">Focus on the screen target. Enter the screen's size so the grid pitch is known.</p>
          <div className="calib-grid-fields">
            <TextInput label="Diagonal (in)" type="number" value={diagonalText} onChange={setDiagonalText} />
            <TextInput label="Resolution" value={screenRes} placeholder="1920x1080" onChange={setScreenRes} />
            <TextInput label="Grid every (px)" type="number" value={periodText} onChange={setPeriodText} />
          </div>
          <p className="hint">
            Pixel pitch {pitchUm ? <UnitValue value={{ num: pitchUm.toFixed(1), unit: 'µm' }} /> : '?'}; lines every{' '}
            {pitchUm ? <UnitValue value={{ num: ((pitchUm * period) / 1000).toFixed(2), unit: 'mm' }} /> : '?'}.
          </p>
        </>
      )}
      <div className="row wrap">
        <Button
          className="ra-btn"
          isDisabled={!!running || !device || !presetName.trim() || (scaleKind === 'screen' && !pitchUm)}
          onPress={() => {
            const source: ScaleSource =
              scaleKind === 'lines' ? { source: 'lines', spacingUm: spacing } : { source: 'screen', pixelPitchUm: pitchUm, periodPx: period }
            run({ step: 'scale', name: presetName.trim(), ...source })
          }}
        >
          Measure
        </Button>
      </div>
      <RadioGroup
        className="calib-list"
        aria-label="Active scale preset"
        value={c.scalePreset ?? '__none__'}
        onChange={(v) => patch({ calibration: { scalePreset: v === '__none__' ? null : v } })}
      >
        <Radio value="__none__" className="ra-radio">
          <span className="ra-radio-dot" aria-hidden="true" />
          <span>None (use objective × adapter in Scale above)</span>
        </Radio>
        {profile?.scale.map((p) => (
          <div key={p.name} className="row">
            <Radio value={p.name} className="ra-radio">
              <span className="ra-radio-dot" aria-hidden="true" />
              <span>
                {p.name}: <UnitValue value={{ num: p.umPerSensorPixel.toFixed(3), unit: 'µm/px' }} />
              </span>
            </Radio>
            <ConfirmButton className="icon" ariaLabel={`Forget scale preset ${p.name}`} question="Forget?" yes="Forget" onConfirm={() => forget(`scale-${p.name}`)}>
              ✕
            </ConfirmButton>
          </div>
        ))}
      </RadioGroup>

      <h4>5. Color</h4>
      <p className="hint">Place a 24-patch color chart in view, in focus, and lit as you work. Then draw a box tightly around the patches.</p>
      <div className="row wrap">
        <Button className="ra-btn" isDisabled={!!running || !device} onPress={startChartBox}>
          Draw box around chart
        </Button>
        {profile?.color && (
          <ConfirmButton question="Forget color calibration?" yes="Forget" onConfirm={() => forget('color')}>
            Forget
          </ConfirmButton>
        )}
      </div>
      {profile?.color && (
        <>
          <div className="calib-meta">
            <span className="hint">Fitted, mean error {profile.color.error.toFixed(1)}</span>
            <Timestamp value={profile.color.measuredAt} />
          </div>
          <Toggle label="Use measured color" checked={c.color} onChange={(v) => patch({ calibration: { color: v } })} />
        </>
      )}
    </div>
  )
}
