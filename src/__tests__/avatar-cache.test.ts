// Transfer cache tests with an injected byte store.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let storageGetCalls: string[] = []
/** cid -> bytes the fake store hands back. */
const stored = new Map<string, Uint8Array>()
/** When set, every fetch parks on this until the test releases it. */
let gate: Promise<void> | null = null

import { createAvatarSource } from '../avatar.js'

const { get: vrmBytesFromCid, clear: clearContentCache } = createAvatarSource({
  fetch: async cid => {
    storageGetCalls.push(cid)
    if (gate) await gate
    const bytes = stored.get(cid)
    if (!bytes) throw new Error('not found: ' + cid)
    return bytes
  },
})

const put = (cid: string, size: number): void => {
  stored.set(cid, new Uint8Array(size))
}

beforeEach(() => {
  storageGetCalls = []
  stored.clear()
  gate = null
  clearContentCache()
})
afterEach(() => vi.unstubAllGlobals())

describe('content transfer cache', () => {
  it('bounds touch transfers to 32 MiB while retaining a single large avatar', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    put('avatar', 27 * 1024 * 1024); put('other', 6 * 1024 * 1024)
    await vrmBytesFromCid('avatar'); await vrmBytesFromCid('avatar')
    expect(storageGetCalls).toEqual(['avatar'])
    await vrmBytesFromCid('other'); await vrmBytesFromCid('avatar')
    expect(storageGetCalls).toEqual(['avatar', 'other', 'avatar'])
  })
  it('accounts for the retained backing buffer of a small view', async () => {
    stored.set('view', new Uint8Array(49 * 1024 * 1024).subarray(0, 1))
    await vrmBytesFromCid('view'); await vrmBytesFromCid('view')
    expect(storageGetCalls).toEqual(['view', 'view'])
  })
  it('bounds the number of zero-byte entries as well as their total bytes', async () => {
    for (let i = 0; i < 65; i++) { put(String(i), 0); await vrmBytesFromCid(String(i)) }
    await vrmBytesFromCid('64'); expect(storageGetCalls).toHaveLength(65)
    await vrmBytesFromCid('0'); expect(storageGetCalls).toHaveLength(66)
  })
  it('fetches a cid once and serves the repeat from memory', async () => {
    put('a', 1024)
    const first = await vrmBytesFromCid('a')
    const second = await vrmBytesFromCid('a')

    expect(storageGetCalls).toEqual(['a'])
    // Shared, not copied — the documented read-only contract.
    expect(second).toBe(first)
  })

  it('collapses concurrent callers onto one download', async () => {
    put('a', 1024)
    // Hold the fetch open so both callers are genuinely in flight together —
    // this is the reconcile-races-reconcile case, where the "already tracked?"
    // re-check happens after the await and cannot stop the second transfer.
    let release!: () => void
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const both = Promise.all([vrmBytesFromCid('a'), vrmBytesFromCid('a')])
    release()
    gate = null

    const [x, y] = await both
    expect(storageGetCalls).toEqual(['a'])
    expect(x).toBe(y)
  })

  it('trims the cid, so whitespace cannot smuggle in a second download', async () => {
    put('a', 1024)
    await vrmBytesFromCid('a')
    await vrmBytesFromCid('  a  ')
    expect(storageGetCalls).toEqual(['a'])
  })

  it('lets a failed fetch be retried rather than caching the failure', async () => {
    await expect(vrmBytesFromCid('missing')).rejects.toThrow(/not found/)
    put('missing', 16)
    await expect(vrmBytesFromCid('missing')).resolves.toHaveLength(16)
    expect(storageGetCalls).toEqual(['missing', 'missing'])
  })

  it('evicts oldest-first once the byte budget is exceeded', async () => {
    const twentyMb = 20 * 1024 * 1024
    put('a', twentyMb)
    put('b', twentyMb)
    put('c', twentyMb)
    await vrmBytesFromCid('a')
    await vrmBytesFromCid('b')
    await vrmBytesFromCid('c') // 60 MB total, over the 48 MB budget

    await vrmBytesFromCid('c')
    await vrmBytesFromCid('b')
    expect(storageGetCalls).toEqual(['a', 'b', 'c']) // both still cached
    await vrmBytesFromCid('a') // the oldest — evicted, so this refetches
    expect(storageGetCalls).toEqual(['a', 'b', 'c', 'a'])
  })

  it('counts a hit as recent use, so the least-recently-used entry goes first', async () => {
    const twentyMb = 20 * 1024 * 1024
    put('a', twentyMb)
    put('b', twentyMb)
    put('c', twentyMb)
    await vrmBytesFromCid('a')
    await vrmBytesFromCid('b')
    await vrmBytesFromCid('a') // 'a' used again — 'b' is now the oldest
    await vrmBytesFromCid('c') // evicts 'b', not 'a'

    await vrmBytesFromCid('a')
    expect(storageGetCalls).toEqual(['a', 'b', 'c'])
    await vrmBytesFromCid('b')
    expect(storageGetCalls).toEqual(['a', 'b', 'c', 'b'])
  })

  it('refuses to cache an asset bigger than the whole budget, keeping the rest', async () => {
    put('small', 1024)
    put('huge', 64 * 1024 * 1024)
    await vrmBytesFromCid('small')
    await vrmBytesFromCid('huge')

    // The oversized one is not cached (it would evict everything and still
    // not fit), but it must not have flushed what was already there.
    await vrmBytesFromCid('small')
    expect(storageGetCalls).toEqual(['small', 'huge'])
    await vrmBytesFromCid('huge')
    expect(storageGetCalls).toEqual(['small', 'huge', 'huge'])
  })
})
