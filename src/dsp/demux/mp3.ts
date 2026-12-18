/**
 * MP3 frame demuxer for the streaming decoder (issue #16, step 5).
 *
 * It splits an MPEG-1/2/2.5 Layer III file into frames (WebCodecs codec 'mp3', one frame per chunk) and says which
 * decoded samples are the record, the way Chromium's `decodeAudioData` decides it. Chromium decodes MP3 with
 * FFmpeg, whose MP3 demuxer does this (and was measured to, in Electron 45, on the fixtures in
 * testing/mp3Fixtures.ts):
 *
 * - **ID3v2 tags** before the audio are skipped, and so is anything up to the first frame that another frame follows.
 * - **The Xing/Info frame** (the first frame, carrying the VBR header) is not audio: it is never decoded.
 * - **With a LAME tag** in that frame (an encoder string starting "LAME", "Lavf" or "Lavc"), the first
 *   `encoder delay + 529` decoded samples are removed (529 is the decoder's own delay), and, when the header gives
 *   the frame count, the padding at the end: packet by packet, FFmpeg's `first_discard_sample` rule
 *   (`frames × samplesPerFrame − padding + 529`) up to `frames × samplesPerFrame`.
 * - **Without a LAME tag**, or without a Xing/Info frame at all, nothing is removed: every decoded sample is kept,
 *   the decoder's 529-sample delay included. That is what `decodeAudioData` returns, so it is what grids were
 *   detected on.
 * - **A truncated last frame** is not decoded (Chromium's decoder produces nothing for it either), and anything after
 *   the last frame (tags, junk) is ignored.
 *
 * Refused, so that they take the slow path rather than risk a shifted timeline: free-format streams (bitrate index
 * 0), Layer I and II, a Fraunhofer VBRI header (not verified against Chromium), streams whose sample rate, MPEG
 * version or channel count changes part-way, and anything but frames between the tags and the last frame. That last
 * rule was measured: with bytes (even zeros) between the ID3v2 tag and the first frame Chromium ignores the LAME tag
 * and the timeline moves by about 1,100 samples; with junk, a tag or a second Info frame between frames (damaged or
 * joined files), or more frames than the Info header counts, Chromium drops or keeps frames by rules not modelled
 * here (scripts/verify-decode.mjs: junk, joined, joined-plain, lead-junk, lead-zeros).
 *
 * The whole file is in memory, so seeking needs no index: every frame header is read once (header reads only, no
 * decode: about 23,000 frames for ten minutes) and the Xing TOC, which is only approximate, is not used.
 */
import { DemuxRefusal, type DemuxedAudio, type SampleRange } from './types'

/** The MP3 decoder's own delay: samples of output before the first encoded sample comes out (FFmpeg's 528 + 1). */
export const MP3_DECODER_DELAY = 529

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const SAMPLE_RATES: Record<number, readonly number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

/** How far into the file the first frame is looked for, after any ID3v2 tags (junk before the audio is rare and small). */
const SYNC_SEARCH_BYTES = 256 * 1024

export interface Mp3FrameHeader {
  /** MPEG version: 1, 2 or 2.5. */
  version: 1 | 2 | 2.5
  /** Version bits as in the header (3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5): what must stay the same from frame to frame. */
  versionBits: number
  layer: 1 | 2 | 3
  /** 0 for free format. */
  bitrateKbps: number
  sampleRate: number
  channels: 1 | 2
  samplesPerFrame: number
  /** Whole frame, header included; 0 for free format (its length is not in the header). */
  frameBytes: number
  /** A 16-bit CRC follows the header. */
  crc: boolean
  /** Bytes of Layer III side information after the header (and CRC). */
  sideInfoBytes: number
}

