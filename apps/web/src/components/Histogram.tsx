import { useEffect, useRef } from 'react'

/** Luma histogram (display space), log-compressed so small populations stay visible. */
export function Histogram({ bins, clipped }: { bins: number[]; clipped: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const hasClipping = clipped > 0.001
  const clipPct = (clipped * 100).toFixed(1)

  useEffect(() => {
    const c = ref.current!
    const dpr = window.devicePixelRatio || 1
    const w = (c.width = c.clientWidth * dpr)
    const h = (c.height = c.clientHeight * dpr)
    const g = c.getContext('2d')!
    g.clearRect(0, 0, w, h)
    if (!bins.length) return
    const max = Math.log1p(Math.max(...bins))
    const bw = w / bins.length
    g.fillStyle = '#8fa4b8'
    bins.forEach((n, i) => {
      const bh = max > 0 ? (Math.log1p(n) / max) * h : 0
      g.fillRect(i * bw, h - bh, Math.max(1, bw - dpr), bh)
    })
    if (hasClipping) {
      g.fillStyle = '#e5484d'
      g.fillRect(w - 3 * dpr, 0, 3 * dpr, h)
    }
  }, [bins, hasClipping])

  return (
    <div className="histo-box">
      <div className="histo-head">
        <span className="histo-title">Histogram</span>
        {hasClipping ? (
          <span className="histo-clip warn-badge mono">{clipPct}% clipped</span>
        ) : (
          <span className="muted histo-ok">No clipping</span>
        )}
      </div>
      <canvas
        className="histogram"
        ref={ref}
        role="img"
        aria-label={hasClipping ? `Brightness histogram: ${clipPct}% of pixels clipped at white` : 'Brightness histogram: no clipped highlights'}
      />
    </div>
  )
}
