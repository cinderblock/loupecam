import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { CaptureEntry, Location, StorageStatus } from '../types'
import { bytesParts } from '../format'
import { ConfirmButton, Timestamp, UnitValue } from './widgets'

const BADGES: Record<Exclude<Location, 'internal'>, string> = { usb: 'USB', network: 'Network', memory: 'Memory' }

/** Saved captures, newest first. `version` changes trigger a refresh. */
export function Gallery({
  version,
  storage,
  canDelete,
  onCount,
}: {
  version: number | string
  storage: StorageStatus | null
  canDelete: (location: Location) => boolean
  onCount?: (count: number) => void
}) {
  const [items, setItems] = useState<CaptureEntry[]>([])
  const refresh = useCallback(() => {
    api.captures().then(
      (list) => {
        setItems(list)
        onCount?.(list.length)
      },
      () => {},
    )
  }, [onCount])
  useEffect(refresh, [refresh, version])
  const unreachable = storage?.locations.some((l) => l.state === 'unreachable') && (
    <p className="hint warn">Can’t reach the network share: its files aren’t shown.</p>
  )
  if (!items.length) return unreachable || <p className="hint">No captures yet. Press Capture (or Space) to save a still.</p>
  return (
    <>
    {unreachable}
    <ul className="gallery">
      {items.slice(0, 50).map((c) => {
        const isVideo = c.name.endsWith('.mp4')
        const isRaw = c.name.endsWith('.raw.tiff')
        const url = api.captureUrl(c.name, c.location)
        return (
          <li key={`${c.location}:${c.name}`} className="gallery-item">
            <div className="gallery-main">
              <a
                className="gallery-name mono"
                href={url}
                target="_blank"
                rel="noreferrer"
                aria-label={`${isVideo ? 'Play' : 'Open'} ${c.name}`}
              >
                {c.name}
              </a>
              <span className="gallery-badges">
                {isVideo && <span className="badge">Video</span>}
                {isRaw && <span className="badge">RAW</span>}
                {c.location !== 'internal' && <span className="badge badge-accent">{BADGES[c.location]}</span>}
              </span>
            </div>
            <div className="gallery-meta">
              <Timestamp value={c.modified} />
              <UnitValue value={bytesParts(c.bytes)} className="muted gallery-size" />
              <span className="gallery-actions">
                <a className="gallery-action" href={url} download={c.name} aria-label={`Download ${c.name}`}>
                  Download
                </a>
                {canDelete(c.location) && (
                  <ConfirmButton
                    className="icon"
                    ariaLabel={`Delete ${c.name}`}
                    question="Delete?"
                    yes="Delete"
                    onConfirm={async () => {
                      await api.deleteCapture(c.name, c.location).catch(() => {})
                      refresh()
                    }}
                  >
                    ✕
                  </ConfirmButton>
                )}
              </span>
            </div>
          </li>
        )
      })}
    </ul>
    </>
  )
}
