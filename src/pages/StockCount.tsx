import { useEffect, useState } from 'react'
import { ScanLine } from 'lucide-react'
import { useStore, api, variantName } from '../lib/store'
import { dt, inr, localToday, downloadCSV } from '../lib/format'
import { Button, Card, Input, Select, Table, Td, Badge, PageHeader, Field, Tabs, toast } from '../components/ui'
import type { StockCount as Count, UnknownItem } from '../lib/types'
import { VariantSearch } from '../components/VariantSearch'

/* One scanned barcode that is not in the system: type the name and price, then add it as a product with the same barcode. */
function UnknownRow({ count, code, u, sections }: { count: string; code: string; u: UnknownItem; sections: string[] }) {
  const [f, setF] = useState({ name: u.name, category: u.category, mrp: u.mrp ? String(u.mrp) : '', cost: u.cost ? String(u.cost) : '', qty: String(u.qty) })
  useEffect(() => { setF(x => ({ ...x, qty: String(u.qty) })) }, [u.qty])   // scanned again: show the new count
  const save = (g = f) => api.countUnknownEdit(count, code, { name: g.name, category: g.category, mrp: +g.mrp || 0, cost: +g.cost || 0, qty: Math.max(0, +g.qty || 0) })
  const set = (k: keyof typeof f, v: string) => setF(x => ({ ...x, [k]: v }))
  return <tr>
    <Td className="font-mono text-xs">{code}</Td>
    <Td><Input value={f.name} onChange={e => set('name', e.target.value)} onBlur={() => save()} placeholder="Product name" className="min-w-[160px]" /></Td>
    <Td><Select value={f.category} onChange={e => { const g = { ...f, category: e.target.value }; setF(g); save(g) }}><option value="">Section</option>{sections.map(s => <option key={s}>{s}</option>)}</Select></Td>
    <Td><Input value={f.mrp} inputMode="decimal" onChange={e => set('mrp', e.target.value)} onBlur={() => save()} placeholder="Price" className="w-24" /></Td>
    <Td><Input value={f.cost} inputMode="decimal" onChange={e => set('cost', e.target.value)} onBlur={() => save()} placeholder="Cost" className="w-24" /></Td>
    <Td><Input value={f.qty} inputMode="numeric" onChange={e => set('qty', e.target.value)} onBlur={() => save()} className="w-16" /></Td>
    <Td><Button size="sm" variant="ghost" aria-label="Remove" onClick={() => api.countUnknown(count, code, -u.qty)}>Remove</Button></Td>
  </tr>
}

function UnknownList({ cur, sections }: { cur: Count; sections: string[] }) {
  const entries = Object.entries(cur.unknown || {})
  if (!entries.length) return null
  const ready = entries.filter(([, u]) => u.name.trim() && u.mrp > 0)
  const add = () => {
    if (!ready.length) return toast.err('Type the name and price for at least one item first')
    if (api.addUnknownProducts(cur.id, ready.map(([code]) => code))) toast.ok(`Added ${ready.length} products with their own barcodes`)
  }
  const csv = () => downloadCSV(`not-in-system-${localToday()}.csv`, [['name', 'category', 'brand', 'unit', 'size', 'colour', 'mrp', 'cost', 'stock', 'sku', 'barcode'],
    ...entries.map(([code, u]) => [u.name, u.category, '', 'pcs', '', '', u.mrp || '', u.cost || '', u.qty, '', code])])
  return <Card className="mb-4" title={`Not in system (${entries.length} barcodes)`} action={<div className="flex gap-2"><Button size="sm" onClick={csv}>Download list (CSV)</Button><Button size="sm" variant="primary" onClick={add}>Add {ready.length ? ready.length + ' ' : ''}to products</Button></div>}>
    <p className="px-4 pt-3 text-xs text-muted">These barcodes were scanned but are not in the system. Type the name and price, then press "Add to products": the product is saved with the same barcode that is on the sticker. Rows without a name and price stay here.</p>
    <Table head={['Barcode', 'Name', 'Section', 'Price', 'Cost', 'Count', '']}>
      {entries.map(([code, u]) => <UnknownRow key={code} count={cur.id} code={code} u={u} sections={sections} />)}
    </Table>
  </Card>
}

