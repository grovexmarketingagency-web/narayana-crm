import { describe, it, expect } from 'vitest'
import { initPrinterRole, wrongPrinter } from '../src/lib/printers'

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m } }

describe('printer for this window', () => {
  it('the desktop shortcut address sets and remembers the role', () => {
    const s = mem()
    expect(initPrinterRole('?printer=bills', s)).toBe('bills')
    expect(s.m.get('printer.role')).toBe('bills')
    expect(initPrinterRole('', s)).toBe('bills')            // reopened without the address part
    expect(initPrinterRole('?printer=labels', s)).toBe('labels')
  })
  it('defaults to both, and ignores unknown values', () => {
    expect(initPrinterRole('', mem())).toBe('both')
    expect(initPrinterRole('?printer=xyz', mem())).toBe('both')
  })
  it('the bill window never prints labels, the label window never prints bills', () => {
    expect(wrongPrinter('label', 'bills')).toMatch(/Narayana Labels/)
    expect(wrongPrinter('bill', 'labels')).toMatch(/Narayana Billing/)
    expect(wrongPrinter('bill', 'bills')).toBeNull()
    expect(wrongPrinter('label', 'labels')).toBeNull()
    expect(wrongPrinter('label', 'both')).toBeNull()
    expect(wrongPrinter('bill', 'both')).toBeNull()
  })
})
