/**
 * 规范同步回归:锁定本仓库的本地规范、Schema 与类型声明对齐 dsc-plugin-template 1.3.0。
 * 只读本地文件,不联网,不启动宿主。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (relativePath: string): string => readFileSync(new URL(relativePath, import.meta.url), 'utf8')
const readJson = (relativePath: string) => JSON.parse(read(relativePath))

const SLOTS_1_3 = [
  'nav.panel',
  'conversation.tabs',
  'settings.page',
  'session.panel.section',
  'nav.side',
  'composer.toolbar',
  'composer.notice',
  'overlay.notice',
  'message.actions',
  'menu.item',
  'message.user-actions',
  'conversation.header.actions',
  'message.card',
]

test('spec-version.json: spec_version 为 1.3.0,dsc_core 为 1.0.0,Schema 路径指向本地文件', () => {
  const version = readJson('../../specs/spec-version.json')
  assert.equal(version.spec_version, '1.3.0')
  assert.equal(version.dsc_core, '1.0.0')
  assert.equal(version.schemas.manifest, 'schemas/manifest/plugin-manifest.schema.json')
  assert.equal(version.schemas.runtime_meta, 'schemas/runtime/meta.json')
})

test('manifest 与 runtime meta Schema 的槽位枚举一致且为 1.3.0 的十三个槽位', () => {
  const manifestSchema = readJson('../../schemas/manifest/plugin-manifest.schema.json')
  const metaSchema = readJson('../../schemas/runtime/meta.json')
  const expected = [...SLOTS_1_3].sort()
  assert.deepEqual([...manifestSchema.$defs.slot.enum].sort(), expected)
  assert.deepEqual([...metaSchema.$defs.slot.enum].sort(), expected)
})

test('src/types.ts 的 1.3.0 槽位类型与 Schema 的十三个槽位一致', () => {
  const types = read('../../src/types.ts')
  const matched = /export type PluginSlotName =\n([\s\S]*?)\n\n/.exec(types)
  assert.ok(matched !== null, '找不到 PluginSlotName 联合类型')
  const names = [...matched[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1])
  assert.deepEqual([...names].sort(), [...SLOTS_1_3].sort())
  for (const keyword of [
    'priority?: number',
    'when?: PluginSlotWhen',
    'readonly generating: boolean',
    'slots?: PluginSlotName[]',
    'readonly message?: PluginSlotActionMessageContext',
    'registerSlot?(slot: PluginSlotName, descriptor: PluginSlotDescriptorBody): PluginSlotHandle',
    'onSlotData?(slot: PluginSlotName, handler: PluginSlotDataHandler): () => void',
  ]) {
    assert.ok(types.includes(keyword), '类型声明缺少 ' + keyword)
  }
})

test('规范正文与规范区 README 已同步 1.3.0 契约要点', () => {
  const runtime = read('../../specs/plugin-runtime-spec.md')
  const develop = read('../../specs/plugin-develop-spec.md')
  const readme = read('../../specs/README.md')
  for (const slot of SLOTS_1_3) {
    assert.ok(runtime.includes(slot), '运行时规范缺少槽位 ' + slot)
    assert.ok(develop.includes(slot), '开发规范缺少槽位 ' + slot)
  }
  for (const keyword of ['十三个槽位', 'allowedWhen', 'invalid-when', 'onSlotDocument', 'generating', '移动端', 'message.actions']) {
    assert.ok(runtime.includes(keyword), '运行时规范缺少 ' + keyword)
  }
  assert.ok(develop.includes('十三个槽位'))
  assert.ok(develop.includes('registerSlot(slot, descriptor)'))
  assert.ok(readme.includes('spec_version') && readme.includes('1.3.0'))
  assert.ok(!runtime.includes('本版开放十个槽位'))
})

test('校验脚本按模板 1.3.0 从 package.json 搬运四项 meta 字段', () => {
  const script = read('../../scripts/validate-specs.mjs')
  assert.ok(script.includes("['capabilities', 'mounts', 'slots', 'conflicts']"))
})
