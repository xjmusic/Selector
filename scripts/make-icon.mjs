// Draws the application icon and writes it as PNG, with no dependencies
// (signed-distance shapes, supersampled; PNG encoded with node:zlib).
//
//   node scripts/make-icon.mjs
//
// Outputs (committed; re-run only when the design changes):
//   build/icon.png         1024×1024, tile inset on a transparent canvas the way macOS
//                          expects (Apple's icon grid: an 824 px tile in a 1024 px canvas).
//                          electron-builder derives the .icns from it.
//   build/icon-square.png  1024×1024, the same tile edge to edge. Windows and Linux do
//                          not mask or pad icons, so an inset tile would look undersized
//                          there. electron-builder derives the .ico and the Linux sizes.
//
// The motif is a record whose grooves are the three frequency bands of the
// isolator (low outermost, warm → cold like the UI), each a broken ring with
// the gap in a different place: bands handing over at different moments,
// which is what a Selector transition is. Colours are the design tokens of
// src/renderer/src/styles/tokens.css.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const SIZE = 1024
const SUPERSAMPLE = 4

const hex = (value) => [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
const TOKENS = {
  surface0: hex('#07080b'),
  surface1: hex('#0c0e13'),
  surface3: hex('#191d26'),
  borderStrong: hex('#353c4c'),
  text1: hex('#f1f3f7'),
  accent: hex('#2ee6c0'),
  bandLow: hex('#ff5a4f'),
  bandMid: hex('#ffc23d'),
  bandHigh: hex('#4cc3ff'),
}

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const clamp01 = (v) => Math.min(1, Math.max(0, v))
const DEG = Math.PI / 180

// Signed distances (negative inside), in tile units: the tile spans −1…1.
const sdRoundedSquare = (x, y, half, radius) => {
  const qx = Math.abs(x) - half + radius
  const qy = Math.abs(y) - half + radius
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius
}
const sdCircle = (x, y, radius) => Math.hypot(x, y) - radius
/** A ring segment with round caps; `gapAt` is the centre of the missing part, clockwise from 12 o'clock. */
const sdArc = (x, y, radius, thickness, gapAt, gapWidth) => {
  // Rotate so the gap is centred on angle π, where atan2 wraps: the arc is then |angle| ≤ halfSweep.
  const rotation = Math.PI - (gapAt - 90 * DEG)
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  const rx = x * cos - y * sin
  const ry = x * sin + y * cos
  const halfSweep = Math.PI - gapWidth / 2
  const angle = Math.atan2(ry, rx)
  if (Math.abs(angle) <= halfSweep) return Math.abs(Math.hypot(rx, ry) - radius) - thickness / 2
  const capX = radius * Math.cos(halfSweep)
  const capY = radius * Math.sin(halfSweep)
  return Math.hypot(rx - capX, Math.abs(ry) - capY) - thickness / 2
}

const BANDS = [
  { colour: TOKENS.bandLow, radius: 0.67, gapAt: 38 * DEG },
  { colour: TOKENS.bandMid, radius: 0.5, gapAt: 158 * DEG },
  { colour: TOKENS.bandHigh, radius: 0.33, gapAt: 278 * DEG },
]
const BAND_THICKNESS = 0.105
const BAND_GAP = 78 * DEG
const DISC_RADIUS = 0.82

/** Colour and coverage of one sample point; `edge` is the anti-aliasing width in tile units. */
function shade(x, y, edge) {
  const cover = (distance) => clamp01(0.5 - distance / edge)

  const tile = sdRoundedSquare(x, y, 1, 0.45)
  const alpha = cover(tile)
  if (alpha === 0) return [0, 0, 0, 0]

  // Lit from above, like the app's panels on its window background.
  let rgb = mix(TOKENS.surface3, TOKENS.surface0, clamp01((y + 1) / 2))
  rgb = mix(rgb, TOKENS.borderStrong, cover(Math.abs(tile + 0.012) - 0.012) * 0.9)

  const r = Math.hypot(x, y)
  rgb = mix(rgb, TOKENS.surface0, cover(sdCircle(x, y, DISC_RADIUS)))
  // Fine grooves between the bands so the disc reads as vinyl, not as a target.
  if (r < DISC_RADIUS - 0.02 && r > 0.2) {
    const groove = 0.5 + 0.5 * Math.cos((r * 2 * Math.PI) / 0.028)
    rgb = mix(rgb, TOKENS.surface3, groove * 0.55)
  }
  rgb = mix(rgb, TOKENS.borderStrong, cover(Math.abs(sdCircle(x, y, DISC_RADIUS)) - 0.006))

  for (const band of BANDS) {
    const distance = sdArc(x, y, band.radius, BAND_THICKNESS, band.gapAt, BAND_GAP)
    // A soft glow under each band, then the band itself.
    rgb = mix(rgb, band.colour, clamp01(1 - distance / 0.07) ** 2 * 0.22)
    rgb = mix(rgb, band.colour, cover(distance))
  }

  rgb = mix(rgb, TOKENS.accent, cover(sdCircle(x, y, 0.135)))
  rgb = mix(rgb, TOKENS.surface0, cover(sdCircle(x, y, 0.04)))
  return [rgb[0], rgb[1], rgb[2], alpha]
}

/** Renders RGBA8 pixels; `inset` is the tile's half-size as a fraction of the canvas half-size. */
function render(inset) {
  const pixels = Buffer.alloc(SIZE * SIZE * 4)
  const unitsPerPixel = 2 / (SIZE * inset)
  const samples = SUPERSAMPLE * SUPERSAMPLE
  for (let py = 0; py < SIZE; py++) {
    for (let px = 0; px < SIZE; px++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const x = ((px + (sx + 0.5) / SUPERSAMPLE) / SIZE - 0.5) * 2 / inset
          const y = ((py + (sy + 0.5) / SUPERSAMPLE) / SIZE - 0.5) * 2 / inset
          const sample = shade(x, y, unitsPerPixel)
          // Premultiplied accumulation, so transparent samples do not darken the rim.
          r += sample[0] * sample[3]
          g += sample[1] * sample[3]
          b += sample[2] * sample[3]
          a += sample[3]
        }
      }
      const offset = (py * SIZE + px) * 4
      const toByte = (v) => Math.round(clamp01(v) * 255)
      pixels[offset] = a > 0 ? toByte(r / a) : 0
      pixels[offset + 1] = a > 0 ? toByte(g / a) : 0
      pixels[offset + 2] = a > 0 ? toByte(b / a) : 0
      pixels[offset + 3] = toByte(a / samples)
    }
  }
  return pixels
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
function encodePng(pixels) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(SIZE, 0)
  header.writeUInt32BE(SIZE, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // colour type: RGBA
  const stride = SIZE * 4
  const raw = Buffer.alloc((stride + 1) * SIZE)
  for (let y = 0; y < SIZE; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride) // filter byte 0 per row
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const buildDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'build')
mkdirSync(buildDir, { recursive: true })
for (const [name, inset] of [
  ['icon.png', 824 / 1024],
  ['icon-square.png', 1],
]) {
  const file = join(buildDir, name)
  const png = encodePng(render(inset))
  writeFileSync(file, png)
  console.log(`${file}  ${SIZE}×${SIZE}  ${png.length} bytes`)
}
