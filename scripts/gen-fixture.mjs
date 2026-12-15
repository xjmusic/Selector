// Generates a realistic "DJ's folder": synthesized dance tracks at a known tempo, first-beat offset and section
// structure, encoded across the formats real libraries hold, plus the junk a folder import must cope with.
//
//   node scripts/gen-fixture.mjs <outDir> [--quick | --long]
//
// Needs ffmpeg on PATH. Writes <outDir>/DJ Music/… and <outDir>/truth.json:
//   { tracks: [{ file, kind, bpm, title, artist, … , expect: { title, artists } }],   what must be imported, and as what
//     skipped: [{ file, reason }],                                                     what must be reported, and why
//     ignored: [file] }                                                                what must be passed over silently
// Deterministic (seeded noise). --quick gives every track the short arrangement (about 2 minutes each).
//
// --long writes the 10-minute reference crate of issue #16 instead (and none of the junk): nine records, one per
// format the deck path decodes (MP3 CBR 320 and V0, M4A AAC 256, FLAC 16/44.1 and 24/48, Ogg Vorbis, Ogg Opus,
// WAV 16/44.1, AIFF 16/44.1), each exactly 10:00 long at 124–128 BPM with the same arrangement: Preprime Break at
// about 1:30, Prime Drop at about 2:30, Postprime Break at about 6:00 and a labelled Drop at about 6:45 (on the
// nearest 4-bar phrase at the record's tempo). Every track in truth.json then also carries `structure`: the grid,
// the labels as record beats and the Prime Drop, so a script can confirm the records without a human.
//
// A development tool: scripts/verify-formats.mjs and scripts/verify-memory.mjs import this folder into the built
// app and check the result against truth.json. Nothing it writes belongs in the repository.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const args = process.argv.slice(2)
const quick = args.includes('--quick')
const long = args.includes('--long')
const out = args.find((arg) => !arg.startsWith('--'))
if (!out || (quick && long)) {
  console.error('usage: node scripts/gen-fixture.mjs <outDir> [--quick | --long]')
  process.exit(1)
}
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
} catch {
  console.error('gen-fixture: ffmpeg was not found on PATH. It is needed to encode the fixture (MP3, AAC, FLAC, OGG, AIFF, ALAC).')
  process.exit(1)
}
const folder = join(out, 'DJ Music')
const masters = join(out, '_masters')
mkdirSync(folder, { recursive: true })
mkdirSync(masters, { recursive: true })

