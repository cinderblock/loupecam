import { useCallback, useEffect, useState } from 'react'
import { Button, ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import { api } from './api'
import { CaptureSettingsPanel, Controls } from './components/Controls'
import { Gallery } from './components/Gallery'
import { Histogram } from './components/Histogram'
import { Section, Slider, UnitValue } from './components/widgets'
import { exposureParts, formatExposure } from './format'
import { Viewer, type Overlays, type Tool, type ViewerStatus } from './components/Viewer'
import { UpdateBanner, UpdatesPanel } from './components/Updates'
import { CalibrationPanel } from './components/Calibration'
import { roleLabel, useAccess, type AccessState } from './access'
import { AccessPanel, AdminGate, Login, SetupWizard } from './components/Access'
import { RecordButton, RecordPanel } from './components/Record'
import { CastPanel } from './components/Cast'
import { LOCATIONS, planSave } from './storage'
import type { NormRect, ScalePreset } from './types'
import { useCamera } from './useCamera'

type ToastTone = 'info' | 'ok' | 'error'
interface Toast {
  text: string
  tone: ToastTone
}

function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    const s = localStorage.getItem(key)
    return s === null ? initial : (JSON.parse(s) as T)
  })
  const set = useCallback(
    (nv: T) => {
      localStorage.setItem(key, JSON.stringify(nv))
      setV(nv)
    },
    [key],
  )
  return [v, set]
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return !!el.closest('input, select, textarea, button, a, [role="button"], [role="switch"], [role="slider"], [role="radio"], [role="option"], [contenteditable]')
}

export default function App() {
  const access = useAccess()
  const [retrying, setRetrying] = useState(false)
  const info = access.info
  if (!info) {
    return (
      <div className="auth-page">
        <div className="auth-card">
          <h1>LoupeCam</h1>
          {access.error ? (
            <>
              <p>Can't reach the camera server at <code>{location.origin}</code>.</p>
              <p className="hint">Check that LoupeCam is running and reachable on this network, then try again.</p>
              <p className="hint muted">Details: {access.error}</p>
              <div className="row">
                <Button
                  className="ra-btn primary"
                  isDisabled={retrying}
                  onPress={() => {
                    setRetrying(true)
                    access.refresh()
                    window.setTimeout(() => setRetrying(false), 600)
                  }}
                >
                  {retrying ? 'Retrying…' : 'Retry connection'}
                </Button>
              </div>
            </>
          ) : (
            <div className="viewer-status tone-searching">
              <span className="spinner" aria-hidden="true" />
              <span>Connecting to server…</span>
            </div>
          )}
        </div>
      </div>
    )
  }
  if (info.setup === 'required') return <SetupWizard info={info} onDone={access.setInfo} />
  if (!info.role) return <Login info={info} onDone={access.setInfo} />
  // A new role means a new connection (the WebSocket carries the old credentials).
  return <CameraApp key={info.role} access={access} />
}