export default function StockCount() {
  const { db } = useStore()
  const cur = db.stockCounts.find(c => c.status === 'open')
  const [cat, setCat] = useState(''); const [view, setView] = useState<'diff' | 'all'>('diff'); const [armed, setArmed] = useState(false)
  const cats = [...new Set(db.products.map(p => p.category))]
  if (!cur) return <>
    <PageHeader title="Stock count" sub="Count a shelf or the whole shop by scanning every sticker. You'll see what's missing or extra before anything changes." />
    <Card className="max-w-lg p-5"><Field label="What are you counting?"><Select value={cat} onChange={e => setCat(e.target.value)}><option value="">Whole shop</option>{cats.map(c => <option key={c}>{c}</option>)}</Select></Field>
      <Button variant="primary" className="mt-4" onClick={() => api.startCount(cat)}><ScanLine size={16} />Start counting</Button></Card>
    <Card title="Past counts" className="mt-4"><Table head={['Started', 'Scope', 'Items scanned', 'Result']} empty="No counts yet">{db.stockCounts.map(c => <tr key={c.id}><Td>{dt(c.startedAt)}</Td><Td>{c.category || 'Whole shop'}</Td><Td>{Object.keys(c.scanned).length}</Td><Td>{c.status === 'applied' ? <Badge tone="success">Applied</Badge> : <Badge>Cancelled</Badge>}</Td></tr>)}</Table></Card>
  </>
  const scope = db.variants.filter(v => { const p = db.products.find(x => x.id === v.productId); return !cur.category || p?.category === cur.category })
  const rows = scope.map(v => ({ v, sys: v.stock, got: cur.scanned[v.id] || 0 })).map(r => ({ ...r, diff: Math.round((r.got - r.sys) * 100) / 100 }))
  const shown = view === 'diff' ? rows.filter(r => r.diff !== 0) : rows
  const zeroed = rows.filter(r => r.got === 0 && r.sys !== 0).length
  const missingValue = rows.filter(r => r.diff < 0).reduce((s, r) => s + -r.diff * r.v.cost, 0)
  return <>
    <PageHeader title={`Counting: ${cur.category || 'Whole shop'}`} sub={`Started ${dt(cur.startedAt)} · ${Object.values(cur.scanned).reduce((s, n) => s + n, 0)} scanned`} actions={<>
      <Button onClick={() => api.finishCount(cur.id, false)}>Cancel count</Button>
      {!armed && <Button variant="primary" onClick={() => setArmed(true)}>Apply correction</Button>}</>} />
    {armed && <Card className="mb-4 border-warning p-4">
      <p className="text-sm"><b>{zeroed} items</b> in {cur.category || 'the whole shop'} were not scanned. Choose how to save:</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => { setArmed(false); api.finishCount(cur.id, true, true) }}>Update only the {Object.keys(cur.scanned).length} scanned items</Button>
        <Button variant="danger" onClick={() => { if (zeroed === 0 || window.confirm(`Set ${zeroed} unscanned items to 0 stock? Only do this if you really counted every shelf.`)) { setArmed(false); api.finishCount(cur.id, true) } }}>Set unscanned items to 0</Button>
        <Button onClick={() => setArmed(false)}>Back to counting</Button>
      </div></Card>}
    <div className="mb-4"><VariantSearch autoFocus onPick={v => api.countScan(cur.id, v.id, 1)} onUnknown={code => { if (api.countUnknown(cur.id, code, 1)) toast.err(`${code} is not in the system. It is added to "Not in system" below.`) }} placeholder="Scan each sticker (one scan = one piece)" /></div>
    <UnknownList cur={cur} sections={db.shop.sections.map(s => s.name)} />
    <div className="mb-3 grid grid-cols-3 gap-3 text-sm">
      <div className="rounded-md border border-border bg-surface p-3">Missing pieces <b className="num block text-lg text-danger">{rows.filter(r => r.diff < 0).reduce((s, r) => s - r.diff, 0)}</b><span className="text-xs text-muted">{inr(missingValue)} at cost</span></div>
      <div className="rounded-md border border-border bg-surface p-3">Extra pieces <b className="num block text-lg text-warning">{rows.filter(r => r.diff > 0).reduce((s, r) => s + r.diff, 0)}</b></div>
      <div className="rounded-md border border-border bg-surface p-3">Matching items <b className="num block text-lg text-success">{rows.filter(r => r.diff === 0).length}</b></div>
    </div>
    <Tabs value={view} onChange={setView} items={[{ id: 'diff', label: 'Differences' }, { id: 'all', label: 'All items' }]} />
    <Card><Table head={['Item', 'Barcode', 'System', 'Counted', 'Difference', '']} empty="No differences. Everything scanned matches.">
      {shown.map(r => <tr key={r.v.id}><Td>{variantName(db, r.v.id)}</Td><Td className="font-mono text-xs">{r.v.barcode}</Td><Td className="num">{r.sys}</Td><Td className="num">{r.got}</Td>
        <Td>{r.diff === 0 ? <Badge tone="success">OK</Badge> : <Badge tone={r.diff < 0 ? 'danger' : 'warning'}>{r.diff > 0 ? '+' : ''}{r.diff}</Badge>}</Td>
        <Td><div className="flex gap-1"><Button size="sm" variant="ghost" aria-label="Minus one" onClick={() => api.countScan(cur.id, r.v.id, -1)}>−</Button><Button size="sm" variant="ghost" aria-label="Plus one" onClick={() => api.countScan(cur.id, r.v.id, 1)}>+</Button></div></Td></tr>)}</Table></Card>
  </>
}
