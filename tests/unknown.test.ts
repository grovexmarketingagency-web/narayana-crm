/* Barcodes scanned during a stock count that are not in the system yet. */
import { describe, it, expect } from 'vitest'
import { produce } from 'immer'
import { buildSeed } from '../src/lib/seed'
import { applyOp } from '../src/lib/ops'
import type { DB } from '../src/lib/types'
import { op } from './helpers'

const run = (db: DB, name: string, args: unknown) => produce(db, d => applyOp(d, { ...op(name, args), staffId: 's1' } as never))
const start = () => run(buildSeed(), 'startCount', { id: 'c1', category: '' })

describe('stock count: not in system', () => {
  it('lists an unknown barcode and counts repeat scans', () => {
    let db = start()
    db = run(db, 'countUnknown', { id: 'c1', barcode: 'man300450', qty: 1 })
    db = run(db, 'countUnknown', { id: 'c1', barcode: 'MAN300450', qty: 1 })
    expect(db.stockCounts[0].unknown!.MAN300450.qty).toBe(2)
    db = run(db, 'countUnknown', { id: 'c1', barcode: 'MAN300450', qty: -2 })
    expect(db.stockCounts[0].unknown!.MAN300450).toBeUndefined()
  })
  it('refuses a barcode that is already a product', () => {
    const db = start(); const code = db.variants[0].barcode
    expect(() => run(db, 'countUnknown', { id: 'c1', barcode: code, qty: 1 })).toThrow(/already in the system/)
  })
  it('adds the product with the same barcode, the counted stock, and moves the barcode counter past it', () => {
    let db = start()
    db = run(db, 'countUnknown', { id: 'c1', barcode: 'MAN300450', qty: 3 })
    db = run(db, 'countUnknownEdit', { id: 'c1', barcode: 'MAN300450', name: 'Cotton shirt', category: 'Men', mrp: 799, cost: 400, qty: 3 })
    const before = db.products.length
    db = run(db, 'addUnknownProducts', { id: 'c1', items: [{ barcode: 'MAN300450', productId: 'p-new', variantId: 'v-new' }] })
    const v = db.variants.find(x => x.id === 'v-new')!
    expect(db.products.length).toBe(before + 1)
    expect(v.barcode).toBe('MAN300450'); expect(v.stock).toBe(3); expect(v.mrp).toBe(799)
    expect(db.stockCounts[0].unknown!.MAN300450).toBeUndefined()
    expect(db.stockCounts[0].scanned['v-new']).toBe(3)
    expect(db.counters.barcode).toBeGreaterThanOrEqual(450)
  })
  it('will not add an item that has no name or price yet', () => {
    let db = start()
    db = run(db, 'countUnknown', { id: 'c1', barcode: 'MAN300451', qty: 1 })
    expect(() => run(db, 'addUnknownProducts', { id: 'c1', items: [{ barcode: 'MAN300451', productId: 'p2', variantId: 'v2' }] })).toThrow(/name and price/)
  })
})
