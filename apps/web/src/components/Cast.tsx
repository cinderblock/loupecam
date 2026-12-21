import { useEffect, useState } from 'react'
import { Button, FileTrigger } from 'react-aria-components'
import { api } from '../api'
import { bytesParts } from '../format'
import type { CastInfo } from '../types'
import { TextInput, Timestamp, UnitValue } from './widgets'

// The display page the kiosk opens in a browser for casts it can't render itself
// (PDFs, web pages). It deliberately never uses the camera token: cast content is
// arbitrary, so this page only gets the display token (if one is set), from
// ?displayToken=.
const displayToken = new URLSearchParams(location.search).get('displayToken')

function withDisplayToken(url: string): string {
  return displayToken ? url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(displayToken) : url
}

/** Cast a file or web page to the server's display (the kiosk), from the web UI. */
export function CastPanel({ cast, onError }: { cast: CastInfo | null; onError: (m: string) => void }) {
  const [url, setUrl] = useState('')
  const run = (p: Promise<unknown>) => p.catch((e) => onError(`Cast: ${(e as Error).message}`))
  return (
    <>
      <div className="calib-meta">
        <p className="hint">
          {cast ? (
            <>
              Showing {cast.kind === 'url' ? cast.url : (cast.name ?? `a ${cast.kind}`)}
              {cast.bytes ? (
                <>
                  {' '}(<UnitValue value={bytesParts(cast.bytes)} />)
                </>
              ) : null}
              .
            </>
          ) : (
            'The display currently shows the live camera.'
          )}
        </p>
        {cast?.since && <Timestamp value={cast.since} prefix="Since" />}
      </div>
      <div className="row wrap">
        <FileTrigger
          acceptedFileTypes={['image/*', '.svg', '.pdf', '.html', '.htm']}
          onSelect={(files) => {
            const f = files?.[0]
            if (f) run(api.castFile(f))
          }}
        >
          <Button className="ra-btn">Cast a file…</Button>
        </FileTrigger>
        <Button className="ra-btn" isDisabled={!cast} onPress={() => run(api.stopCasting())}>
          Show camera
        </Button>
      </div>
      <p className="hint">Supports image, SVG, PDF, or HTML files, or a web page URL below.</p>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          if (url.trim()) run(api.castUrl(url.trim()))
        }}
      >
        <TextInput className="grow" type="url" ariaLabel="Web page URL to cast" placeholder="https://example.com" value={url} onChange={setUrl} />
        <Button className="ra-btn" type="submit" isDisabled={!url.trim()}>
          Cast page
        </Button>
      </form>
    </>
  )
}

export function CastPage() {
  const [cast, setCast] = useState<CastInfo | null | undefined>(undefined)
  const [error, setError] = useState(false)

  useEffect(() => {
    const es = new EventSource(withDisplayToken('/api/display/events'))
    es.addEventListener('display', (e) => {
      setCast((JSON.parse((e as MessageEvent).data) as { cast: CastInfo | null }).cast)
      setError(false)
    })
    es.onerror = () => setError(true)
    return () => es.close()
  }, [])

  const back = () => {
    const headers: Record<string, string> = displayToken ? { Authorization: `Bearer ${displayToken}` } : {}
    fetch('/api/display', { method: 'DELETE', headers }).catch(() => {})
  }

  // `id` busts caches and remounts the frame when the same kind is re-cast.
  const content = cast && withDisplayToken(`/api/display/content?v=${cast.id}`)
  return (
    <div className="cast">
      {cast === undefined ? (
        <div className="viewer-status tone-searching">
          <span className="spinner" aria-hidden="true" />
          <span>{error ? 'Cannot reach the camera server…' : 'Connecting to LoupeCam…'}</span>
        </div>
      ) : cast === null ? (
        <div className="cast-empty-card">
          <h2>LoupeCam display</h2>
          <p className="muted">Nothing is being cast.</p>
          <p className="hint">Open Cast to display in LoupeCam to show an image, SVG, PDF, HTML file, or web page here.</p>
        </div>
      ) : cast.kind === 'image' || cast.kind === 'svg' ? (
        <img key={cast.id} className="cast-image" src={content!} alt={cast.name ?? 'Cast image'} />
      ) : cast.kind === 'pdf' ? (
        <iframe key={cast.id} className="cast-frame" src={content! + '#view=FitH'} title={cast.name ?? 'Cast document'} />
      ) : cast.kind === 'html' ? (
        <iframe key={cast.id} className="cast-frame" src={content!} sandbox="allow-scripts" title={cast.name ?? 'Cast page'} />
      ) : (
        <iframe key={cast.id} className="cast-frame" src={cast.url!} title={cast.url!} />
      )}
      {cast && (
        <Button className="ra-btn cast-back" aria-label="Stop casting and return to camera" onPress={back}>
          ✕ Return to camera
        </Button>
      )}
    </div>
  )
}
