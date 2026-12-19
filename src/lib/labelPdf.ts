/* Barcode labels as a PDF file, sized exactly to the label roll.
   Why: Chrome started with --kiosk-printing sends every print to the bill printer, and a web page cannot pick
   a printer. A downloaded PDF can be opened in Microsoft Edge (or any PDF reader) and printed on the label
   printer from there, whatever Chrome is set to. */
import { jsPDF } from 'jspdf'
import JsBarcode from 'jsbarcode'
import QRCode from 'qrcode'
import type { DB, Variant } from './types'

export type LabelPdfOpts = { layout: 'roll' | 'roll2' | 'a4'; gap: number; rowGap: number; shift: number; pshift: number; code: 'barcode' | 'qr' }

const money = (n: number) => 'Rs.' + (Math.round(n * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })

function barcodePng(text: string): string {
  const c = document.createElement('canvas')
  JsBarcode(c, text, { format: 'CODE128', width: 4, height: 120, margin: 0, displayValue: false })
  return c.toDataURL('image/png')
}

/** fits text into a width by shrinking the font, then cutting with "…" */
function fit(doc: jsPDF, s: string, maxW: number, size: number, min = 4.5) {
  let f = size; doc.setFontSize(f)
  while (doc.getTextWidth(s) > maxW && f > min) { f -= 0.25; doc.setFontSize(f) }
  let t = s; while (doc.getTextWidth(t) > maxW && t.length > 1) t = t.slice(0, -2) + '…'
  return t
}

export async function labelsPdf(db: DB, labels: Variant[], o: LabelPdfOpts): Promise<jsPDF> {
  const W = o.layout === 'a4' ? 70 : o.layout === 'roll2' ? 40 : 50, H = o.layout === 'a4' ? 37 : 25
  const town = db.shop.address.split(',')[1]?.trim() || ''
  const across = o.layout === 'roll2' ? 2 : 1
  const pageW = o.layout === 'a4' ? 210 : o.layout === 'roll2' ? 2 * W + o.gap : W
  const pageH = o.layout === 'a4' ? 297 : H + (o.layout === 'roll2' ? o.rowGap : 0)
  const doc = new jsPDF({ unit: 'mm', format: [pageW, pageH], orientation: pageW > pageH ? 'landscape' : 'portrait', compress: true })
  const cache = new Map<string, string>()
  const img = async (t: string) => { if (!cache.has(t)) cache.set(t, o.code === 'qr' ? await QRCode.toDataURL(t, { margin: 0, width: 240, errorCorrectionLevel: 'M' }) : barcodePng(t)); return cache.get(t)! }

  const draw = async (v: Variant, x0: number, y0: number) => {
    const p = db.products.find(x => x.id === v.productId); if (!p) return
    const pad = 2.2, x = x0 + Math.max(0, pad + o.shift), w = W - Math.max(0, pad + o.shift) - Math.max(0, pad - o.shift)
    const big = o.layout === 'a4' ? 1.4 : 1
    doc.setTextColor(0); doc.setFont('helvetica', 'bold')
    const price = money(v.mrp) + (p.unit === 'm' ? '/m' : '')
    if (o.code === 'qr') {
      const q = Math.min(H - 3, w * 0.45); doc.addImage(await img(v.barcode), 'PNG', x, y0 + (H - q) / 2, q, q)
      const tx = x + q + 1.5, tw = w - q - 1.5; let y = y0 + 4
      doc.text(fit(doc, db.shop.name.toUpperCase(), tw, 7 * big), tx, y); y += 3
      doc.setFont('helvetica', 'normal'); doc.text(fit(doc, p.name, tw, 6 * big), tx, y); y += 2.6
      doc.text(fit(doc, [p.category, v.size, v.colour].filter(Boolean).join(' · '), tw, 5.5 * big), tx, y); y += 4
      doc.setFont('helvetica', 'bold'); doc.text(fit(doc, price, tw, 9 * big), tx, y); y += 2.8
      doc.setFont('courier', 'bold'); doc.text(fit(doc, v.barcode, tw, 5.5 * big), tx, y)
      return
    }
    let y = y0 + 3.6
    doc.text(fit(doc, db.shop.name.toUpperCase(), w, 8.5 * big), x + w / 2, y, { align: 'center' })
    if (town) { y += 2.2; doc.text(fit(doc, town.toUpperCase(), w, 4.8 * big), x + w / 2, y, { align: 'center' }) }
    y += 3
    const extra = [v.size, v.colour].filter(Boolean).join(' · ')
    doc.text(fit(doc, p.name + (extra ? ' · ' + extra : ''), w, 6 * big), x, y)
    y += 3.4
    const pr = fit(doc, price, w * 0.6, 8.5 * big); const prW = doc.getTextWidth(pr)
    doc.text(pr, x + w - o.pshift - prW, y)
    doc.setFont('courier', 'bold'); doc.text(fit(doc, v.sku || v.barcode, Math.max(4, w - o.pshift - prW - 1), 5.2 * big), x, y)
    // two-across: keep everything in the top ~21.5 mm of the 25 mm sticker (feed tolerance at the bottom)
    const bcH = o.layout === 'a4' ? 14 : o.layout === 'roll2' ? 6.5 : 7.5, bcTop = y0 + H - bcH - (o.layout === 'roll2' ? 5.6 : 2.6)
    const bcW = Math.min(w, o.layout === 'a4' ? 56 : 34)
    doc.addImage(await img(v.barcode), 'PNG', x + (w - bcW) / 2, bcTop, bcW, bcH)
    doc.setFontSize(5.6 * big); doc.text(v.barcode, x + w / 2, bcTop + bcH + 2, { align: 'center' })
  }

  if (o.layout === 'a4') {
    for (let i = 0; i < labels.length; i++) {
      const k = i % 24; if (i && !k) doc.addPage([pageW, pageH], 'portrait')
      await draw(labels[i], (k % 3) * W, 0.5 + Math.floor(k / 3) * H)
    }
  } else {
    for (let r = 0; r * across < labels.length; r++) {
      if (r) doc.addPage([pageW, pageH], pageW > pageH ? 'landscape' : 'portrait')
      for (let c = 0; c < across; c++) { const v = labels[r * across + c]; if (v) await draw(v, c * (W + o.gap), 0) }
    }
  }
  return doc
}