// section templates: [name, bars, kick, bass, hat, clap, pad(0..1), lead]
const T = {
  short: [['intro',16,1,0,1,0,.15,0],['groove',16,1,1,1,1,.15,0],['break1',8,0,0,0,0,.8,0],['drop1',16,1,1,1,1,.25,1],['break2',8,0,0,1,0,.8,0],['drop2',16,1,1,1,1,.25,1],['break3',8,0,0,0,0,.7,0],['outro',16,1,0,1,0,.1,0]],
  mid:   [['intro',16,1,0,1,0,.15,0],['groove',16,1,1,1,1,.15,0],['break1',8,0,0,0,0,.8,0],['drop1',32,1,1,1,1,.25,1],['break2',16,0,0,1,0,.8,0],['drop2',32,1,1,1,1,.25,1],['break3',8,0,0,0,0,.7,0],['outro',16,1,1,1,0,.1,0]],
  long:  [['intro',32,1,0,1,0,.15,0],['groove',32,1,1,1,1,.15,0],['break1',16,0,0,0,0,.8,0],['drop1',32,1,1,1,1,.25,1],['break2',16,0,0,1,0,.8,0],['drop2',48,1,1,1,1,.25,1],['break3',16,0,0,0,0,.7,0],['outro',32,1,1,1,0,.1,0]],
}
const NOTE = (semi) => 55 * 2 ** (semi / 12) // A1 = 55 Hz
// name: relative output path; enc: ffmpeg audio args; tags: metadata; art: embed cover
const formatTracks = [
  { id:'t01', bpm:124, off:0.000, tpl:'long', sr:44100, ch:2, root:0,  artist:'Dj Fixture', title:'Night Drive (Extended Mix)', album:'Fixture EP', file:'House/01 - Dj Fixture - Night Drive (Extended Mix).mp3', enc:['-c:a','libmp3lame','-b:a','320k','-id3v2_version','3'], art:true, kind:'MP3 320 CBR, ID3v2.3 + art, 44.1k' },
  { id:'t02', bpm:128, off:0.120, tpl:'long', sr:44100, ch:2, root:3,  artist:'Ana Límon', title:'Café del Sol (Original Mix)', album:'Été Éternel', file:'House/02 - Ana Límon - Café del Sol (Original Mix).mp3', enc:['-c:a','libmp3lame','-q:a','0','-id3v2_version','4'], art:true, kind:'MP3 V0 VBR, ID3v2.4 + art, 44.1k' },
  { id:'t03', bpm:126, off:0.050, tpl:'long', sr:44100, ch:2, root:5,  artist:'Kiko & The Fixtures', title:'Sorry I Am Early', album:'iTunes Purchases', file:'House/Kiko & The Fixtures - Sorry I Am Early.m4a', enc:['-c:a','aac','-b:a','256k'], art:true, kind:'AAC 256 .m4a, iTunes tags + art, 44.1k' },
  { id:'t04', bpm:122, off:0.000, tpl:'mid',  sr:44100, ch:2, root:7,  artist:'Deep Unit', title:'Low Tide', album:'Tides', file:'Deep/Deep Unit - Low Tide.flac', enc:['-c:a','flac'], art:true, kind:'FLAC 16/44.1, Vorbis comments + picture' },
  { id:'t05', bpm:130, off:0.200, tpl:'short',sr:96000, ch:2, root:2,  artist:'Hi Res Harry', title:'Ninety Six', album:'Studio Masters', file:'Deep/Hi Res Harry - Ninety Six [24-96].flac', enc:['-c:a','flac','-sample_fmt','s32','-bits_per_raw_sample','24'], art:false, kind:'FLAC 24/96, Vorbis comments' },
  { id:'t06', bpm:118, off:0.000, tpl:'short',sr:44100, ch:2, root:10, artist:'Slowpoke', title:'Sundown', album:'', file:'Slowpoke_Sundown.wav', enc:['-c:a','pcm_s16le','-map_metadata','-1','-fflags','+bitexact'], art:false, notags:true, fromName:{ title:'Slowpoke Sundown', artists:[] }, kind:'WAV 16/44.1, no tags' },
  { id:'t07', bpm:140, off:0.350, tpl:'long', sr:48000, ch:2, root:4,  artist:'Hardline', title:'Peak Hour', album:'Warehouse Tools', file:'Techno/Peak Time/Hardline - Peak Hour.wav', enc:['-c:a','pcm_s24le'], art:false, kind:'WAV 24/48, LIST/INFO chunk' },
  { id:'t08', bpm:125, off:0.000, tpl:'long', sr:44100, ch:2, root:8,  artist:'Beatport Buyer', title:'Lossless Purchase (Extended Mix)', album:'Promo', file:'Techno/12345678_Lossless_Purchase_(Extended_Mix).aiff', enc:['-c:a','pcm_s16be','-write_id3v2','1'], art:true, kind:'AIFF 16/44.1, ID3 chunk + art' },
  { id:'t09', bpm:132, off:0.080, tpl:'mid',  sr:48000, ch:2, root:1,  artist:'Марина Волна', title:'Ночной поезд', album:'Кириллица', file:'Techno/Марина Волна - Ночной поезд.aif', enc:['-c:a','pcm_s24be','-write_id3v2','1','-f','aiff'], art:false, kind:'AIFF 24/48 (.aif), ID3 chunk, unicode name' },
  { id:'t10', bpm:127, off:0.000, tpl:'mid',  sr:48000, ch:2, root:6,  artist:'Open Source Ollie', title:'Free As In Beats', album:'Xiph', file:'New Downloads (Dec)/Open Source Ollie - Free As In Beats.ogg', enc:['-c:a','libvorbis','-q:a','6'], art:false, kind:'OGG Vorbis q6, 48k' },
  { id:'t11', bpm:120, off:0.000, tpl:'short',sr:44100, ch:1, root:9,  artist:'', title:'', album:'', file:'New Downloads (Dec)/old bootleg rip mono.mp3', enc:['-c:a','libmp3lame','-b:a','128k','-map_metadata','-1','-id3v2_version','0','-write_xing','0'], art:false, notags:true, fromName:{ title:'old bootleg rip mono', artists:[] }, kind:'MP3 128 CBR mono, no tags' },
  { id:'t12', bpm:135, off:0.150, tpl:'long', sr:44100, ch:2, root:11, artist:'The Extremely Long Named Artist Collective', title:'A Title That Goes On And On Because Promo Pools Do This (Some Remixer feat. Another Vocalist Extended Club Remix)', album:'Promo Pool', file:'New Downloads (Dec)/The Extremely Long Named Artist Collective feat. Another Vocalist - A Title That Goes On And On Because Promo Pools Do This (Some Remixer Extended Club Remix) [PROMO-ONLY-2026-12] 135bpm 11B.wav', enc:['-c:a','pcm_s16le','-write_id3v2','1'], art:false, kind:'WAV 16/44.1, LIST/INFO chunk, very long name' },
  // Apple Lossless: Chromium cannot decode it, so the import must refuse it by name rather than fail later.
  { id:'t13', bpm:123, off:0.000, tpl:'short',sr:44100, ch:2, root:5,  artist:'Apple Lossless Al', title:'Cannot Play Yet', album:'ALAC', file:'House/Apple Lossless Al - Cannot Play Yet.m4a', enc:['-c:a','alac'], art:false, kind:'ALAC .m4a (unsupported)', expectSkip:'unsupported' },
]

