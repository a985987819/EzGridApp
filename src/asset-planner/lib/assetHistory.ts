import { decodeFrame, encodeFrame, type Decoded, type Frame } from '../../domain/snapshotDelta'
import type { Snapshot, SnapshotData } from '../types'

type Entry = Omit<Snapshot, 'snapshotData'> & { frame: Frame<SnapshotData> }

// 界面和云文档按新到旧展示。本机按保存顺序写入，删除/替换后重建依赖关系。
export function packHistory(snapshots: Snapshot[]): Entry[] {
  let previous: Decoded<SnapshotData> | undefined
  return [...snapshots].reverse().map(({ snapshotData, ...meta }) => {
    const frame = encodeFrame(snapshotData, previous)
    previous = { value: snapshotData, checksum: frame.checksum, depth: frame.depth }
    return { ...meta, frame }
  })
}

export function unpackHistory(entries: Entry[]): Snapshot[] {
  let previous: Decoded<SnapshotData> | undefined
  return entries.map(({ frame, ...meta }) => {
    previous = decodeFrame(frame, previous)
    return { ...meta, snapshotData: previous.value }
  }).reverse()
}

