import { describe, expect, it } from 'vitest'
import { Spectrum, binToHz, fftInPlace, hannWindow, hzToBin, ifftInPlace, magnitudes, powers } from './fft'
import { seededRandom } from './util'

function directDft(re: ArrayLike<number>, im: ArrayLike<number>): { re: number[]; im: number[] } {
  const n = re.length
  const outRe: number[] = []
  const outIm: number[] = []
  for (let k = 0; k < n; k++) {
    let sr = 0
    let si = 0
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n
      sr += re[t] * Math.cos(a) - im[t] * Math.sin(a)
      si += re[t] * Math.sin(a) + im[t] * Math.cos(a)
    }
    outRe.push(sr)
    outIm.push(si)
  }
  return { re: outRe, im: outIm }
}

describe('fft', () => {
  it.each([2, 4, 8, 64, 256])('matches a direct DFT for complex input, N=%i', (n) => {
    const rand = seededRandom(n)
    const re = new Float64Array(n)
    const im = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      re[i] = rand() * 2 - 1
      im[i] = rand() * 2 - 1
    }
    const expected = directDft(re, im)
    fftInPlace(re, im)
    for (let k = 0; k < n; k++) {
      expect(re[k]).toBeCloseTo(expected.re[k], 9)
      expect(im[k]).toBeCloseTo(expected.im[k], 9)
    }
  })

  it('satisfies Parseval and round-trips through the inverse', () => {
    const n = 1024
    const rand = seededRandom(7)
    const re = new Float64Array(n)
    const im = new Float64Array(n)
    for (let i = 0; i < n; i++) re[i] = rand() * 2 - 1
    const original = re.slice()
    let timeEnergy = 0
    for (let i = 0; i < n; i++) timeEnergy += re[i] * re[i]
    fftInPlace(re, im)
    let freqEnergy = 0
    for (let i = 0; i < n; i++) freqEnergy += re[i] * re[i] + im[i] * im[i]
    expect(freqEnergy / n).toBeCloseTo(timeEnergy, 8)
    ifftInPlace(re, im)
    for (let i = 0; i < n; i++) {
      expect(re[i]).toBeCloseTo(original[i], 10)
      expect(im[i]).toBeCloseTo(0, 10)
    }
  })

  it('puts a sinusoid in the right bin and accepts Float32Array', () => {
    const n = 512
    const re = new Float32Array(n)
    const im = new Float32Array(n)
    for (let i = 0; i < n; i++) re[i] = Math.cos((2 * Math.PI * 37 * i) / n)
    fftInPlace(re, im)
    const mag = new Float32Array(n / 2 + 1)
    magnitudes(re, im, mag)
    for (let k = 0; k <= n / 2; k++) expect(mag[k]).toBeCloseTo(k === 37 ? n / 2 : 0, 2)
    const pow = new Float64Array(n / 2 + 1)
    powers(re, im, pow)
    expect(pow[37]).toBeCloseTo((n / 2) ** 2, 0)
  })

  it('rejects sizes that are not powers of two', () => {
    expect(() => fftInPlace(new Float64Array(12), new Float64Array(12))).toThrow()
    expect(() => fftInPlace(new Float64Array(8), new Float64Array(4))).toThrow()
    expect(() => new Spectrum(100)).toThrow()
  })

  it('builds a periodic Hann window that overlap-adds to one', () => {
    const w = hannWindow(64)
    expect(w[0]).toBe(0)
    expect(w[32]).toBeCloseTo(1, 6)
    for (let i = 0; i < 32; i++) expect(w[i] + w[i + 32]).toBeCloseTo(1, 6)
    expect(hannWindow(64)).toBe(w)
  })

  it.each([8, 64, 1024])('Spectrum (half-size real FFT) matches a direct DFT of the windowed frame, N=%i', (n) => {
    const rand = seededRandom(n + 1)
    const signal = new Float32Array(n * 3)
    for (let i = 0; i < signal.length; i++) signal[i] = rand() * 2 - 1
    const offset = n - 3
    const window = hannWindow(n)
    const frame = new Float64Array(n)
    for (let i = 0; i < n; i++) frame[i] = signal[offset + i] * window[i]
    const expected = directDft(frame, new Float64Array(n))
    const spectrum = new Spectrum(n)
    expect(spectrum.bins).toBe(n / 2 + 1)
    const mag = new Float64Array(spectrum.bins)
    const pow = new Float64Array(spectrum.bins)
    spectrum.magnitude(signal, offset, mag)
    spectrum.power(signal, offset, pow)
    for (let k = 0; k <= n / 2; k++) {
      const m = Math.hypot(expected.re[k], expected.im[k])
      expect(mag[k]).toBeCloseTo(m, 6)
      expect(pow[k]).toBeCloseTo(m * m, 5)
    }
  })

  it('Spectrum treats samples outside the signal as silence', () => {
    const n = 64
    const signal = new Float32Array(40).fill(1)
    const padded = new Float32Array(n + 40)
    padded.set(signal, 20)
    const a = new Float64Array(n / 2 + 1)
    const b = new Float64Array(n / 2 + 1)
    const spectrum = new Spectrum(n)
    spectrum.magnitude(signal, -20, a)
    spectrum.magnitude(padded, 0, b)
    for (let k = 0; k < a.length; k++) expect(a[k]).toBeCloseTo(b[k], 9)
  })

  it('converts between bins and Hz', () => {
    expect(binToHz(10, 1024, 44100)).toBeCloseTo(430.664, 3)
    expect(hzToBin(binToHz(10, 1024, 44100), 1024, 44100)).toBeCloseTo(10, 9)
  })
})
