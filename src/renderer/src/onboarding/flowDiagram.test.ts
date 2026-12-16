import { describe, expect, it } from 'vitest'
import { pauseWhileUnseen } from './FlowDiagram'

/** An SVG element's SMIL clock, as far as pauseWhileUnseen uses it. */
function fakeSvg() {
  const calls: string[] = []
  let paused = false
  return {
    calls,
    pauseAnimations() {
      calls.push('pause')
      paused = true
    },
    unpauseAnimations() {
      calls.push('unpause')
      paused = false
    },
    animationsPaused: () => paused,
  }
}

describe('FlowDiagram pauseWhileUnseen (issue #16 step 10f)', () => {
  it('pauses the picture while the window cannot be seen and lets it run again when it is shown', () => {
    const svg = fakeSvg()
    let shown = true
    let listener: (() => void) | null = null
    const stop = pauseWhileUnseen(
      svg,
      () => shown,
      (next) => {
        listener = next
        return () => (listener = null)
      },
    )
    // Shown from the start: the animation is left running, untouched.
    expect(svg.calls).toEqual([])
    shown = false
    listener!()
    expect(svg.calls).toEqual(['pause'])
    // Told twice: nothing more.
    listener!()
    expect(svg.calls).toEqual(['pause'])
    shown = true
    listener!()
    expect(svg.calls).toEqual(['pause', 'unpause'])
    stop()
    expect(listener).toBeNull()
  })

  it('mounted in a hidden window, it starts paused', () => {
    const svg = fakeSvg()
    pauseWhileUnseen(
      svg,
      () => false,
      () => () => undefined,
    )
    expect(svg.calls).toEqual(['pause'])
  })
})
