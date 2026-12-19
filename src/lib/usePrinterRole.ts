import { useSyncExternalStore } from 'react'
import { onPrinterRole, printerRole } from './printers'
export const usePrinterRole = () => useSyncExternalStore(onPrinterRole, printerRole)
