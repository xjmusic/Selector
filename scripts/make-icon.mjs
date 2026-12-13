// Derives the application icons and the in-app brand mark from the XJ music symbol, with no
// dependencies (PNG decoded and encoded with node:zlib, resampled with an area filter).
//
//   node scripts/make-icon.mjs           writes the three files below
//   node scripts/make-icon.mjs --check   exits 1 if a committed file differs from what the
//                                        source produces (nothing is written)
//
// Source (committed): build/brand/xj-symbol.png, 2362×2362 — the XJ ribbon symbol, white on
// a black rounded square. It is the icon artwork of the XJ music workstation, taken from
// github.com/xjmusic/xjmusic. XJ music is the property of Outright Mental Inc.
//
// Outputs (committed; re-run only when the source changes):
//   build/icon.png         1024×1024 for macOS: the symbol on a black tile inset on a
//                          transparent canvas the way macOS expects (Apple's icon grid: an
//                          824 px tile in a 1024 px canvas, corner radius 22.5 % of the tile).
//                          electron-builder derives the .icns from it.
//   build/icon-square.png  1024×1024, the source edge to edge, keeping the slight corner
//                          rounding the artwork itself has. Windows and Linux do not mask or
//                          pad icons, so an inset tile would look undersized there.
//                          electron-builder derives the .ico and the Linux sizes.
//   src/renderer/src/assets/xj-symbol.png
//                          256×256, same as the square icon: the brand mark in the app's
//                          rail and About panel (shown at 36–64 CSS px, so 256 covers 4×).
//
// The pixels are a pure function of the source (fixed filter, no randomness), so --check is
// a provenance test: the committed icons are exactly this artwork, resized.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(ROOT, 'build', 'brand', 'xj-symbol.png')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Decodes an 8-bit RGBA, non-interlaced PNG (what the source is) into { width, height, data }. */
function decodePng(file, bytes = readFileSync(file)) {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error(`${file} is not a PNG`)
  let width = 0
  let height = 0
  const idat = []
  for (let offset = 8; offset < bytes.length; ) {
    const length = bytes.readUInt32BE(offset)
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const body = bytes.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0)
      height = body.readUInt32BE(4)
      if (body[8] !== 8 || body[9] !== 6 || body[12] !== 0) {
        throw new Error(`${file}: only 8-bit RGBA non-interlaced PNGs are supported (depth ${body[8]}, colour type ${body[9]}, interlace ${body[12]})`)
      }
    } else if (type === 'IDAT') idat.push(body)
    offset += length + 12
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * 4
  if (raw.length !== (stride + 1) * height) throw new Error(`${file}: unexpected amount of pixel data`)
  const data = Buffer.alloc(stride * height)
  // Undo the per-row prediction filters (PNG specification, section 9); bpp is 4.
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const row = y * stride
    const input = y * (stride + 1) + 1
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? data[row + x - 4] : 0
      const up = y > 0 ? data[row - stride + x] : 0
      const upLeft = x >= 4 && y > 0 ? data[row - stride + x - 4] : 0
      let predicted
      if (filter === 0) predicted = 0
      else if (filter === 1) predicted = left
      else if (filter === 2) predicted = up
      else if (filter === 3) predicted = (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      } else throw new Error(`${file}: unknown PNG filter ${filter}`)
      data[row + x] = (raw[input + x] + predicted) & 0xff
    }
  }
  return { width, height, data }
}

/** For each output pixel, the source pixels it covers and how much of each (an exact box filter). */
function coverage(sourceSize, targetSize) {
  const scale = sourceSize / targetSize
  return Array.from({ length: targetSize }, (_, index) => {
    const from = index * scale
    const to = (index + 1) * scale
    const taps = []
    for (let s = Math.floor(from); s < Math.min(sourceSize, Math.ceil(to)); s++) {
      taps.push([s, (Math.min(to, s + 1) - Math.max(from, s)) / scale])
    }
    return taps
  })
}

