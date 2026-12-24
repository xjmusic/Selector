import { describe, expect, it } from 'vitest'
import { accountNameFromSession, addressTitle, beatportSearchUrl, downloadNameMatches, hasBeatportSession, isAllowedNavigation, isBeatportUrl, isExternallyOpenable, matchDownload } from './rules'

describe('navigation rules', () => {
  it('allows Beatport, its identity host and payment providers over https only', () => {
    for (const url of [
      'https://www.beatport.com/search/tracks?q=x',
      'https://beatport.com/',
      'https://account.beatport.com/o/authorize/?client_id=x',
      'https://www.paypal.com/checkoutnow?token=1',
      'https://hooks.stripe.com/3d_secure',
      'https://checkoutshopper-live.adyen.com/x',
    ]) {
      expect(isAllowedNavigation(url), url).toBe(true)
    }
  })

  it('refuses look-alikes, plain http, other schemes and junk', () => {
    for (const url of [
      'http://www.beatport.com/',
      'https://beatport.com.evil.example/',
      'https://notbeatport.com/',
      'https://evil.example/?next=beatport.com',
      'https://www.youtube.com/watch?v=1',
      'file:///C:/Windows/system32',
      'javascript:alert(1)',
      'about:blank',
      'not a url',
    ]) {
      expect(isAllowedNavigation(url), url).toBe(false)
    }
    expect(isBeatportUrl('https://www.paypal.com/')).toBe(false)
    expect(isBeatportUrl('https://www.beatport.com/track/x/1')).toBe(true)
  })

  it('only hands http(s) URLs to the system browser', () => {
    expect(isExternallyOpenable('https://example.com')).toBe(true)
    expect(isExternallyOpenable('HTTP://example.com')).toBe(true)
    expect(isExternallyOpenable('file:///etc/passwd')).toBe(false)
    expect(isExternallyOpenable('smb://host/share')).toBe(false)
  })
})

describe('beatportSearchUrl', () => {
  it('searches tracks for the artists followed by the title', () => {
    expect(beatportSearchUrl({ artists: ['CamelPhat', 'Elderbrook'], title: 'Cola (Original Mix)' })).toBe(
      'https://www.beatport.com/search/tracks?q=CamelPhat%20Elderbrook%20Cola%20(Original%20Mix)',
    )
  })

  it('encodes awkward characters and survives missing artists', () => {
    expect(beatportSearchUrl({ artists: [], title: 'R&B / Soul?  #1' })).toBe('https://www.beatport.com/search/tracks?q=R%26B%20%2F%20Soul%3F%20%231')
    expect(beatportSearchUrl({ artists: [' ', 'Âme'], title: 'Rej' })).toBe('https://www.beatport.com/search/tracks?q=%C3%82me%20Rej')
  })
})

describe('hasBeatportSession', () => {
  const now = Date.parse('2026-12-13T00:00:00Z')
  const later = now / 1000 + 86_400
  const earlier = now / 1000 - 10

  it('recognises the NextAuth / Auth.js session cookie, chunked or not', () => {
    expect(hasBeatportSession([{ name: '__Secure-next-auth.session-token', domain: 'www.beatport.com', value: 'x', expirationDate: later }], now)).toBe(true)
    expect(hasBeatportSession([{ name: '__Secure-next-auth.session-token.0', domain: '.beatport.com', value: 'x', expirationDate: later }], now)).toBe(true)
    expect(hasBeatportSession([{ name: '__Secure-authjs.session-token', domain: 'beatport.com', value: 'x' }], now)).toBe(true)
  })

  it('is false for anonymous, expired, empty or foreign cookies', () => {
    expect(hasBeatportSession([], now)).toBe(false)
    expect(
      hasBeatportSession(
        [
          { name: '__Secure-next-auth.csrf-token', domain: 'www.beatport.com', value: 'x', expirationDate: later },
          { name: '__Secure-next-auth.callback-url', domain: 'www.beatport.com', value: 'x' },
          { name: '_ga', domain: '.beatport.com', value: 'x', expirationDate: later },
          { name: '__Secure-next-auth.session-token', domain: 'www.beatport.com', value: 'x', expirationDate: earlier },
          { name: '__Secure-next-auth.session-token', domain: 'www.beatport.com', value: '', expirationDate: later },
          { name: '__Secure-next-auth.session-token', domain: 'evilbeatport.com', value: 'x', expirationDate: later },
          { name: 'session-token', domain: 'www.paypal.com', value: 'x', expirationDate: later },
        ],
        now,
      ),
    ).toBe(false)
  })
})

