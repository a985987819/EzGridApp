import { afterEach, expect, it, vi } from 'vitest'
import { buildVersion } from '../../../scripts/buildVersion'

afterEach(()=>vi.unstubAllEnvs())

it('仅更新 Supabase 公开配置也会更新 PWA 构建号，文件名不含配置原文', () => {
  const release = () => buildVersion('/','test').workerInfoFile
  vi.stubEnv('EZGRID_BUILD_ID',undefined)
  vi.stubEnv('VITE_GRID_SUPABASE_URL','')
  vi.stubEnv('VITE_GRID_SUPABASE_PUBLISHABLE_KEY','')
  const local=release()
  vi.stubEnv('VITE_GRID_SUPABASE_URL','https://test-project.supabase.co')
  const endpoint=release()
  vi.stubEnv('VITE_GRID_SUPABASE_PUBLISHABLE_KEY','sb_publishable_test_only')
  const cloud=release()
  expect(new Set([local,endpoint,cloud]).size).toBe(3)
  expect(release()).toBe(cloud)
  expect(cloud).toMatch(/^release-[a-f0-9]{16}\.js$/)
})