// ---- The 10-minute reference crate (--long) --------------------------------------------------------------------

const LONG_SEC = 600
/** Where the labels of the reference crate fall, in seconds: Preprime Break, Prime Drop, Postprime Break, the Drop after it. */
const LONG_LABEL_SEC = [90, 150, 360, 405]
/** The nearest whole 4-bar phrase to a time, at a tempo: labels on phrase lines are what a human would set. */
const phraseBars = (sec, bpm) => Math.max(4, 4 * Math.round((sec * bpm) / 240 / 4))
/**
 * The reference arrangement at a tempo: [name, bars, kick, bass, hat, clap, pad, lead] like the templates above,
 * plus the labels it carries. The music ends on the last whole bar before 10:00; the rest of the file is silence.
 */
function longArrangement(bpm, off) {
  const [preprime, prime, postprime, drop] = LONG_LABEL_SEC.map((sec) => phraseBars(sec, bpm))
  const totalBars = Math.floor(((LONG_SEC - off - 0.5) * bpm) / 240)
  const outro = 32
  const secs = [
    ['intro', preprime / 2, 1, 0, 1, 0, 0.15, 0],
    ['groove', preprime - preprime / 2, 1, 1, 1, 1, 0.15, 0],
    ['break1', prime - preprime, 0, 0, 0, 0, 0.8, 0],
    ['drop1', postprime - prime, 1, 1, 1, 1, 0.25, 1],
    ['break2', drop - postprime, 0, 0, 1, 0, 0.8, 0],
    ['drop2', totalBars - outro - drop, 1, 1, 1, 1, 0.25, 1],
    ['outro', outro, 1, 1, 1, 0, 0.1, 0],
  ]
  const markers = [
    { beat: preprime * 4, kind: 'break', label: 'Preprime Break' },
    { beat: prime * 4, kind: 'drop', label: 'Prime Drop' },
    { beat: postprime * 4, kind: 'break', label: 'Postprime Break' },
    { beat: drop * 4, kind: 'drop', label: 'Drop' },
  ]
  return { secs, durationSec: LONG_SEC, structure: { grid: { bpm, firstBeatSec: off }, markers, primeDropBeat: prime * 4 } }
}
const crate = (id, bpm, off, sr, root, artist, title, file, enc, kind) => ({ id, bpm, off, sr, ch: 2, root, artist, title, album: 'Reference Crate', file, enc, art: false, kind, ...longArrangement(bpm, off) })
const longTracks = [
  crate('r01', 124, 0.000, 44100, 0, 'Reference', 'Ten Minutes MP3 320', 'Reference/01 Reference - Ten Minutes MP3 320.mp3', ['-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3'], 'MP3 CBR 320, 44.1k'),
  crate('r02', 125, 0.120, 44100, 3, 'Reference', 'Ten Minutes MP3 V0', 'Reference/02 Reference - Ten Minutes MP3 V0.mp3', ['-c:a', 'libmp3lame', '-q:a', '0', '-id3v2_version', '4'], 'MP3 VBR V0, 44.1k'),
  crate('r03', 126, 0.050, 44100, 5, 'Reference', 'Ten Minutes M4A', 'Reference/03 Reference - Ten Minutes M4A.m4a', ['-c:a', 'aac', '-b:a', '256k'], 'M4A AAC 256, 44.1k'),
  crate('r04', 127, 0.000, 44100, 7, 'Reference', 'Ten Minutes FLAC 16', 'Reference/04 Reference - Ten Minutes FLAC 16.flac', ['-c:a', 'flac'], 'FLAC 16/44.1'),
  crate('r05', 128, 0.200, 48000, 2, 'Reference', 'Ten Minutes FLAC 24', 'Reference/05 Reference - Ten Minutes FLAC 24.flac', ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'], 'FLAC 24/48'),
  crate('r06', 124, 0.080, 44100, 10, 'Reference', 'Ten Minutes Vorbis', 'Reference/06 Reference - Ten Minutes Vorbis.ogg', ['-c:a', 'libvorbis', '-q:a', '6'], 'Ogg Vorbis q6, 44.1k'),
  crate('r07', 126, 0.000, 48000, 4, 'Reference', 'Ten Minutes Opus', 'Reference/07 Reference - Ten Minutes Opus.ogg', ['-c:a', 'libopus', '-b:a', '192k'], 'Ogg Opus 192, 48k'),
  crate('r08', 127, 0.150, 44100, 8, 'Reference', 'Ten Minutes WAV', 'Reference/08 Reference - Ten Minutes WAV.wav', ['-c:a', 'pcm_s16le'], 'WAV 16/44.1'),
  crate('r09', 125, 0.000, 44100, 1, 'Reference', 'Ten Minutes AIFF', 'Reference/09 Reference - Ten Minutes AIFF.aiff', ['-c:a', 'pcm_s16be', '-write_id3v2', '1'], 'AIFF 16/44.1'),
]
const tracks = long ? longTracks : formatTracks

function rng(seed) { let s = seed >>> 0; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 * 2 - 1 } }