/** Reads the 4-byte frame header at `offset`, or null when there is none (no sync word, or a reserved field). */
export function readMp3FrameHeader(bytes: Uint8Array, offset: number): Mp3FrameHeader | null {
  if (offset < 0 || offset + 4 > bytes.length) return null
  const b1 = bytes[offset + 1]
  if (bytes[offset] !== 0xff || (b1 & 0xe0) !== 0xe0) return null
  const versionBits = (b1 >> 3) & 3
  const layerBits = (b1 >> 1) & 3
  if (versionBits === 1 || layerBits === 0) return null
  const b2 = bytes[offset + 2]
  const bitrateIndex = b2 >> 4
  const rateIndex = (b2 >> 2) & 3
  if (bitrateIndex === 15 || rateIndex === 3) return null
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5
  const layer = (4 - layerBits) as 1 | 2 | 3
  const sampleRate = SAMPLE_RATES[versionBits][rateIndex]
  const channels = bytes[offset + 3] >> 6 === 3 ? 1 : 2
  const padding = (b2 >> 1) & 1
  const crc = (b1 & 1) === 0
  if (layer !== 3) {
    // Only recognised, so the caller can say why it refuses; their lengths are not needed.
    return { version, versionBits, layer, bitrateKbps: 0, sampleRate, channels, samplesPerFrame: layer === 1 ? 384 : 1152, frameBytes: 0, crc, sideInfoBytes: 0 }
  }
  const bitrateKbps = (version === 1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex]
  const samplesPerFrame = version === 1 ? 1152 : 576
  const frameBytes = bitrateKbps === 0 ? 0 : Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding
  const sideInfoBytes = version === 1 ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17
  return { version, versionBits, layer, bitrateKbps, sampleRate, channels, samplesPerFrame, frameBytes, crc, sideInfoBytes }
}

/** Size of the ID3v2 tag at `offset` (header, body and footer), or 0 when there is none. */
export function id3v2Size(bytes: Uint8Array, offset: number): number {
  if (offset + 10 > bytes.length || bytes[offset] !== 0x49 || bytes[offset + 1] !== 0x44 || bytes[offset + 2] !== 0x33) return 0
  const size = [6, 7, 8, 9].map((i) => bytes[offset + i])
  // Sizes are "syncsafe": 7 bits per byte. A set top bit means this is not an ID3 header after all.
  if (size.some((b) => b & 0x80) || bytes[offset + 3] === 0xff || bytes[offset + 4] === 0xff) return 0
  const body = (size[0] << 21) | (size[1] << 14) | (size[2] << 7) | size[3]
  const footer = bytes[offset + 5] & 0x10 ? 10 : 0
  return 10 + body + footer
}

const sameStream = (a: Mp3FrameHeader, b: Mp3FrameHeader): boolean => a.versionBits === b.versionBits && a.layer === b.layer && a.sampleRate === b.sampleRate

/** A frame at `offset` that is followed by another of the same stream (or by the end of the file). */
function confirmedFrameAt(bytes: Uint8Array, offset: number): Mp3FrameHeader | null {
  const header = readMp3FrameHeader(bytes, offset)
  if (!header || header.layer !== 3 || header.frameBytes === 0) return null
  const next = offset + header.frameBytes
  if (next === bytes.length) return header
  if (next + 4 > bytes.length) return null
  const following = readMp3FrameHeader(bytes, next)
  return following && sameStream(header, following) ? header : null
}

const ascii = (bytes: Uint8Array, offset: number, length: number): string => {
  let text = ''
  for (let i = 0; i < length && offset + i < bytes.length; i++) text += String.fromCharCode(bytes[offset + i])
  return text
}
const u32 = (bytes: Uint8Array, offset: number): number => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0

export interface XingInfo {
  /** 'Xing' (VBR) or 'Info' (CBR). */
  tag: 'Xing' | 'Info'
  /** Audio frames in the stream, the Xing frame not counted; null when the header leaves it out. */
  frames: number | null
  /** From the LAME tag, when there is one FFmpeg reads. */
  lame: { encoder: string; delay: number; padding: number } | null
}

/**
 * The Xing/Info header (and its LAME tag) in the frame at `offset`, or null when the frame is ordinary audio.
 *
 * Refuses a frame with a CRC that carries the tag just after its side info with or without the CRC's two bytes:
 * where FFmpeg (and so Chromium) looks for it in such a frame is not measured, and reading it at the other place
 * would decode the Xing frame as audio and trim nothing, a shift of more than a frame the sample count cannot see.
 */
export function readXingHeader(bytes: Uint8Array, offset: number, header: Mp3FrameHeader): XingInfo | null {
  const end = offset + header.frameBytes
  const isTag = (at: number): boolean => ['Xing', 'Info'].includes(ascii(bytes, at, 4))
  if (header.crc && (isTag(offset + 4 + header.sideInfoBytes) || isTag(offset + 6 + header.sideInfoBytes))) {
    throw new DemuxRefusal('a Xing/Info header in a frame with a CRC (where Chromium reads it is not verified)')
  }
  let p = offset + 4 + header.sideInfoBytes
  const tag = ascii(bytes, p, 4)
  if (tag !== 'Xing' && tag !== 'Info') return null
  if (p + 8 > end) return null
  const flags = u32(bytes, p + 4)
  p += 8
  let frames: number | null = null
  if (flags & 1) {
    if (p + 4 > end) return null
    frames = u32(bytes, p)
    p += 4
  }
  if (flags & 2) p += 4 // stream bytes
  if (flags & 4) p += 100 // seek table of contents
  if (flags & 8) p += 4 // quality
  // FFmpeg reads the LAME tag wherever the flags leave it and only believes it with one of these encoder strings.
  let lame: XingInfo['lame'] = null
  if (p + 24 <= end) {
    const encoder = ascii(bytes, p, 9)
    if (/^(LAME|Lavf|Lavc)/.test(encoder)) {
      const v = (bytes[p + 21] << 16) | (bytes[p + 22] << 8) | bytes[p + 23]
      lame = { encoder: encoder.replace(/[^\x20-\x7e]/g, '').trim(), delay: v >> 12, padding: v & 0xfff }
    }
  }
  return { tag, frames, lame }
}

