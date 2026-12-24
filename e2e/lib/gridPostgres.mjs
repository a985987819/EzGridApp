import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

// 在隔离的 PostgreSQL 实例中模拟 Supabase 提供的角色与 auth.uid()。生产迁移原文执行。
export async function gridPostgres() {
  const db = await PGlite.create()
  await db.exec(
    "create role anon; create role authenticated; create schema auth; " +
    "create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$; " +
    "create publication supabase_realtime;"
  )
  const sql = await readFile(new URL('../../supabase/migrations/202612240001_grid_sync.sql', import.meta.url), 'utf8')
  await db.exec(sql)
  const rpcParams = {
    ezg_pair: ['p_code','p_name','p_create'], ezg_devices: ['p_ledger','p_request','p_action'],
    ezg_read: ['p_ledger','p_revision'], ezg_commit: ['p_ledger','p_expected','p_command','p_document','p_changes'],
  }
  const as = (uid, query, values = []) => db.transaction(async tx => {
    await tx.exec(uid ? 'set local role authenticated' : 'set local role anon')
    await tx.query("select set_config('test.uid',$1,true)", [uid ?? ''])
    return (await tx.query(query, values)).rows
  })
  const rpc = async (uid, fn, args) => {
    if (!Object.hasOwn(rpcParams,fn)) throw new Error('Unknown RPC')
    const params = rpcParams[fn]
    const rows = await as(uid, 'select public.' + fn + '(' + params.map((_,i) => '$' + (i+1)).join(',') + ') result', params.map(k => args[k]))
    return rows[0].result
  }
  const permit = uid => db.query('insert into ezgrid_private.creation_permits values ($1)', [uid])
  return { db, sql, rpc, as, permit }
}
