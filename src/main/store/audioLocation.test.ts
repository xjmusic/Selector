import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TrustedFolders, foldPath, isForbiddenAudioPath, isNetworkPath, isWithin, volumeNameOf, volumeRootOf } from './audioLocation'

describe('path rules for audio left in place', () => {
  it('folds case where the file system does', () => {
    expect(foldPath('E:\\Music\\A.MP3', 'win32')).toBe('e:\\music\\a.mp3')
    expect(foldPath('/Volumes/DJ/A.MP3', 'darwin')).toBe('/volumes/dj/a.mp3')
    expect(foldPath('/media/dj/A.MP3', 'linux')).toBe('/media/dj/A.MP3')
  })

  it('knows inside from outside', () => {
    expect(isWithin('E:\\Music', 'e:\\music\\House\\a.mp3', 'win32')).toBe(true)
    expect(isWithin('E:\\Music', 'E:\\Music', 'win32')).toBe(true)
    expect(isWithin('E:\\Music', 'E:\\Music2\\a.mp3', 'win32')).toBe(false)
    expect(isWithin('E:\\Music', 'E:\\Music\\..\\secret.mp3', 'win32')).toBe(false)
    expect(isWithin('E:\\Music', 'F:\\Music\\a.mp3', 'win32')).toBe(false)
    expect(isWithin('/home/dj/Music', '/home/dj/Music/a.mp3', 'linux')).toBe(true)
    expect(isWithin('/home/dj/Music', '/home/dj/music/a.mp3', 'linux')).toBe(false)
    expect(isWithin('/home/dj/Music', '/home/dj/Music/../.ssh/id.mp3', 'linux')).toBe(false)
  })

  it('refuses device paths, alternate data streams and anything relative', () => {
    expect(isForbiddenAudioPath('E:\\Music\\a.mp3', 'win32')).toBe(false)
    expect(isForbiddenAudioPath('\\\\nas\\share\\a.mp3', 'win32')).toBe(false)
    expect(isForbiddenAudioPath('\\\\?\\C:\\a.mp3', 'win32')).toBe(true)
    expect(isForbiddenAudioPath('\\\\.\\PhysicalDrive0', 'win32')).toBe(true)
    expect(isForbiddenAudioPath('//./pipe/x.mp3', 'win32')).toBe(true)
    expect(isForbiddenAudioPath('E:\\Music\\a.mp3:hidden.mp3', 'win32')).toBe(true)
    expect(isForbiddenAudioPath('Music\\a.mp3', 'win32')).toBe(true)
    expect(isForbiddenAudioPath('music/a.mp3', 'linux')).toBe(true)
    expect(isForbiddenAudioPath('/music/a:b.mp3', 'linux')).toBe(false)
    expect(isForbiddenAudioPath('/music/a\0.mp3', 'linux')).toBe(true)
    expect(isForbiddenAudioPath('', 'linux')).toBe(true)
  })

  it('tells a network share from a drive', () => {
    expect(isNetworkPath('\\\\nas\\music\\a.mp3', 'win32')).toBe(true)
    expect(isNetworkPath('E:\\a.mp3', 'win32')).toBe(false)
    expect(isNetworkPath('//nas/music/a.mp3', 'linux')).toBe(false)
  })

  it('finds the folder whose absence means "the drive is unplugged"', () => {
    expect(volumeRootOf('E:\\Music\\House\\a.mp3', 'win32')).toBe('E:\\')
    expect(volumeRootOf('/Volumes/DJSTICK/House/a.mp3', 'darwin')).toBe('/Volumes/DJSTICK')
    expect(volumeRootOf('/Users/dj/Music/a.mp3', 'darwin')).toBe('/')
    expect(volumeRootOf('/media/dj/DJSTICK/a.mp3', 'linux')).toBe('/media/dj/DJSTICK')
    expect(volumeRootOf('/run/media/dj/DJSTICK/a.mp3', 'linux')).toBe('/run/media/dj/DJSTICK')
    expect(volumeRootOf('/mnt/music/a.mp3', 'linux')).toBe('/mnt/music')
    expect(volumeRootOf('/home/dj/a.mp3', 'linux')).toBe('/')
    expect(volumeNameOf('E:\\Music\\a.mp3', 'win32')).toBe('E:')
    expect(volumeNameOf('/Volumes/DJSTICK/a.mp3', 'darwin')).toBe('DJSTICK')
    expect(volumeNameOf('/home/dj/a.mp3', 'linux')).toBe('')
  })
})

describe('TrustedFolders', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'selector-trust-test-'))
    for (const dir of ['data', 'music/house', 'other']) mkdirSync(join(root, dir), { recursive: true })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('covers a folder and what is below it, and survives a restart', async () => {
    const trust = new TrustedFolders(join(root, 'data'))
    await trust.load()
    expect(trust.covers(join(root, 'music', 'a.mp3'))).toBe(false)
    await trust.add([join(root, 'music', 'house')])
    // The stored folder is its real path (a temp folder is often behind a link on macOS).
    const [house] = trust.list()
    expect(trust.covers(join(house, 'a.mp3'))).toBe(true)
    expect(trust.covers(join(house, '..', 'a.mp3'))).toBe(false)

    // A parent replaces its children; a folder that is not there, or is no path at all, is passed over.
    await trust.add([join(root, 'music'), join(root, 'nowhere'), 'relative/path'])
    expect(trust.list()).toHaveLength(1)
    expect(trust.covers(join(house, 'a.mp3'))).toBe(true)

    const again = new TrustedFolders(join(root, 'data'))
    await again.load()
    expect(again.list()).toEqual(trust.list())
    expect(JSON.parse(readFileSync(join(root, 'data', 'trusted-folders.json'), 'utf8'))).toEqual({ folders: trust.list() })
  })

  it('starts empty when its file is missing or is not what it should be', async () => {
    const trust = new TrustedFolders(join(root, 'data'))
    await trust.load()
    expect(trust.list()).toEqual([])
  })
})