/** Whether the frame at `offset` carries a Fraunhofer VBRI header (always 32 bytes after the header). */
function hasVbriHeader(bytes: Uint8Array, offset: number): boolean {
  return ascii(bytes, offset + 4 + 32, 4) === 'VBRI'
}

/** Tags that may follow the audio: ID3v1, APEv2, Lyrics3, a trailing ID3v2. */
function isTrailingTag(bytes: Uint8Array, offset: number): boolean {
  const head = ascii(bytes, offset, 8)
  return head.startsWith('TAG') || head === 'APETAGEX' || head.startsWith('LYRICS') || id3v2Size(bytes, offset) > 0
}

export interface Mp3Stream extends DemuxedAudio {
  header: Mp3FrameHeader
  /** Byte offset of every audio frame (the Xing frame excluded), and one past the last. */
  offsets: Uint32Array
  xing: XingInfo | null
}

/** Main-data bytes MPEG-1 (9-bit `main_data_begin`) and MPEG-2/2.5 (8-bit) frames may borrow from the frames before. */
const reservoirBytes = (header: Mp3FrameHeader): number => (header.version === 1 ? 511 : 255)

/**
 * Splits an MP3 file. Throws `DemuxRefusal` for anything it will not stream (see the module comment); never reads
 * outside `bytes`, whatever they hold.
 */