function synth(tr) {
  const { bpm, off, sr, ch } = tr
  const secs = tr.secs ?? T[quick ? 'short' : tr.tpl]
  const beatSec = 60 / bpm
  const totalBars = secs.reduce((a, s) => a + s[1], 0)
  const n = Math.round((tr.durationSec ?? off + totalBars * 4 * beatSec + 1.0) * sr)
  const L = new Float32Array(n), R = ch === 2 ? new Float32Array(n) : null
  const noise = rng(1234 + bpm)
  // bar -> section lookup
  const barSec = []; for (const s of secs) for (let i = 0; i < s[1]; i++) barSec.push([s, i])
  const root = NOTE(tr.root), TAU = Math.PI * 2
  const chord = [root * 4, root * 4 * 2 ** (3 / 12), root * 4 * 2 ** (7 / 12)]
  const arp = [0, 7, 12, 3, 7, 12, 15, 7, 0, 7, 12, 3, 10, 12, 15, 19]
  let hp = 0, prevNoise = 0
  for (let i = 0; i < n; i++) {
    const t = i / sr - off
    if (t < 0) continue
    const b = t / beatSec
    const bar = Math.floor(b / 4)
    if (bar >= totalBars) break
    const [s, barIn] = barSec[bar]
    const [, bars, kick, bass, hat, clap, pad, lead] = s
    const fb = b - Math.floor(b), p = fb * beatSec
    const beatInBar = Math.floor(b) % 4
    let m = 0, side = 0
    if (kick) m += Math.sin(TAU * (48 * p + (110 / 28) * (1 - Math.exp(-28 * p)))) * Math.exp(-6.5 * p) * 0.85 * Math.min(1, p * 2000)
    const e8 = b * 2, f8 = e8 - Math.floor(e8), p8 = f8 * beatSec / 2
    if (bass && (Math.floor(e8) & 1)) { const f = root * (barIn % 4 === 3 ? 2 ** (3 / 12) : 1); m += (Math.sin(TAU * f * p8) + 0.35 * Math.sin(TAU * 2 * f * p8) + 0.2 * Math.sin(TAU * 3 * f * p8)) * Math.exp(-5 * p8) * 0.5 * Math.min(1, p8 * 400) }
    const nz = noise(); const hn = nz - prevNoise; prevNoise = nz
    if (hat) { const e16 = b * 4, p16 = (e16 - Math.floor(e16)) * beatSec / 4; const idx = Math.floor(e16) & 3; const g = idx === 2 ? 0.22 : 0.07; side += hn * Math.exp(-70 * p16) * g; m += hn * Math.exp(-70 * p16) * g }
    if (clap && (beatInBar === 1 || beatInBar === 3)) m += nz * Math.exp(-22 * p) * 0.28
    if (pad) { const trem = 0.75 + 0.25 * Math.sin(TAU * t / (beatSec * 8)); let v = 0; for (const f of chord) v += Math.sin(TAU * f * t) + 0.3 * Math.sin(TAU * 2.003 * f * t); m += v * 0.09 * pad * trem; side += Math.sin(TAU * chord[1] * 1.002 * t) * 0.04 * pad }
    if (lead) { const e16 = Math.floor(b * 4), p16 = (b * 4 - e16) * beatSec / 4; const f = root * 8 * 2 ** (arp[e16 & 15] / 12); const ph = (f * p16) % 1; m += ((ph < 0.5 ? 1 : -1) * 0.5 + Math.sin(TAU * f * p16)) * Math.exp(-14 * p16) * 0.11 }
    // riser in the last 4 bars of a break
    if (!kick && barIn >= bars - 4) { const k = (barIn - (bars - 4) + (b / 4 - bar)) / 4; hp += 0.25 * (nz - hp); m += (nz - hp) * 0.18 * k * k }
    // short fade at the very end
    L[i] = m + side
    if (R) R[i] = m - side
  }
  // normalise to -1 dBFS peak
  let pk = 0; for (let i = 0; i < n; i++) { pk = Math.max(pk, Math.abs(L[i]), R ? Math.abs(R[i]) : 0) }
  const g = 0.89 / pk
  const buf = Buffer.alloc(44 + n * ch * 2)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * ch * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(ch, 22)
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * ch * 2, 28); buf.writeUInt16LE(ch * 2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * ch * 2, 40)
  let o = 44
  for (let i = 0; i < n; i++) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * g)) * 32767), o); o += 2; if (R) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * g)) * 32767), o); o += 2 } }
  // ground truth sections in seconds
  let bar0 = 0; const sections = secs.map((s) => { const r = { name: s[0], startBar: bar0, bars: s[1], startSec: +(off + bar0 * 4 * beatSec).toFixed(4), kick: !!s[2] }; bar0 += s[1]; return r })
  return { wav: buf, durationSec: n / sr, sections }
}

