import { describe, expect, it } from 'vitest'
import type { ConnectionProvider, ConnectionState, ConnectionsState } from '@shared/types'
import { PROVIDER_GUIDES, disconnectSummary, errorHint, guideFor, isUnavailable, renderStep, visibleProviders } from './instructions'

describe('provider setup guides', () => {
  it('tells YouTube users to publish the app, because a project in Testing loses its grant every 7 days', () => {
    const steps = PROVIDER_GUIDES.youtube.steps.join('\n')
    expect(steps).toContain('"Publish app"')
    expect(steps).toContain('"In production"')
    expect(steps).toContain('"Audience"')
    expect(steps).toMatch(/every 7 days/)
    // Publishing comes before the credentials are created and used.
    const publish = PROVIDER_GUIDES.youtube.steps.findIndex((step) => step.includes('"Publish app"'))
    const connect = PROVIDER_GUIDES.youtube.steps.findIndex((step) => step.startsWith('Press Connect'))
    expect(publish).toBeGreaterThanOrEqual(0)
    expect(publish).toBeLessThan(connect)
  })

  it('opens the Spotify guide with the Premium requirement and no longer asks the owner to add themselves', () => {
    const steps = PROVIDER_GUIDES.spotify.steps
    expect(steps[0]).toContain('Premium')
    const users = steps.find((step) => step.includes('"User Management"'))
    expect(users).toContain('different Spotify account')
    expect(users).toContain('up to five')
    expect(users).toContain('Personal tier')
  })

  it('puts the redirect URI into the step that asks for it', () => {
    for (const guide of [PROVIDER_GUIDES.spotify, PROVIDER_GUIDES.youtube]) {
      const step = guide.steps.find((s) => s.includes('{redirect}'))
      expect(step).toBeDefined()
      expect(renderStep(step ?? '', 'http://127.0.0.1:1234/cb')).toContain('http://127.0.0.1:1234/cb')
    }
  })
})

describe('errorHint', () => {
  it('points an expired YouTube sign-in at the Testing status', () => {
    const hint = errorHint('youtube', 'YouTube sign-in has expired or was revoked. Connect YouTube again.')
    expect(hint).toContain('"Testing"')
    expect(hint).toContain('"Publish app"')
  })

  it('adds nothing to a Spotify refusal, whose message from the main process already names the causes', () => {
    expect(errorHint('spotify', 'Spotify refused the request (Forbidden). The account that owns your Spotify developer app needs an active Premium subscription.')).toBeUndefined()
  })

  it('says nothing when there is no error or nothing to add', () => {
    expect(errorHint('youtube', undefined)).toBeUndefined()
    expect(errorHint('youtube', 'The network is unreachable.')).toBeUndefined()
    expect(errorHint('spotify', 'Spotify sign-in has expired or was revoked. Connect Spotify again.')).toBeUndefined()
    expect(errorHint('beatport', 'expired')).toBeUndefined()
  })
})

describe('visibleProviders', () => {
  const state = (provider: ConnectionProvider, extra: Partial<ConnectionState> = {}): ConnectionState => ({
    provider,
    configured: provider === 'beatport',
    connected: false,
    ...extra,
  })
  const all = (over: Partial<ConnectionsState> = {}): ConnectionsState => ({
    spotify: state('spotify'),
    youtube: state('youtube'),
    beatport: state('beatport'),
    ...over,
  })

  it('shows everyone YouTube and Beatport, and hides Spotify, which has no official app', () => {
    expect(visibleProviders(all())).toEqual(['youtube', 'beatport'])
  })

  it('keeps Spotify for someone who already set it up, so their sync keeps working', () => {
    expect(visibleProviders(all({ spotify: state('spotify', { configured: true, connected: true }) }))).toEqual(['spotify', 'youtube', 'beatport'])
  })

  it('calls YouTube unavailable only when there is no client at all, and never asks for a developer app then', () => {
    expect(isUnavailable(state('youtube'))).toBe(true)
    expect(isUnavailable(state('youtube', { configured: true, builtIn: true }))).toBe(false)
    expect(isUnavailable(state('youtube', { configured: true }))).toBe(false)
    expect(isUnavailable(state('spotify'))).toBe(false)
    expect(guideFor(state('youtube')).consoleUrl).toBeUndefined()
  })
})

describe('Beatport trust notes', () => {
  it('says the password is never seen, where sign-in happens, and what Disconnect does', () => {
    const notes = (PROVIDER_GUIDES.beatport.trust ?? []).join('\n')
    expect(notes).toMatch(/never sees or stores your password/)
    expect(notes).toMatch(/title bar shows the address/)
    expect(notes).toMatch(/Disconnect erases/)
  })
})

describe('guideFor', () => {
  it('gives XJ Music\'s YouTube client a short guide with no developer console and plain trust notes', () => {
    const guide = guideFor({ provider: 'youtube', configured: true, connected: false, builtIn: true })
    expect(guide.consoleUrl).toBeUndefined()
    expect(guide.steps.join('\n')).not.toMatch(/Client ID|Google Cloud|redirect/i)
    expect((guide.trust ?? []).join('\n')).toMatch(/never sees your password/)
    expect((guide.trust ?? []).join('\n')).toMatch(/Read-only/)
  })

  it('keeps the developer-app steps for someone using a client of their own', () => {
    expect(guideFor({ provider: 'youtube', configured: true, connected: false })).toBe(PROVIDER_GUIDES.youtube)
  })

  it('drops the hints about the user\'s own Google project for the built-in client', () => {
    expect(errorHint('youtube', 'YouTube sign-in has expired or was revoked.', true)).toBeUndefined()
  })
})

describe('disconnectSummary', () => {
  const some = <T,>(n: number): T[] => new Array<T>(n)

  it('counts what goes and what stays', () => {
    const { goes, stays } = disconnectSummary('YouTube', { playlists: some(2), removed: some(1), kept: some(3) })
    expect(goes).toBe('This removes 2 YouTube playlists and 1 record without audio from your library.')
    expect(stays).toMatch(/^3 records from YouTube will stay .* playlist of your own first\.$/)
  })

  it('says nothing about records that stay when there are none', () => {
    expect(disconnectSummary('YouTube', { playlists: some(1), removed: [], kept: [] })).toEqual({
      goes: 'This removes 1 YouTube playlist from your library.',
    })
  })
})