export function demuxMp3(bytes: Uint8Array): Mp3Stream {
  let p = 0
  for (let size = id3v2Size(bytes, p); size > 0; size = id3v2Size(bytes, p)) p += size
  if (p >= bytes.length) throw new DemuxRefusal(p > 0 ? 'the file holds tags but no audio' : 'no MPEG audio frames were found')
  const audioStart = p
  // The first frame: a header that another frame of the same stream follows.
  const searchEnd = Math.min(bytes.length, p + SYNC_SEARCH_BYTES)
  let first: Mp3FrameHeader | null = null
  for (; p < searchEnd; p++) {
    if (bytes[p] !== 0xff) continue
    const candidate = readMp3FrameHeader(bytes, p)
    if (!candidate) continue
    if (candidate.layer !== 3) throw new DemuxRefusal(`MPEG layer ${candidate.layer === 1 ? 'I' : 'II'} audio, not MP3`)
    if (candidate.bitrateKbps === 0) throw new DemuxRefusal('a free-format MP3 stream')
    first = confirmedFrameAt(bytes, p)
    if (first) break
  }
  if (!first) throw new DemuxRefusal('no MPEG audio frames were found')
  if (p !== audioStart) throw new DemuxRefusal(`${p - audioStart} bytes that are not audio before the first frame (Chromium then ignores the gapless info)`)
  const header = first
  if (hasVbriHeader(bytes, p)) throw new DemuxRefusal('a Fraunhofer VBRI header (its gapless handling is not verified against Chromium)')
  const xing = readXingHeader(bytes, p, header)
  if (xing) p += header.frameBytes

  // Every audio frame, by header alone.
  const offsets: number[] = []
  const mainBytes: number[] = []
  /** What came between the last frame and here, when it was not a frame: fine after the audio, refused inside it. */
  let gap: string | null = null
  while (p + 4 <= bytes.length) {
    const frame = readMp3FrameHeader(bytes, p)
    if (frame && frame.layer === 3 && frame.bitrateKbps > 0 && sameStream(header, frame)) {
      if (frame.channels !== header.channels) throw new DemuxRefusal('the stream changes between mono and stereo')
      if (p + frame.frameBytes > bytes.length) break // a truncated last frame: Chromium decodes nothing for it
      if (gap) throw new DemuxRefusal(`${gap} between two frames (a damaged or joined file)`)
      if (readXingHeader(bytes, p, frame)) throw new DemuxRefusal('a second Xing/Info header part-way (joined files)')
      offsets.push(p)
      mainBytes.push(frame.frameBytes - 4 - (frame.crc ? 2 : 0) - frame.sideInfoBytes)
      p += frame.frameBytes
      continue
    }
    if (frame && frame.layer === 3 && frame.bitrateKbps > 0 && confirmedFrameAt(bytes, p)) {
      throw new DemuxRefusal('the stream changes sample rate or MPEG version part-way (joined files)')
    }
    const tag = id3v2Size(bytes, p)
    if (tag > 0) {
      // A tag after the audio is fine; one with more audio after it is refused when that audio is reached.
      gap ??= 'an ID3v2 tag'
      p += tag
      continue
    }
    if (isTrailingTag(bytes, p)) break
    // Junk: fine after the last frame. If another confirmed frame follows, the frame loop above refuses the file.
    let next = p + 1
    while (next + 4 <= bytes.length && !(bytes[next] === 0xff && confirmedFrameAt(bytes, next))) next++
    if (next + 4 > bytes.length) break
    gap ??= `${next - p} bytes that are not audio`
    p = next
  }
  if (offsets.length === 0) throw new DemuxRefusal('no MPEG audio frames were found')
  if (xing?.lame && xing.frames !== null && offsets.length > xing.frames) {
    throw new DemuxRefusal(`${offsets.length} frames where the Info header counts ${xing.frames} (joined files)`)
  }

  const spf = header.samplesPerFrame
  const count = offsets.length
  const frameOffsets = Uint32Array.from([...offsets, p])
  const removed: SampleRange[] = []
  const notes: string[] = []
  if (xing?.lame) {
    const { delay, padding } = xing.lame
    removed.push({ start: 0, end: delay + MP3_DECODER_DELAY })
    if (xing.frames !== null && xing.frames > 0) {
      // FFmpeg's rule, per packet: a packet ending at or past the first discarded sample, and starting before the
      // last, loses min(end − first, its length) samples off its end.
      const firstDiscard = xing.frames * spf - padding + MP3_DECODER_DELAY
      const lastDiscard = xing.frames * spf
      const firstPacket = Math.max(0, Math.floor(firstDiscard / spf) - 1)
      for (let i = firstPacket; i < count && i * spf < lastDiscard; i++) {
        const end = (i + 1) * spf
        if (end < firstDiscard) continue
        const cut = Math.min(end - firstDiscard, spf)
        if (cut > 0) removed.push({ start: end - cut, end })
      }
    }
    notes.push(`${xing.tag} header with a LAME tag (${xing.lame.encoder || 'unnamed encoder'}): ${delay} + ${MP3_DECODER_DELAY} priming, ${padding} padding`)
  } else if (xing) {
    notes.push(`${xing.tag} header without a LAME tag: nothing trimmed`)
  } else {
    notes.push('no Xing/Info header: nothing trimmed')
  }
  const merged = mergeRanges(removed)

  const reservoir = reservoirBytes(header)
  return {
    format: 'mp3',
    config: { codec: 'mp3', sampleRate: header.sampleRate, numberOfChannels: header.channels },
    header,
    offsets: frameOffsets,
    xing,
    packetCount: count,
    packet: (i) => bytes.subarray(frameOffsets[i], frameOffsets[i] + (readMp3FrameHeader(bytes, frameOffsets[i])?.frameBytes ?? 0)),
    packetStart: (i) => Math.max(0, Math.min(count, i)) * spf,
    packetAt: (sample) => Math.max(0, Math.min(count - 1, Math.floor(sample / spf))),
    prerollStart: (i) => {
      // Packet i decodes exactly as in a whole decode when the decoder has seen the two packets before it (the
      // overlapping transforms and the synthesis filter carry state across one or two frames: MPEG-2 has one
      // granule per frame) and, before those, enough frames to fill the bit reservoir they borrow from. One more
      // for safety: a frame decoded wrongly at the start is discarded, never heard.
      let start = Math.max(0, i - 2)
      let borrowed = 0
      while (start > 0 && borrowed < reservoir) borrowed += mainBytes[--start]
      return Math.max(0, start - 1)
    },
    removed: merged,
    notes,
  }
}

function mergeRanges(ranges: SampleRange[]): SampleRange[] {
  const sorted = ranges.filter((r) => r.end > r.start).sort((a, b) => a.start - b.start)
  const out: SampleRange[] = []
  for (const range of sorted) {
    const last = out[out.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else out.push({ ...range })
  }
  return out
}