const ff = (ffArgs) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...ffArgs], { stdio: ['ignore', 'inherit', 'inherit'] })
const cover = join(out, '_cover.jpg')
ff(['-f', 'lavfi', '-i', 'testsrc2=size=600x600:rate=1', '-frames:v', '1', '-q:v', '3', cover])

const truth = { tracks: [], skipped: [], ignored: [] }
for (const tr of tracks) {
  const t0 = Date.now()
  const master = join(masters, tr.id + '.wav')
  const { wav, durationSec, sections } = synth(tr)
  writeFileSync(master, wav)
  const dest = join(folder, tr.file)
  mkdirSync(dirname(dest), { recursive: true })
  // "tmpo" is what the MP4 muxer writes the tempo atom from; the others take TBPM (as a frame or a Vorbis comment).
  const meta = tr.notags
    ? []
    : ['-metadata', `title=${tr.title}`, '-metadata', `artist=${tr.artist}`, '-metadata', `album=${tr.album}`, '-metadata', `TBPM=${tr.bpm}`, '-metadata', `tmpo=${tr.bpm}`, '-metadata', 'genre=House', '-metadata', 'date=2026']
  ff(
    tr.art
      ? ['-i', master, '-i', cover, '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic', ...tr.enc, ...meta, dest]
      : ['-i', master, '-map', '0:a', ...tr.enc, ...meta, dest],
  )
  if (tr.expectSkip) truth.skipped.push({ file: tr.file, reason: tr.expectSkip })
  else {
    truth.tracks.push({
      id: tr.id,
      file: tr.file,
      kind: tr.kind,
      bpm: tr.bpm,
      firstBeatSec: tr.off,
      sampleRate: tr.sr,
      channels: tr.ch,
      durationSec: +durationSec.toFixed(3),
      artist: tr.artist,
      title: tr.title,
      album: tr.album,
      hasArt: !!tr.art,
      hasTags: !tr.notags,
      // The tempo the file's tag carries. RIFF INFO has no field for it, so a tagged WAV still has none.
      tagBpm: tr.notags || tr.file.endsWith('.wav') ? null : tr.bpm,
      // What the library must show: the tags where the file has them, else what the file name gives away.
      expect: tr.notags ? tr.fromName : { title: tr.title, artists: [tr.artist] },
      sections,
      ...(tr.structure ? { structure: tr.structure } : {}),
    })
  }
  console.log(`${tr.id} ${tr.kind} ${(durationSec / 60).toFixed(2)} min  (${Date.now() - t0} ms)`)
}

