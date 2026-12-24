/** 明确校验失败直接提示。其他失败可能发生在提交后，提醒先核对。 */
export function bookingFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const validation = /不合法|要填|最多|超出|已有后续|不能撤销|请先|须为|须大于|已变化|不能早于/.test(message)
  return validation ? message : message + '。如不确定是否已保存，请先到明细核对，勿重复新增。'
}

/** 刷新后重试同一份输入复用命令编号；取消或成功后下一次录入生成新编号。 */
export function bookingDraft(scope: string, payload: string): string {
  const key = `grid-booking:${scope}`
  try {
    const old = JSON.parse(sessionStorage.getItem(key) ?? 'null') as { id: string; payload: string } | null
    if (old?.payload === payload) return old.id
    const id = crypto.randomUUID()
    sessionStorage.setItem(key, JSON.stringify({ id, payload }))
    return id
  } catch { return crypto.randomUUID() }
}
export function clearBookingDraft(scope: string): void {
  try { sessionStorage.removeItem(`grid-booking:${scope}`) } catch { /* private mode */ }
}
