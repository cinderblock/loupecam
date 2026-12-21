import { useState } from 'react'
import { Button } from 'react-aria-components'
import { api } from '../api'
import type { Patch, Settings, UpdateStatus } from '../types'
import { ChipGroup, Timestamp, Toggle } from './widgets'

/** Banner shown when a newer release exists. */
export function UpdateBanner({ u, admin, onError }: { u: UpdateStatus; admin: boolean; onError: (m: string) => void }) {
  const [dismissed, setDismissed] = useState<string | null>(null)
  const rel = u.available
  if (!rel || dismissed === rel.version) return null
  return (
    <div className="update-banner" role="region" aria-label="Software update">
      <span>
        LoupeCam <strong>{rel.version}</strong> is available (you have {u.currentVersion}).{' '}
        <a href={rel.url} target="_blank" rel="noreferrer">
          Release notes
        </a>
      </span>
      <span className="spacer" />
      {!admin ? (
        <span className="muted">Sign in as admin under Access &amp; security to install.</span>
      ) : u.enabled && rel.installable ? (
        <Button className="ra-btn primary" isDisabled={u.installing} onPress={() => api.installUpdate().catch((e) => onError(e.message))}>
          {u.installing ? 'Installing…' : 'Update and restart'}
        </Button>
      ) : !u.enabled ? (
        <span className="muted">Use File → Check for Updates in the desktop app</span>
      ) : (
        <span className="muted">No build for this platform; download manually</span>
      )}
      <Button className="ra-btn" onPress={() => setDismissed(rel.version)}>
        Later
      </Button>
    </div>
  )
}

export function UpdatesPanel({ u, s, patch, admin }: { u: UpdateStatus | null; s: Settings; patch: (p: Patch<Settings>) => void; admin: boolean }) {
  const [checking, setChecking] = useState(false)
  if (!u) return null
  return (
    <>
      <div className="row">
        <span className="mono">Version {u.currentVersion}</span>
        {u.enabled && (
          <Button
            className="ra-btn"
            isDisabled={checking || u.checking}
            onPress={async () => {
              setChecking(true)
              await api.checkUpdate().catch(() => {})
              setChecking(false)
            }}
          >
            {checking || u.checking ? 'Checking…' : 'Check now'}
          </Button>
        )}
      </div>
      {u.enabled ? (
        <>
          {!admin && <p className="hint">Sign in as admin under Access &amp; security to change update settings.</p>}
          <Toggle
            disabled={!admin}
            label="Install updates automatically"
            checked={s.updates.autoInstall}
            onChange={(v) => patch({ updates: { autoInstall: v } })}
            hint="When off, you are notified and choose when to update."
          />
          <ChipGroup
            disabled={!admin}
            label="Check every"
            value={s.updates.checkIntervalHours}
            options={[
              [1, '1\u00A0hour'],
              [6, '6\u00A0hours'],
              [24, 'Day'],
              [168, 'Week'],
            ]}
            onChange={(v) => patch({ updates: { checkIntervalHours: v } })}
          />
          <div className="calib-meta">
            <span className="hint">
              {u.available ? `Version ${u.available.version} is available.` : u.lastCheck ? 'Up to date.' : 'Not checked yet.'}
            </span>
            {u.lastCheck && <Timestamp value={u.lastCheck} prefix="Checked" />}
            {u.available?.publishedAt && <Timestamp value={u.available.publishedAt} prefix="Released" />}
          </div>
          {u.lastError && <p className="hint warn">Last check failed: {u.lastError}</p>}
        </>
      ) : (
        <p className="hint">Self-updates are disabled on this server. If you are using the desktop app, use File → Check for Updates.</p>
      )}
    </>
  )
}