// What a real folder also holds, and what must happen to each. The reference crate is records only.
const junk = (file, content, reason) => {
  if (long) return join(out, '_unused')
  const path = join(folder, file)
  mkdirSync(dirname(path), { recursive: true })
  if (content !== null) writeFileSync(path, content)
  if (reason) truth.skipped.push({ file, reason })
  else truth.ignored.push(file)
  return path
}
if (!long) copyFileSync(cover, junk('House/cover.jpg', null, 'not-audio'))
junk('Techno/tracklist notes.txt', 'Friday set:\n1. Peak Hour\n2. Lossless Purchase\n', 'not-audio')
junk('friday set.m3u', '#EXTM3U\nHouse/01 - Dj Fixture - Night Drive (Extended Mix).mp3\n', 'not-audio')
junk('New Downloads (Dec)/zero byte download.mp3', Buffer.alloc(0), 'empty')
junk(
  'New Downloads (Dec)/corrupt - really text.mp3',
  'This is not an MP3. It is an HTML error page saved by a download manager.\n<html><body>403 Forbidden</body></html>\n'.repeat(200),
  'damaged',
)
// The same bytes as a track above, under the name a second download gets.
if (!long) copyFileSync(join(folder, tracks[0].file), junk('New Downloads (Dec)/Night Drive (Extended Mix) (1).mp3', null, 'duplicate'))
junk('.DS_Store', Buffer.from([0, 0, 0, 1, 0x42, 0x75, 0x64, 0x31]), null)
junk('House/.DS_Store', Buffer.from([0, 0, 0, 1, 0x42, 0x75, 0x64, 0x31]), null)
junk('Techno/Thumbs.db', Buffer.alloc(64, 7), null)

writeFileSync(join(out, 'truth.json'), JSON.stringify(truth, null, 1))
// The masters are as large as everything else together and nothing reads them again.
rmSync(masters, { recursive: true, force: true })
rmSync(cover, { force: true })
console.log(`gen-fixture: ${truth.tracks.length} tracks, ${truth.skipped.length} files to skip, ${truth.ignored.length} to ignore, in ${folder}`)
