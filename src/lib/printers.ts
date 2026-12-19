/* Which printer this browser window prints to.
   A web page cannot pick a printer: Chrome sends every print from one window to the same place
   (with --kiosk-printing, straight to the default printer with no print box). So the shop runs two windows,
   each opened by its own desktop shortcut, and each window knows its job:
     bills  : "Narayana Billing" shortcut, direct print to the bill printer (Xprinter XP-80)
     labels : "Narayana Labels" shortcut, normal print box, label printer (TSC) chosen once
     both   : any other window; prints anything (the old behaviour)
   The shortcut adds ?printer=bills or ?printer=labels to the address; the choice is remembered in this window's
   browser profile, and can also be changed in Settings → Shop & bill. */
export type PrinterRole = 'bills' | 'labels' | 'both'
export type PrintJob = 'bill' | 'label'

const KEY = 'printer.role'
const ROLES: PrinterRole[] = ['bills', 'labels', 'both']
const isRole = (x: unknown): x is PrinterRole => ROLES.includes(x as PrinterRole)

let role: PrinterRole = 'both'
const subs = new Set<() => void>()

/** reads ?printer=… from the address (set by the desktop shortcut), else the saved choice */
export function initPrinterRole(search = typeof location !== 'undefined' ? location.search : '', store: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()) {
  const fromUrl = new URLSearchParams(search).get('printer')
  if (isRole(fromUrl)) { role = fromUrl; try { store?.setItem(KEY, fromUrl) } catch { /* private window */ } }
  else { let saved: string | null = null; try { saved = store?.getItem(KEY) ?? null } catch { /* blocked */ } role = isRole(saved) ? saved : 'both' }
  return role
}
function safeStorage() { try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null } }

export const printerRole = () => role
export function setPrinterRole(r: PrinterRole) {
  role = r; try { safeStorage()?.setItem(KEY, r) } catch { /* private window */ }
  subs.forEach(f => f())
}
export const onPrinterRole = (f: () => void) => { subs.add(f); return () => { subs.delete(f) } }

export const ROLE_LABEL: Record<PrinterRole, string> = { bills: 'Bill printer window', labels: 'Label printer window', both: 'Prints bills and labels' }

/** null when this window may print the job, otherwise what staff should do instead */
export function wrongPrinter(job: PrintJob, r: PrinterRole = role): string | null {
  if (job === 'label' && r === 'bills') return 'This is the bill printer window, so labels would come out on the bill printer. Open the "Narayana Labels" shortcut on the desktop to print labels. (ബാർകോഡ് print ചെയ്യാൻ desktop-ലെ "Narayana Labels" തുറക്കുക.)'
  if (job === 'bill' && r === 'labels') return 'This is the label printer window, so the bill would come out on the label printer. Print bills from the "Narayana Billing" shortcut. (ബിൽ print ചെയ്യാൻ "Narayana Billing" ഉപയോഗിക്കുക.)'
  return null
}

initPrinterRole()
