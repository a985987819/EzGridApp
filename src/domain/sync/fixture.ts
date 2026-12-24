import { prepareBackup } from '../backup'
import { buildManualRecord } from '../manual'
import { makeDocument, type SyncDocument } from './document'
import type { LedgerSnapshot } from '../ledgerSnapshot'

export const id = () => crypto.randomUUID()
export function buy(row: number, price = '8.40') {
  const {record} = buildManualRecord({ stockName:'柳工', kind:'buy', date:'2026-12-22', price, qty:'100' }, row)
  return { ...record, importKey: id() }
}
export function fixture() {
  return makeDocument(prepareBackup({ records:[buy(100000),buy(100001,'8.50')] }), null, id)
}
export function change(d: SyncDocument, edit: (s: LedgerSnapshot) => void) {
  const s = structuredClone(d.snapshot)
  edit(s)
  return makeDocument(s, d, id)
}