function CameraApp({ access }: { access: AccessState }) {
  const role = access.info?.role ?? null
  const isAdmin = role === 'admin'
  const canOperate = role === 'operate' || role === 'admin'
  const [tool, setTool] = useState<Tool>('pan')
  const [overlays, setOverlays] = useStored<Overlays>('overlays', { crosshair: false, grid: false, scaleBar: true })
  // Optical magnification between specimen and sensor: objective × camera adapter.
  const [objective, setObjective] = useStored('objective', 10)
  const [adapter, setAdapter] = useStored('adapter', 0.5)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<Toast | null>(null)
  const [galleryVersion, setGalleryVersion] = useState(0)
  const [captureCount, setCaptureCount] = useState(0)

  const flash = useCallback((text: string, tone: ToastTone = 'info') => {
    const next: Toast = { text, tone }
    setToast(next)
    window.setTimeout(() => setToast((t) => (t === next ? null : t)), tone === 'error' ? 7000 : 4000)
  }, [])
  const flashError = useCallback((text: string) => flash(text, 'error'), [flash])
  const cam = useCamera(flashError)
  const dev = cam.state?.device ?? null
  const hardwareRoi = dev?.hardwareRoi ?? false
  const activeTool: Tool = !canOperate || !dev ? 'pan' : tool === 'roi' && !hardwareRoi ? 'pan' : tool

  // When the chosen destination isn't available (and has no fallback), saving is blocked
  // until it's back, or the user chooses to save somewhere else for now. That lasts until
  // the destination is back.
  const [insteadSince, setInsteadSince] = useState<string | null>(null)
  const storageSettings = cam.state?.settings.storage
  const plan = storageSettings ? planSave(storageSettings, cam.storage) : null
  const destinationKey = storageSettings ? `${storageSettings.destination}:${cam.arrivals[storageSettings.destination] ?? 0}` : null
  const saveTo = plan && !plan.target && plan.instead && insteadSince === destinationKey ? plan.instead : undefined
  const saveBlocked = !!plan && !plan.target && !saveTo
  const destination = storageSettings?.destination
  // Worth seeing without opening the settings: files aren't going where the user chose, or
  // won't last.
  const savingTo = plan?.target ?? saveTo
  const saveNote = savingTo === 'memory' ? 'Saving to memory (temporary)' : plan?.missing && savingTo ? `Saving ${LOCATIONS[savingTo].saved} for now` : null

  // The gallery also refreshes when a recording finishes.
  const lastRecording = cam.record?.last?.started ?? ''
  // Calibrated scale presets (refreshed when a calibration step finishes).
  const [scalePresets, setScalePresets] = useState<ScalePreset[]>([])
  const calibAt = cam.calibration?.last?.at
  const serial = dev?.serial
  useEffect(() => {
    if (!serial) return
    api.calibration().then((r) => setScalePresets(r.profile.scale), () => {})
  }, [calibAt, serial])

  const capture = useCallback(async () => {
    if (busy || saveBlocked || !canOperate || !dev) return
    setBusy(true)
    try {
      const c = await api.capture(saveTo)
      flash(`Saved ${c.name}${c.location === 'internal' && destination === 'internal' ? '' : ` ${LOCATIONS[c.location].saved}`} (${c.width}×${c.height}, ${formatExposure(c.exposureUs)})`, 'ok')
      setGalleryVersion((v) => v + 1)
    } catch (e) {
      flash(`Capture failed: ${(e as Error).message}`, 'error')
    } finally {
      setBusy(false)
    }
  }, [busy, saveBlocked, canOperate, dev, flash, saveTo, destination])

  const onRegion = async (t: Tool, r: NormRect) => {
    if (!canOperate) return
    try {
      if (t === 'wb') {
        const { gains } = await api.whiteBalance(r)
        flash(`White balance set: ${gains.map((g) => g.toFixed(2)).join(' / ')}`, 'ok')
      } else if (t === 'roi') {
        if (!hardwareRoi) {
          setTool('pan')
          return
        }
        await api.roi(r)
      } else if (t === 'chart') {
        await api.runCalibration({ step: 'color', region: r })
      }
      setTool('pan')
    } catch (e) {
      flash((e as Error).message, 'error')
    }
  }

  // Keyboard shortcuts (ignored while typing or interacting with a focused control).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'Escape') {
        setTool('pan')
        return
      }
      if (isInteractiveTarget(e.target)) return
      if (e.key === ' ') {
        e.preventDefault()
        capture()
      } else if ((e.key === 'r' || e.key === 'R') && canOperate && dev && hardwareRoi) {
        setTool('roi')
      } else if ((e.key === 'w' || e.key === 'W') && canOperate && dev) {
        setTool('wb')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [capture, canOperate, dev, hardwareRoi])

  // The session ended (expired, or someone changed the access settings): ask again.
  const { refresh } = access
  useEffect(() => {
    if (cam.authNeeded) refresh()
  }, [cam.authNeeded, refresh])
  if (cam.authNeeded) return null

  const st = cam.state
  const s = st?.settings

  const viewerStatus: ViewerStatus | null = !cam.connected
    ? { tone: 'offline', title: 'Reconnecting to server…', detail: 'Waiting for the LoupeCam server to respond.' }
    : st?.status.state === 'searching'
      ? {
          tone: 'searching',
          title: 'Looking for camera…',
          detail: st.status.detail || 'Connect a supported USB microscope camera. LoupeCam detects it automatically.',
        }
      : st?.status.state === 'busy'
        ? { tone: 'busy', title: st.status.detail || 'Camera busy…' }
        : null

  const connState = !cam.connected
    ? { cls: 'offline', label: 'Offline' }
    : st?.status.state === 'streaming'
      ? { cls: 'ok', label: 'Live' }
      : st?.status.state === 'busy'
        ? { cls: 'busy', label: 'Busy' }
        : { cls: 'searching', label: 'Searching' }

  let umPerPixel: number | null = null
  if (dev && s && cam.stats && cam.frame) {
    const fullW = dev.resolutions[0][0]
    const sizeW = dev.resolutions[s.sizeIndex]?.[0] ?? fullW
    const rotated = s.orientation.rotation === 90 || s.orientation.rotation === 270
    const frameAcross = rotated ? cam.stats.height : cam.stats.width
    // A calibrated scale preset, or the nominal pixel size through objective × adapter.
    const preset = scalePresets.find((p) => p.name === s.calibration.scalePreset)
    const umPerSensorPixel = preset ? preset.umPerSensorPixel : dev.pixelSizeUm / (objective * adapter)
    umPerPixel = umPerSensorPixel * (fullW / sizeW) * (frameAcross / cam.frame.width)
  }

  const activeOverlays = (['crosshair', 'grid', 'scaleBar'] as (keyof Overlays)[]).filter((k) => overlays[k])
  const recordPresetLabel = s ? s.record.preset[0].toUpperCase() + s.record.preset.slice(1) : undefined

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-id">
          <strong className="brand">LoupeCam</strong>
          <span className="muted device-label">{dev ? `${dev.model} · ${dev.serial}` : 'No camera'}</span>
        </div>
        <span className="spacer" />
        {cam.stats && (
          <div className="topbar-stats muted mono" aria-label="Live camera telemetry">
            <span>{cam.stats.width}×{cam.stats.height}</span>
            <span aria-hidden="true">·</span>
            <UnitValue value={{ num: cam.stats.fps.toFixed(1), unit: 'fps' }} />
            <span aria-hidden="true">·</span>
            <UnitValue value={exposureParts(cam.stats.exposureUs)} />
            <span aria-hidden="true">·</span>
            <span>{cam.stats.gain.toFixed(2)}×</span>
          </div>
        )}
        <span className={`status-pill ${connState.cls}`} role="status" aria-live="polite">
          <span className="status-dot" aria-hidden="true" />
          <span>{connState.label}</span>
        </span>
        {(access.info?.setup === 'done' || role === 'view') && (
          <span className="role-pill">{role === 'view' ? 'View-only' : roleLabel(role)}</span>
        )}
        {access.info?.session && (
          <Button className="ra-btn" onPress={() => api.logout().then(access.setInfo, (e) => flashError(e.message))}>
            Log out
          </Button>
        )}
      </header>
      {cam.update && <UpdateBanner u={cam.update} admin={isAdmin} onError={flashError} />}
      <main className="main">
        <div className="stage">
          <div className="toolbar" role="toolbar" aria-label="Viewer tools and actions">
            <ToggleButtonGroup
              className="toolbar-group"
              aria-label="Pointer tool"
              selectionMode="single"
              disallowEmptySelection
              selectedKeys={[activeTool === 'chart' ? 'pan' : activeTool]}
              onSelectionChange={(keys) => {
                const next = [...keys][0] as Tool | undefined
                if (next) setTool(next)
              }}
            >
              <ToggleButton id="pan" className="tool-btn" aria-label="Pan and zoom (Escape)">
                Pan / zoom
              </ToggleButton>
              <ToggleButton
                id="roi"
                className="tool-btn"
                isDisabled={!dev || !canOperate || !hardwareRoi}
                aria-label={!hardwareRoi && dev ? 'Draw ROI (unavailable for this camera)' : 'Draw region of interest (R)'}
              >
                Draw ROI
              </ToggleButton>
              <ToggleButton id="wb" className="tool-btn" isDisabled={!dev || !canOperate} aria-label="White-balance region (W)">
                White balance
              </ToggleButton>
            </ToggleButtonGroup>

            <span className="toolbar-sep" aria-hidden="true" />

            <ToggleButtonGroup
              className="toolbar-group"
              aria-label="View overlays"
              selectionMode="multiple"
              isDisabled={!dev}
              selectedKeys={activeOverlays}
              onSelectionChange={(keys) => {
                const set = new Set([...keys].map(String))
                setOverlays({ crosshair: set.has('crosshair'), grid: set.has('grid'), scaleBar: set.has('scaleBar') })
              }}
            >
              <ToggleButton id="crosshair" className="tool-btn">
                Crosshair
              </ToggleButton>
              <ToggleButton id="grid" className="tool-btn">
                Grid
              </ToggleButton>
              <ToggleButton id="scaleBar" className="tool-btn">
                Scale bar
              </ToggleButton>
            </ToggleButtonGroup>
            <span className="spacer" />

            {!canOperate && <span className="hint view-only-note">View-only access</span>}

            <div className="toolbar-actions">
              {canOperate && saveBlocked && storageSettings && !cam.record?.active && (
                <span className="save-blocked" role="status">
                  <span>{LOCATIONS[storageSettings.destination].unavailable}</span>
                  {plan.instead && (
                    <Button className="ra-btn" onPress={() => setInsteadSince(destinationKey)}>
                      Save {LOCATIONS[plan.instead].saved} for now
                    </Button>
                  )}
                </span>
              )}
              {canOperate && saveNote && !cam.record?.active && (
                <span className="save-note" role="status">
                  {saveNote}
                </span>
              )}
              <RecordButton
                status={cam.record}
                mode={s?.record.mode}
                timelapseStills={s?.record.timelapseStills}
                disabled={!dev || !canOperate || saveBlocked}
                location={saveTo}
                onError={flashError}
              />
              <Button className="ra-btn primary" isDisabled={busy || !dev || !canOperate || saveBlocked} aria-label="Capture still (Space)" onPress={capture}>
                {busy ? 'Capturing…' : 'Capture'}
              </Button>
            </div>
          </div>
          <Viewer
            frame={cam.frame}
            tool={activeTool}
            overlays={overlays}
            umPerPixel={umPerPixel}
            onRegion={onRegion}
            onCancelTool={() => setTool('pan')}
            status={viewerStatus}
          />
        </div>
        <aside className="sidebar" aria-label="Camera controls and settings">
          {cam.stats && (
            <div className="histo-wrap">
              <Histogram bins={cam.stats.histogram} clipped={cam.stats.clipped} />
            </div>
          )}
          {s && (
            <Controls
              s={s}
              device={dev}
              stats={cam.stats}
              patch={cam.patch}
              canOperate={canOperate}
              onWhiteBalanceOnce={() => api.whiteBalance(null).catch((e) => flashError(e.message))}
              onClearRoi={() => api.roi(null).catch((e) => flashError(e.message))}
            />
          )}
          {s && (
            <Section title="Capture" summary={`${s.capture.format.toUpperCase()}${s.capture.fullResolution ? ' · Full res' : ''}`}>
              <CaptureSettingsPanel s={s} storage={cam.storage} saveTo={saveTo} patch={cam.patch} canOperate={canOperate} />
            </Section>
          )}
          <Section title="Captures" summary={captureCount > 0 ? String(captureCount) : 'Empty'}>
            <Gallery
              version={`${galleryVersion}:${lastRecording}:${JSON.stringify(cam.arrivals)}`}
              storage={cam.storage}
              canDelete={(location) => isAdmin || (canOperate && location === 'memory')}
              onCount={setCaptureCount}
            />
          </Section>
          {s && (
            <Section title="Recording" summary={cam.record?.active ? 'Recording' : recordPresetLabel} defaultOpen={false}>
              <RecordPanel s={s} device={dev} status={cam.record} patch={cam.patch} canOperate={canOperate} />
            </Section>
          )}
          <Section title="Cast to display" summary={cam.cast ? 'Casting' : 'Camera'} defaultOpen={false}>
            <CastPanel cast={cam.cast} onError={flashError} />
          </Section>
          <Section title="Scale" summary={s?.calibration.scalePreset ?? `${objective.toFixed(objective < 10 ? 1 : 0)}× · ${adapter.toFixed(2)}×`} defaultOpen={false}>
            {s?.calibration.scalePreset ? (
              <p className="hint">Using the calibrated preset “{s.calibration.scalePreset}” (change it under Calibration → Scale).</p>
            ) : (
              <>
                <Slider label="Objective" value={objective} min={0.1} max={100} log format={(v) => `${v.toFixed(v < 10 ? 2 : 0)}×`} onChange={setObjective} />
                <Slider label="Camera adapter" value={adapter} min={0.3} max={2} format={(v) => `${v.toFixed(2)}×`} onChange={setAdapter} />
                <p className="hint">Nominal scale: pixel size ÷ (objective × adapter). For an exact scale, use Calibration → Scale.</p>
              </>
            )}
          </Section>
          {s && (
            <Section title="Calibration" summary={s.calibration.scalePreset ?? undefined} defaultOpen={false}>
              <AdminGate access={access}>
                <CalibrationPanel
                  s={s}
                  device={dev}
                  status={cam.calibration}
                  patch={cam.patch}
                  flash={flash}
                  startChartBox={() => {
                    setTool('chart')
                    flash('Drag a box tightly around the color chart patches.')
                  }}
                />
              </AdminGate>
            </Section>
          )}
          {s && (
            <Section title="About & updates" summary={cam.update?.available ? `v${cam.update.available.version} available` : cam.update ? `v${cam.update.currentVersion}` : undefined} defaultOpen={false}>
              <UpdatesPanel u={cam.update} s={s} patch={cam.patch} admin={isAdmin} />
            </Section>
          )}
          <Section title="Access & security" summary={roleLabel(role)} defaultOpen={false}>
            <AccessPanel access={access} flash={flash} />
          </Section>
          {dev && (
            <Section title="Camera" summary={dev.model} defaultOpen={false}>
              <dl className="info">
                <dt>Model</dt>
                <dd>{dev.model}</dd>
                <dt>Serial</dt>
                <dd className="mono">{dev.serial}</dd>
                <dt>Produced</dt>
                <dd className="mono">{dev.productionDate ?? 'Unknown'}</dd>
                <dt>Firmware</dt>
                <dd className="mono">{dev.firmwareVersion}</dd>
                <dt>Hardware</dt>
                <dd className="mono">{dev.hardwareVersion}</dd>
                <dt>FPGA</dt>
                <dd className="mono">{dev.fpgaVersion}</dd>
                <dt>Pixel size</dt>
                <dd>
                  <UnitValue value={{ num: String(dev.pixelSizeUm), unit: 'µm' }} />
                </dd>
                {cam.stats && (
                  <>
                    <dt>Frames</dt>
                    <dd className="mono">
                      {cam.stats.frames} ({cam.stats.dropped} dropped, {cam.stats.sequenceGaps} lost)
                    </dd>
                    <dt>Sensor max</dt>
                    <dd>
                      <UnitValue value={{ num: cam.stats.maxFps.toFixed(1), unit: 'fps' }} />
                    </dd>
                  </>
                )}
              </dl>
            </Section>
          )}
        </aside>
      </main>
      {toast && (
        <div className={`toast tone-${toast.tone}`} role={toast.tone === 'error' ? 'alert' : 'status'} aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}>
          <span>{toast.text}</span>
          <Button className="ra-btn icon toast-close" aria-label="Dismiss notification" onPress={() => setToast(null)}>
            ✕
          </Button>
        </div>
      )}
    </div>
  )
}
