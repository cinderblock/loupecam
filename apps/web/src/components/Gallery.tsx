import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { CaptureEntry } from '../types'
import { bytesParts } from '../format'
import { ConfirmButton, Timestamp, UnitValue } from './widgets'

/** Saved captures, newest first. `version` changes trigger a refresh. */
export function Gallery({
  version,
  canDelete,
  onCount,
}: {
  version: number | string
  canDelete: boolean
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
  if (!items.length) return <p className="hint">No captures yet. Press Capture (or Space) to save a still.</p>
  return (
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
                {c.location === 'usb' && <span className="badge badge-accent">USB</span>}
              </span>
            </div>
            <div className="gallery-meta">
              <Timestamp value={c.modified} />
              <UnitValue value={bytesParts(c.bytes)} className="muted gallery-size" />
              <span className="gallery-actions">
                <a className="gallery-action" href={url} download={c.name} aria-label={`Download ${c.name}`}>
                  Download
                </a>
                {canDelete && (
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
  )
}
