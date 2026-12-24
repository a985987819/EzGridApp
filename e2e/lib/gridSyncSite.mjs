import { randomUUID } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'vite'
import { gridPostgres } from './gridPostgres.mjs'

/** 只监听回环地址，使用临时设备身份。RPC 使用原始 SQL 和 PostgreSQL 事务。 */
export async function gridSyncSite() {
  const postgres = await gridPostgres()
  const sessions = new Map()
  const requests = []
  const controls = { loseNextReceipt: false }
  const api = createHttpServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'OPTIONS') return res.end()
    const url = req.url.split('?')[0]
    requests.push(url)
    const send = (status, v) => { res.statusCode = status; res.end(JSON.stringify(v)) }
    try {
      const chunks = []
      for await (const data of req) chunks.push(data)
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      if (url === '/auth/v1/signup') {
        const id = randomUUID(), token = randomUUID()
        sessions.set('Bearer ' + token, id)
        return send(200, { access_token:token, token_type:'bearer', expires_in:3600, refresh_token:randomUUID(), user:{id, is_anonymous:true, role:'authenticated'} })
      }
      const uid = sessions.get(req.headers.authorization)
      if (!uid || !url.startsWith('/rest/v1/rpc/ezg_')) return send(403, {message:'FORBIDDEN'})
      const fn = url.split('/').at(-1)
      const reply = await postgres.rpc(uid, fn, body)
      if (fn === 'ezg_commit' && controls.loseNextReceipt) {
        controls.loseNextReceipt = false
        return send(500, {message:'Simulated lost receipt'})
      }
      send(200, reply)
    } catch (error) { send(400, { code:'P0001', message: error.message }) }
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  const endpoint = 'http://127.0.0.1:' + api.address().port
  // 从不读取开发者的真实云项目配置。
  const define = {
    'import.meta.env.VITE_GRID_SUPABASE_URL': JSON.stringify(endpoint),
    'import.meta.env.VITE_GRID_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_local_grid_test'),
  }
  let site
  const close = async () => {
    await site?.close()
    api.closeAllConnections()
    await new Promise(resolve => api.close(resolve))
    await postgres.db.close()
  }
  try {
    site = await createServer({ envFile:false, define, logLevel:'error', server:{ host:'127.0.0.1',port:0, hmr:false }, cacheDir:'node_modules/.vite-grid-test' })
    await site.listen()
    return { ...postgres, controls, endpoint, requests, close, url: 'http://127.0.0.1:' + site.httpServer.address().port }
  } catch (error) { await close(); throw error }
}
