/* Applying a stock count must never zero items nobody scanned unless the owner chose that. */
import { describe, it, expect } from 'vitest'
import { produce } from 'immer'
import { buildSeed } from '../src/lib/seed'
import { applyOp, validate } from '../src/lib/ops'
import type { DB } from '../src/lib/types'
import { op } from './helpers'

const run = (db: DB, name: string, args: unknown) => produce(db, d => applyOp(d, { ...op(name, args), staffId: 's1' } as never))

describe('stock count apply', () => {
  const counted = () => { const db = run(buildSeed(), 'startCount', { id: 'c1', category: '' }); return run(db, 'countScan', { id: 'c1', variantId: db.variants[0].id, qty: 3 }) }
  it('only scanned items: the rest of the shop keeps its stock', () => {
    const db = counted(); const next = run(db, 'finishCount', { id: 'c1', apply: true, onlyScanned: true })
    expect(next.variants[0].stock).toBe(3)
    next.variants.slice(1).forEach((v, i) => expect(v.stock).toBe(db.variants[i + 1].stock))
    expect(next.stockCounts[0].status).toBe('applied')
  })
  it('full apply still sets unscanned items to 0 (old behaviour, old clients)', () => {
    const next = run(counted(), 'finishCount', { id: 'c1', apply: true })
    expect(next.variants[0].stock).toBe(3)
    expect(next.variants.slice(1).every(v => v.stock === 0)).toBe(true)
  })
  it('old requests without onlyScanned are still valid', () => {
    expect(() => validate('finishCount', { id: 'c1', apply: false })).not.toThrow()
  })
})