/** Area-averaged downscale to size×size as premultiplied float RGBA (0…1), so transparent corners do not bleed dark. */
function resize(image, size) {
  const { width, height, data } = image
  const columns = coverage(width, size)
  const rows = coverage(height, size)
  // Horizontal pass, then vertical: the box filter is separable.
  const wide = new Float64Array(size * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (const [sx, weight] of columns[x]) {
        const i = (y * width + sx) * 4
        const alpha = (data[i + 3] / 255) * weight
        r += (data[i] / 255) * alpha
        g += (data[i + 1] / 255) * alpha
        b += (data[i + 2] / 255) * alpha
        a += alpha
      }
      wide.set([r, g, b, a], (y * size + x) * 4)
    }
  }
  const out = new Float64Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4
      for (const [sy, weight] of rows[y]) {
        const i = (sy * size + x) * 4
        for (let c = 0; c < 4; c++) out[o + c] += wide[i + c] * weight
      }
    }
  }
  return out
}

/** Signed distance to a rounded square centred on the origin (negative inside). */
const sdRoundedSquare = (x, y, half, radius) => {
  const qx = Math.abs(x) - half + radius
  const qy = Math.abs(y) - half + radius
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius
}

/**
 * Places a premultiplied tile×tile image centred on a transparent canvas×canvas and, when
 * `cornerRadius` is given, clips it to a rounded square of that radius (anti-aliased).
 * Returns straight-alpha RGBA8.
 */
function compose(tilePixels, tile, canvas, cornerRadius) {
  const pixels = Buffer.alloc(canvas * canvas * 4)
  const inset = (canvas - tile) / 2
  const toByte = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)
  for (let y = 0; y < tile; y++) {
    for (let x = 0; x < tile; x++) {
      const i = (y * tile + x) * 4
      let mask = 1
      if (cornerRadius !== undefined) {
        const distance = sdRoundedSquare(x + 0.5 - tile / 2, y + 0.5 - tile / 2, tile / 2, cornerRadius)
        mask = Math.min(1, Math.max(0, 0.5 - distance))
      }
      const alpha = tilePixels[i + 3] * mask
      if (alpha <= 0) continue
      const o = ((y + inset) * canvas + x + inset) * 4
      // Un-premultiply: the mask scales colour and alpha alike, so it cancels out of the colour.
      pixels[o] = toByte(tilePixels[i] / tilePixels[i + 3])
      pixels[o + 1] = toByte(tilePixels[i + 1] / tilePixels[i + 3])
      pixels[o + 2] = toByte(tilePixels[i + 2] / tilePixels[i + 3])
      pixels[o + 3] = toByte(alpha)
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
function encodePng(pixels, size) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // colour type: RGBA
  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride) // filter byte 0 per row
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

const ICON = 1024
const MAC_TILE = 824
const MAC_CORNER = MAC_TILE * 0.225
const MARK = 256

const source = decodePng(SOURCE)
if (source.width !== source.height || source.width < ICON) throw new Error(`${SOURCE} must be square and at least ${ICON} px`)

const outputs = [
  [join(ROOT, 'build', 'icon.png'), ICON, compose(resize(source, MAC_TILE), MAC_TILE, ICON, MAC_CORNER)],
  [join(ROOT, 'build', 'icon-square.png'), ICON, compose(resize(source, ICON), ICON, ICON)],
  [join(ROOT, 'src', 'renderer', 'src', 'assets', 'xj-symbol.png'), MARK, compose(resize(source, MARK), MARK, MARK)],
]

const check = process.argv.includes('--check')
let stale = 0
for (const [file, size, pixels] of outputs) {
  const png = encodePng(pixels, size)
  if (check) {
    let committed = null
    try {
      committed = readFileSync(file)
    } catch {
      // A missing file is reported as stale below.
    }
    // Pixels are compared, not bytes: another zlib build may compress the same image differently.
    const matches = committed !== null && decodePng(file, committed).data.equals(pixels)
    if (!matches) stale++
    console.log(`${matches ? 'ok   ' : 'STALE'}  ${file}`)
  } else {
    writeFileSync(file, png)
    console.log(`${file}  ${size}×${size}  ${png.length} bytes`)
  }
}
if (stale > 0) {
  console.error(`make-icon: ${stale} file(s) differ from what ${SOURCE} produces; run node scripts/make-icon.mjs`)
  process.exit(1)
}
