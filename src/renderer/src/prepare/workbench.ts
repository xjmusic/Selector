/**
 * What the two canvases and the transport share without going through React:
 * the view window, the transport, and one animation-frame loop. React renders
 * when the preparation changes; scrolling, zooming and the moving playhead only
 * ever repaint canvases.
 */
import { Audition } from './audition'
import { centerOn, clampView, fitView, follow, panBy, reveal, showRange, zoomAt, type View } from './view'

export class Workbench {
  readonly audition = new Audition()
  view: View = { startSec: 0, secPerPx: 0.05 }
  detailWidth = 0
  durationSec = 0
  /** True while the pointer is dragging something in the detail view: the view must not jump under the hand. */
  dragging = false
  private fitted = false
  private frame = 0
  private disposed = false
  private readonly painters = new Set<() => void>()
  private readonly unsubscribe: () => void

  constructor() {
    this.unsubscribe = this.audition.subscribe(() => this.invalidate())
  }

  /** Registers something to repaint each frame. Returns the unregister function. */
  onPaint(painter: () => void): () => void {
    this.painters.add(painter)
    this.invalidate()
    return () => this.painters.delete(painter)
  }

  /** Requests one repaint; while the transport runs the loop keeps itself going. */
  invalidate(): void {
    if (this.frame !== 0 || this.disposed) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (this.disposed) return
      const playing = this.audition.playing
      // Nothing to show while the window is hidden; the next invalidate() or visibility change paints again.
      if (!document.hidden) {
        if (playing && !this.dragging) this.applyView(follow(this.view, this.audition.audiblePosition(), this.detailWidth, this.durationSec))
        for (const painter of [...this.painters]) painter()
      }
      if (playing) this.invalidate()
    })
  }

  private applyView(view: View): void {
    if (view.startSec === this.view.startSec && view.secPerPx === this.view.secPerPx) return
    this.view = view
    this.invalidate()
  }

  setView(view: View): void {
    if (this.detailWidth <= 0) return
    this.applyView(clampView(view, this.detailWidth, this.durationSec))
  }

  setDetailWidth(width: number): void {
    this.detailWidth = width
    this.refit()
  }

  setDuration(durationSec: number): void {
    if (!(durationSec > 0) || durationSec === this.durationSec) return
    this.durationSec = durationSec
    this.audition.setKnownDuration(durationSec)
    this.refit()
  }

  /** The first time both the width and the duration are known the whole record is shown; after that the human's zoom is kept. */
  private refit(): void {
    if (this.detailWidth <= 0 || !(this.durationSec > 0)) return
    if (!this.fitted) {
      this.fitted = true
      this.applyView(fitView(this.detailWidth, this.durationSec))
    } else {
      this.applyView(clampView(this.view, this.detailWidth, this.durationSec))
    }
    this.invalidate()
  }

  fit(): void {
    if (this.detailWidth > 0 && this.durationSec > 0) this.applyView(fitView(this.detailWidth, this.durationSec))
  }

  zoom(factor: number, x: number = this.detailWidth / 2): void {
    this.applyView(zoomAt(this.view, x, factor, this.detailWidth, this.durationSec))
  }

  /** Zooms around the playhead when it is on screen, else around the middle. */
  zoomAtPlayhead(factor: number): void {
    const x = (this.audition.audiblePosition() - this.view.startSec) / this.view.secPerPx
    this.zoom(factor, x >= 0 && x <= this.detailWidth ? x : this.detailWidth / 2)
  }

  pan(deltaPx: number): void {
    this.applyView(panBy(this.view, deltaPx, this.detailWidth, this.durationSec))
  }

  center(sec: number): void {
    this.applyView(centerOn(this.view, sec, this.detailWidth, this.durationSec))
  }

  reveal(sec: number): void {
    this.applyView(reveal(this.view, sec, this.detailWidth, this.durationSec))
  }

  showRange(fromSec: number, toSec: number): void {
    if (this.detailWidth > 0) this.applyView(showRange(fromSec, toSec, this.detailWidth, this.durationSec))
  }

  /** Moves the playhead and makes sure it can be seen. */
  seek(sec: number): void {
    this.audition.seek(sec)
    this.reveal(this.audition.position())
    this.invalidate()
  }

  dispose(): void {
    this.disposed = true
    if (this.frame !== 0) cancelAnimationFrame(this.frame)
    this.frame = 0
    this.unsubscribe()
    this.painters.clear()
    this.audition.dispose()
  }
}
