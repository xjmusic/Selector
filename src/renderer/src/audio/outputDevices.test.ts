import { describe, expect, it } from 'vitest'
import { auditionSinkOf, cueCandidates, describeOutputFacts, hasSeparateCue, outputsOf, resolveSink, type DeviceInfoLike, type OutputDevice } from './outputDevices'

const out = (deviceId: string, label: string): DeviceInfoLike => ({ kind: 'audiooutput', deviceId, label })

describe('outputsOf', () => {
  it('lists the system default first, named after the device the OS routes it to', () => {
    const devices = outputsOf([
      { kind: 'audioinput', deviceId: 'mic', label: 'Microphone' },
      out('default', 'Default - Speakers (Realtek(R) Audio)'),
      out('communications', 'Communications - Headset'),
      out('aaa', 'Speakers (Realtek(R) Audio)'),
      out('bbb', 'DDJ-400 (USB Audio)'),
      { kind: 'videoinput', deviceId: 'cam', label: 'Camera' },
    ])
    expect(devices).toEqual([
      { sinkId: '', label: 'System default (Speakers (Realtek(R) Audio))', isDefault: true },
      { sinkId: 'aaa', label: 'Speakers (Realtek(R) Audio)', isDefault: false },
      { sinkId: 'bbb', label: 'DDJ-400 (USB Audio)', isDefault: false },
    ])
  })

  it('always offers the system default, also when nothing is listed', () => {
    expect(outputsOf([])).toEqual([{ sinkId: '', label: 'System default', isDefault: true }])
  })

  it('drops duplicates and names a device that reports no label', () => {
    const devices = outputsOf([out('aaa', ''), out('aaa', ''), out('', 'nameless')])
    expect(devices.map((d) => d.sinkId)).toEqual(['', 'aaa'])
    expect(devices[1].label).toBe('Output 1')
  })
})

describe('resolveSink', () => {
  const devices: OutputDevice[] = outputsOf([out('default', 'Default - A'), out('aaa', 'Interface A'), out('bbb', 'Interface B')])

  it('uses the system default when nothing is chosen', () => {
    expect(resolveSink(undefined, devices)).toEqual({ sinkId: '', missing: false })
    expect(resolveSink({ deviceId: '', label: '' }, devices)).toEqual({ sinkId: '', missing: false })
  })

  it('finds the chosen device by its id', () => {
    expect(resolveSink({ deviceId: 'bbb', label: 'renamed since' }, devices)).toEqual({ sinkId: 'bbb', missing: false })
  })

  it('finds it by name when its id changed, and asks for the setting to be rewritten', () => {
    expect(resolveSink({ deviceId: 'old-id', label: 'Interface B' }, devices)).toEqual({ sinkId: 'bbb', missing: false, rewrite: { deviceId: 'bbb', label: 'Interface B' } })
  })

  it('falls back to the default, flagged as missing, when the device is not connected', () => {
    expect(resolveSink({ deviceId: 'zzz', label: 'Unplugged interface' }, devices)).toEqual({ sinkId: '', missing: true })
    expect(resolveSink({ deviceId: 'zzz', label: '' }, devices)).toEqual({ sinkId: '', missing: true })
  })

  it('does not guess between two devices with the same name', () => {
    const twins = outputsOf([out('one', 'USB Audio Device'), out('two', 'USB Audio Device')])
    expect(resolveSink({ deviceId: 'old', label: 'USB Audio Device' }, twins)).toEqual({ sinkId: '', missing: true })
  })
})

describe('describeOutputFacts', () => {
  it('says what the device runs at', () => {
    expect(describeOutputFacts({ sampleRate: 48000, latencySec: 0.0423 })).toBe('48 kHz · 42 ms output latency')
    expect(describeOutputFacts({ sampleRate: 44100, latencySec: 0.01 })).toBe('44.1 kHz · 10 ms output latency')
  })

  it('does not invent a latency the device did not report, nor facts before the output is open', () => {
    expect(describeOutputFacts({ sampleRate: 96000, latencySec: 0 })).toBe('96 kHz · latency not reported by the device')
    expect(describeOutputFacts(null)).toMatch(/once the output is open/)
  })
})

describe('the cue output', () => {
  it('takes the audition off the mix output only when it is a different, connected device', () => {
    expect(auditionSinkOf({ sinkId: 'main', cueSinkId: null })).toBe('main')
    expect(auditionSinkOf({ sinkId: 'main', cueSinkId: 'hp' })).toBe('hp')
    expect(hasSeparateCue({ sinkId: 'main', cueSinkId: 'hp' })).toBe(true)
    expect(hasSeparateCue({ sinkId: 'main', cueSinkId: 'main' })).toBe(false)
    expect(hasSeparateCue({ sinkId: '', cueSinkId: null })).toBe(false)
  })
})

describe('cueCandidates', () => {
  it('never offers the device the mix plays on, also when the mix follows the system default', () => {
    const devices = outputsOf([out('default', 'Default - Speakers (Realtek)'), out('a', 'Speakers (Realtek)'), out('b', 'Headphones (USB DJ Interface)')])
    expect(cueCandidates(devices, '').map((d) => d.label)).toEqual(['Headphones (USB DJ Interface)'])
    expect(cueCandidates(devices, 'b').map((d) => d.label)).toEqual(['Speakers (Realtek)'])
  })
})