describe('accountNameFromSession', () => {
  it('reads the user name and ignores a signed-out answer', () => {
    expect(accountNameFromSession({ user: { username: 'djnick', name: 'Nick', email: 'n@example.com' }, expires: 'x' })).toBe('djnick')
    expect(accountNameFromSession({ user: { name: ' Nick ' } })).toBe('Nick')
    expect(accountNameFromSession({})).toBeUndefined()
    expect(accountNameFromSession({ user: null })).toBeUndefined()
    expect(accountNameFromSession(null)).toBeUndefined()
    expect(accountNameFromSession('nope')).toBeUndefined()
  })
})

describe('downloadNameMatches', () => {
  const record = { title: 'Sun & Moon (Original Mix)', artists: ['Above & Beyond', 'Richard Bedford'] }

  it('accepts a name that shares a word with the title or an artist, however it is punctuated', () => {
    expect(downloadNameMatches('Above & Beyond - Sun & Moon (Original Mix).wav', record)).toBe(true)
    expect(downloadNameMatches('1234567_sun_and_moon.mp3', record)).toBe(true)
    expect(downloadNameMatches('BEDFORD.flac', record)).toBe(true)
    expect(downloadNameMatches('Déjà Vu.mp3', { title: 'Deja Vu', artists: ['Beyoncé'] })).toBe(true)
  })

  it('refuses a name that plainly belongs to another track', () => {
    expect(downloadNameMatches('Eric Prydz - Opus (Original Mix).wav', record)).toBe(false)
    // Version words and filler shared by every track on the shop prove nothing.
    expect(downloadNameMatches('The Weeknd - Blinding Lights (Extended Mix).mp3', { title: 'The Original Mix', artists: ['Mix'] })).toBe(true)
    expect(downloadNameMatches('Opus (Original Mix).mp3', { title: 'Glue (Original Mix)', artists: ['Bicep'] })).toBe(false)
  })

  it('passes what it cannot judge', () => {
    expect(downloadNameMatches('.mp3', record)).toBe(true)
    expect(downloadNameMatches('a.mp3', record)).toBe(true)
    expect(downloadNameMatches('anything.mp3', { title: '', artists: [] })).toBe(true)
    expect(downloadNameMatches('anything.mp3', { title: 'X', artists: ['Y'] })).toBe(true)
  })
})

describe('addressTitle', () => {
  it('shows the real host with a lock for a secure page', () => {
    expect(addressTitle('https://www.beatport.com/track/x/123?y=1#z')).toBe('🔒 www.beatport.com — XJ Selector')
    expect(addressTitle('https://www.PayPal.com/checkoutnow')).toBe('🔒 www.paypal.com — XJ Selector')
  })

  it('shows a look-alike host as it is, so it can be told apart', () => {
    expect(addressTitle('https://beatport.com.example.net/login')).toBe('🔒 beatport.com.example.net — XJ Selector')
    expect(addressTitle('https://user:pass@evil.test/')).toBe('🔒 evil.test — XJ Selector')
  })

  it('says when a page is not secure', () => {
    expect(addressTitle('http://www.beatport.com/')).toBe('Not secure: www.beatport.com — XJ Selector')
  })

  it('falls back to a plain title for blank or unparseable addresses', () => {
    expect(addressTitle('about:blank')).toBe('Beatport — XJ Selector')
    expect(addressTitle('')).toBe('Beatport — XJ Selector')
  })
})

describe('matchDownload', () => {
  const glue = { title: 'Glue', artists: ['Bicep'] }
  const school = { title: 'Back To The Old School', artists: ['OsMan'] }
  const voices = { title: 'Voices', artists: ['Ricckbr'] }
  const records = [glue, school, voices]

  it('finds the record whose whole title is in the file name', () => {
    expect(matchDownload('Osman - Back To The Old School (Original Mix).mp3', records)).toBe(school)
    expect(matchDownload('12345_Back_To_The_Old_School_Original_Mix.wav', records)).toBe(school)
    expect(matchDownload('Bicep - Glue (Extended Mix).aiff', records)).toBe(glue)
  })

  it('wants the artist too when the title is a single word', () => {
    expect(matchDownload('Hear The Voices (Original Mix).mp3', records)).toBeUndefined()
    expect(matchDownload('Ricckbr - Voices.mp3', records)).toBe(voices)
  })

  it('matches nothing on an artist alone, a partial title or a bare number', () => {
    expect(matchDownload('Bicep - Apricots.mp3', records)).toBeUndefined()
    expect(matchDownload('Old School Flavour.mp3', records)).toBeUndefined()
    expect(matchDownload('12345678.mp3', records)).toBeUndefined()
  })

  it('prefers the record that shares more words, and gives a tie to nobody', () => {
    const remix = { title: 'Glue', artists: ['Bicep', 'Hammer'] }
    expect(matchDownload('Bicep, Hammer - Glue (Hammer Remix).mp3', [glue, remix])).toBe(remix)
    expect(matchDownload('Bicep - Glue.mp3', [glue, { ...glue }])).toBeUndefined()
  })
})
