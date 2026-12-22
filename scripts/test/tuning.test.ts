import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { createBeforeRequestHandler } from '../../src/host/request-patch.ts'
import { createSettingsDescriptor, SETTINGS_DEFAULTS, stopFromText } from '../../src/host/settings.ts'
import { PARAMS_STORAGE_KEY } from '../../src/host/store.ts'
import {
  activate,
  clearParameters,
  deactivate,
  getActiveParameters,
  importParameters,
  manifest,
} from '../../src/index.ts'
import { buildParameterCardDescriptor, PARAMETER_CARD_ID, PARAMETER_CARD_SLOT } from '../../src/slots/parameter-card.ts'
import { resolveParameters } from '../../src/host/settings.ts'
import { readParameters } from '../../src/tuning/params.ts'
import type { ParameterSet } from '../../src/tuning/params.ts'
import type {
  ChatBeforeRequestHandler,
  PluginContext,
  PluginSlotDataHandler,
  PluginSlotDescriptorBody,
  PluginSlotName,
  SettingDescriptor,
  SettingValue,
} from '../../src/types.ts'

/** 合法参数文档,各字段都在边界内 */
const VALID_DOCUMENT = JSON.stringify({
  paramsVersion: 1,
  temperature: 0.7,
  topP: 0.9,
  maxTokens: 2048,
  stop: ['\n\nUser:'],
})

interface FakeContext {
  context: PluginContext
  handlers: ChatBeforeRequestHandler[]
  logs: string[]
  notices: string[]
  values: Map<string, unknown>
  /** 设置表面:登记的描述与设置页的当前值,由用例按需改写 */
  registered: SettingDescriptor | null
  settingsValues: Record<string, SettingValue>
  /** 设置值读取是否抛错;模拟限流等读取失败 */
  failValues: boolean
  /** ui:slot:登记记录、数据处理器与失败注入 */
  slotRegistrations: Array<{ slot: PluginSlotName; descriptor: PluginSlotDescriptorBody }>
  slotDataHandlers: Map<PluginSlotName, PluginSlotDataHandler>
  slotReject: Error | null
  failSlotData: boolean
}

/**
 * 只实现本插件用到的成员:日志、notify、设置表面、插件存储与 chat:request。
 * 设置页默认没有任何覆盖值,settingsValues 为空对象等价于「开关关闭、无覆盖值」。
 */
const createFakeContext = (initial?: Record<string, unknown>): FakeContext => {
  const handlers: ChatBeforeRequestHandler[] = []
  const logs: string[] = []
  const notices: string[] = []
  const values = new Map<string, unknown>(Object.entries(initial ?? {}))

  const fake: FakeContext = {
    context: null as unknown as PluginContext,
    handlers,
    logs,
    notices,
    values,
    registered: null,
    settingsValues: {},
    failValues: false,
    slotRegistrations: [],
    slotDataHandlers: new Map(),
    slotReject: null,
    failSlotData: false,
  }

  fake.context = {
    id: 'dsc-llm-tune',
    version: '0.1.2',
    log: (message) => {
      logs.push(message)
    },
    ui: {
      notify: (key) => {
        notices.push(key)
      },
      registerSlot: (slot, descriptor) => {
        if (fake.slotReject !== null) throw fake.slotReject
        fake.slotRegistrations.push({ slot, descriptor })
        return {
          slot,
          id: descriptor.id,
          dispose: () => {
            const index = fake.slotRegistrations.findIndex((entry) => entry.slot === slot && entry.descriptor.id === descriptor.id)
            if (index >= 0) fake.slotRegistrations.splice(index, 1)
          },
        }
      },
      onSlotData: (slot, handler) => {
        if (fake.failSlotData) throw new Error('slot data denied')
        fake.slotDataHandlers.set(slot, handler)
        return () => {
          fake.slotDataHandlers.delete(slot)
        }
      },
    },
    settings: {
      locale: () => Promise.resolve('zh-CN'),
      register: (descriptor) => {
        fake.registered = descriptor
        return () => {
          fake.registered = null
        }
      },
      values: () => {
        if (fake.failValues) throw new Error('rate limited')
        return { ...fake.settingsValues }
      },
    },
    storage: {
      get: (key) => (values.has(key) ? values.get(key) : null),
      set: (key, value) => {
        values.set(key, value)
      },
      remove: (key) => {
        values.delete(key)
      },
    },
    chat: {
      onBeforeRequest: (handler) => {
        handlers.push(handler)
        return () => undefined
      },
    },
  }

  return fake
}

/** 每个用例从未激活、无参数开始,避免模块级状态互相影响 */
const reset = async (): Promise<void> => {
  deactivate()
  clearParameters()
}

test('请求前处理器: 没有设定参数时返回 null', () => {
  const handler = createBeforeRequestHandler({ params: () => null })
  assert.equal(handler({ lastUserMessage: 'hi' }), null)
})

test('请求前处理器: 参数映射成宿主补丁', () => {
  const handler = createBeforeRequestHandler({
    params: () => ({ temperature: 0.7, topP: 0.9, maxTokens: 2048, stop: ['END'] }),
  })

  assert.deepEqual(handler({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['END'],
  })
})

test('请求前处理器: 参数集合为空对象时返回 null', () => {
  const handler = createBeforeRequestHandler({ params: () => ({}) })
  assert.equal(handler({ lastUserMessage: 'hi' }), null)
})

test('请求前处理器: 停止词为空数组时不进补丁', () => {
  const handler = createBeforeRequestHandler({ params: () => ({ temperature: 1, stop: [] }) })
  assert.deepEqual(handler({ lastUserMessage: 'hi' }), { temperature: 1 })
})

test('readParameters: 合法文档被接受', () => {
  const result = readParameters(JSON.parse(VALID_DOCUMENT) as unknown)
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok ? result.params : null, {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('readParameters: 版本不符按 unsupported-version 拒绝', () => {
  const result = readParameters({ paramsVersion: 2, temperature: 0.5 })
  assert.equal(result.ok, false)
  assert.equal(result.ok ? null : result.error.code, 'unsupported-version')
})

test('readParameters: 越界与类型错误按 invalid-parameters 拒绝', () => {
  const cases: [unknown, string][] = [
    [{ paramsVersion: 1, temperature: 3 }, '/temperature'],
    [{ paramsVersion: 1, topP: 1.5 }, '/topP'],
    [{ paramsVersion: 1, maxTokens: 0 }, '/maxTokens'],
    [{ paramsVersion: 1, maxTokens: 12.5 }, '/maxTokens'],
    [{ paramsVersion: 1, temperature: 'warm' }, '/temperature'],
    [{ paramsVersion: 1, stop: 'END' }, '/stop'],
    [{ paramsVersion: 1, stop: ['a', 'b', 'c', 'd', 'e'] }, '/stop'],
    [{ paramsVersion: 1, stop: ['x'.repeat(33)] }, '/stop/0'],
    [{ paramsVersion: 1, stop: [''] }, '/stop/0'],
    [{ paramsVersion: 1, temperature: 0.5, top_p: 0.9 }, '/top_p'],
    ['not-an-object', undefined],
  ]

  for (const [document, path] of cases) {
    const result = readParameters(document)
    assert.equal(result.ok, false, JSON.stringify(document))
    if (!result.ok) {
      assert.equal(result.error.code, 'invalid-parameters')
      assert.equal(result.error.path, path)
    }
  }
})

test('readParameters: 空停止词数组按未设定处理', () => {
  const result = readParameters({ paramsVersion: 1, temperature: 1, stop: [] })
  assert.equal(result.ok, true)
  assert.equal(result.ok ? 'stop' in result.params : true, false)
})

test('readParameters: 停止词按原样保留,只去掉完全重复的项', () => {
  const result = readParameters({ paramsVersion: 1, stop: [' END ', ' END ', '\n\n'] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.ok ? result.params.stop : null, [' END ', '\n\n'])
})

test('importParameters: 非法 JSON 返回 invalid-json', () => {
  const result = importParameters('{ not json')
  assert.equal(result.ok, false)
  assert.equal(result.ok ? null : result.error.code, 'invalid-json')
})

test('importParameters: 未激活时只装配到内存', () => {
  reset()
  const result = importParameters(VALID_DOCUMENT)
  assert.equal(result.ok, true)
  assert.equal(result.ok ? result.persisted : null, false)
  assert.equal(getActiveParameters()?.temperature, 0.7)
})

test('activate: 申请 chat:request 并注册请求前处理器', async () => {
  await reset()
  const fake = createFakeContext()

  await activate(fake.context)

  assert.equal(fake.handlers.length, 1)
  assert.deepEqual(fake.notices, ['pluginInstallDone'])
  assert.ok(fake.registered !== null, '设置表面已登记')
  assert.ok(fake.logs.some((message) => message.includes('未找到参数文档')))
  assert.equal(fake.handlers[0]?.({ lastUserMessage: 'hi' }), null)
})

test('activate: 从插件存储装配参数并写进补丁', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })

  await activate(fake.context)

  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
  assert.ok(fake.logs.some((message) => message.includes('已装配参数')))
})

test('activate: 存储里的参数文档不合法时保持未设定', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: { paramsVersion: 1, temperature: 9 } })

  await activate(fake.context)

  assert.equal(fake.handlers[0]?.({ lastUserMessage: 'hi' }), null)
  assert.ok(fake.logs.some((message) => message.includes('参数文档不可用')))
})

test('importParameters: 激活后写入插件存储,清除后回到 null', async () => {
  await reset()
  const fake = createFakeContext()
  await activate(fake.context)

  const imported = importParameters(VALID_DOCUMENT)
  assert.equal(imported.ok ? imported.persisted : null, true)
  assert.deepEqual(fake.values.get(PARAMS_STORAGE_KEY), JSON.parse(VALID_DOCUMENT) as unknown)
  assert.equal(fake.handlers[0]?.({ lastUserMessage: 'hi' })?.temperature, 0.7)

  assert.equal(clearParameters(), true)
  assert.equal(fake.values.has(PARAMS_STORAGE_KEY), false)
  assert.equal(getActiveParameters(), null)
  assert.equal(fake.handlers[0]?.({ lastUserMessage: 'hi' }), null)
})

test('importParameters: 写入存储失败时仍装配并返回 persisted=false', async () => {
  await reset()
  const fake = createFakeContext()
  fake.context.storage.set = () => {
    throw new Error('quota exceeded')
  }
  await activate(fake.context)

  const imported = importParameters(VALID_DOCUMENT)
  assert.equal(imported.ok, true)
  assert.equal(imported.ok ? imported.persisted : null, false)
  assert.equal(getActiveParameters()?.maxTokens, 2048)
  assert.ok(fake.logs.some((message) => message.includes('quota exceeded')))
})

test('deactivate 后可以重新激活并重新注册处理器', async () => {
  await reset()

  const first = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  await activate(first.context)
  deactivate()

  const second = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  await activate(second.context)

  assert.equal(first.handlers.length, 1)
  assert.equal(second.handlers.length, 1)
  assert.equal(second.handlers[0]?.({ lastUserMessage: 'hi' })?.temperature, 0.7)
})

/** 设置页的登记默认值,给用例构造「只有部分字段被改过」的值表 */
const DEFAULT_SETTINGS: Record<string, SettingValue> = {
  enabled: SETTINGS_DEFAULTS.enabled as boolean,
  temperature: SETTINGS_DEFAULTS.temperature as number,
  'top-p': SETTINGS_DEFAULTS['top-p'] as number,
  'max-tokens': SETTINGS_DEFAULTS['max-tokens'] as number,
  stop: SETTINGS_DEFAULTS.stop as string,
}

test('resolveParameters: 设置值生效,开关打开且字段被改过时以设置页为准', () => {
  const values: Record<string, SettingValue> = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    temperature: 0.3,
    'top-p': 0.5,
    'max-tokens': 512,
    stop: 'END, DONE',
  }

  assert.deepEqual(resolveParameters(values, null), {
    temperature: 0.3,
    topP: 0.5,
    maxTokens: 512,
    stop: ['END', 'DONE'],
  })
})

test('resolveParameters: 开关关闭时回落导入值,设置值不参与', () => {
  const values: Record<string, SettingValue> = {
    ...DEFAULT_SETTINGS,
    enabled: false,
    temperature: 0.3,
    stop: 'SETTINGS-STOP',
  }
  const imported: ParameterSet = { temperature: 0.7, topP: 0.9, stop: ['\n\nUser:'] }

  assert.deepEqual(resolveParameters(values, imported), {
    temperature: 0.7,
    topP: 0.9,
    stop: ['\n\nUser:'],
  })
})

test('resolveParameters: 两侧皆无时返回 null', () => {
  assert.equal(resolveParameters(null, null), null)
  assert.equal(resolveParameters({}, null), null)
  assert.equal(resolveParameters(DEFAULT_SETTINGS, null), null)
  assert.equal(resolveParameters({ ...DEFAULT_SETTINGS, enabled: true }, null), null)
})

test('resolveParameters: 逐字段合并,设置页没改过的字段回落导入值', () => {
  const values: Record<string, SettingValue> = { ...DEFAULT_SETTINGS, enabled: true, temperature: 0.3 }
  const imported: ParameterSet = { temperature: 0.7, topP: 0.9, maxTokens: 2048, stop: ['A'] }

  assert.deepEqual(resolveParameters(values, imported), {
    temperature: 0.3,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['A'],
  })
})

test('resolveParameters: 设置值等于登记默认值按未改动处理,回落导入值', () => {
  const values: Record<string, SettingValue> = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    'max-tokens': SETTINGS_DEFAULTS['max-tokens'] as number,
  }
  const imported: ParameterSet = { maxTokens: 2048 }

  assert.deepEqual(resolveParameters(values, imported), { maxTokens: 2048 })
})

test('resolveParameters: 停止词文本非法时该字段回落导入值', () => {
  const tooMany: Record<string, SettingValue> = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    stop: 'a,b,c,d,e',
  }
  const tooLong: Record<string, SettingValue> = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    stop: 'x'.repeat(33),
  }

  const imported: ParameterSet = { stop: ['IMPORTED'] }
  assert.deepEqual(resolveParameters(tooMany, imported), { stop: ['IMPORTED'] })
  assert.deepEqual(resolveParameters(tooLong, imported), { stop: ['IMPORTED'] })
  assert.deepEqual(resolveParameters(tooMany, null), null)
})

test('resolveParameters: 数值越界或类型不对时该字段回落导入值', () => {
  const values: Record<string, SettingValue> = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    temperature: 3,
    'top-p': 'high',
    'max-tokens': 12.5,
  }
  const imported: ParameterSet = { temperature: 0.7, topP: 0.9, maxTokens: 2048 }

  assert.deepEqual(resolveParameters(values, imported), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
  })
})

test('resolveParameters: 读取设置失败(null)与开关关闭一样回落导入值', () => {
  const imported: ParameterSet = { temperature: 0.7 }
  assert.deepEqual(resolveParameters(null, imported), { temperature: 0.7 })
})

test('stopFromText: 逗号分隔、去条目空白、去空条目并去重', () => {
  assert.deepEqual(stopFromText(' END , DONE,, END '), ['END', 'DONE'])
  assert.equal(stopFromText('   '), null)
  assert.equal(stopFromText(''), null)
  // 条目首尾的空白(含换行)按分隔格式去掉,要保留空白的停止词请走导入入口
  assert.deepEqual(stopFromText('\n\nUser:'), ['User:'])
})

test('stopFromText: 超过 4 条或单条超长整份拒绝', () => {
  assert.equal(stopFromText('a,b,c,d,e'), null)
  assert.equal(stopFromText('x'.repeat(33)), null)
})

/** 与宿主 SETTING_KEY_PATTERN 同规则;不从宿主导入,保持本插件测试独立 */
const HOST_SETTING_KEY_PATTERN = /^[a-z][a-z0-9-]{0,63}$/

test('createSettingsDescriptor: 字段、边界与 zh/en 词条成对', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const descriptor = createSettingsDescriptor(locale)
    const keys = descriptor.fields.map((field) => field.key)
    assert.deepEqual(keys, ['enabled', 'temperature', 'top-p', 'max-tokens', 'stop'])

    const byKey = new Map(descriptor.fields.map((field) => [field.key, field]))
    assert.deepEqual(byKey.get('enabled'), {
      key: 'enabled',
      type: 'switch',
      label: locale === 'zh-CN' ? '启用设置页参数' : 'Use settings page values',
      default: false,
    })
    assert.equal(byKey.get('temperature')?.min, 0)
    assert.equal(byKey.get('temperature')?.max, 2)
    assert.equal(byKey.get('top-p')?.min, 0)
    assert.equal(byKey.get('top-p')?.max, 1)
    assert.equal(byKey.get('max-tokens')?.min, 1)
    assert.equal(byKey.get('max-tokens')?.max, 4096)
    assert.equal(byKey.get('stop')?.maxLength, 200)
    for (const field of descriptor.fields) {
      assert.ok(typeof field.label === 'string' && field.label.length > 0)
      assert.ok(field.default !== undefined)
    }
  }
})

test('createSettingsDescriptor: 所有字段键符合宿主规则且唯一', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const keys = createSettingsDescriptor(locale).fields.map((field) => field.key)
    for (const key of keys) {
      assert.match(key, HOST_SETTING_KEY_PATTERN, `${locale}: ${key}`)
    }
    assert.equal(new Set(keys).size, keys.length, `${locale}: 字段键不得重复`)
  }
})

test('createSettingsDescriptor: 不再登记含大写字母的旧设置键', () => {
  for (const locale of ['zh-CN', 'en-US'] as const) {
    const keys = createSettingsDescriptor(locale).fields.map((field) => field.key)
    assert.equal(keys.includes('topP'), false)
    assert.equal(keys.includes('maxTokens'), false)
    assert.deepEqual(keys.filter((key) => /[A-Z]/.test(key)), [])
  }
})

test('activate: 设置值生效,处理器按设置页取值进补丁', async () => {
  await reset()
  const fake = createFakeContext()
  fake.settingsValues = {
    ...DEFAULT_SETTINGS,
    enabled: true,
    temperature: 0.3,
    'top-p': 0.5,
    'max-tokens': 512,
    stop: 'END, DONE',
  }

  await activate(fake.context)

  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.3,
    topP: 0.5,
    maxTokens: 512,
    stop: ['END', 'DONE'],
  })
  assert.ok(fake.logs.some((message) => message.includes('已登记设置表面')))
})

test('activate: 开关关闭时处理器回落导入值,设置值不参与', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.settingsValues = { ...DEFAULT_SETTINGS, enabled: false, temperature: 0.3 }

  await activate(fake.context)

  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('activate: 设置与导入皆无时处理器返回 null', async () => {
  await reset()
  const fake = createFakeContext()
  fake.settingsValues = DEFAULT_SETTINGS

  await activate(fake.context)

  assert.equal(fake.handlers[0]?.({ lastUserMessage: 'hi' }), null)
})

test('activate: 设置页改一个字段,其余字段回落导入值', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.settingsValues = { ...DEFAULT_SETTINGS, enabled: true, temperature: 0.3 }

  await activate(fake.context)

  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.3,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('activate: 读取设置值抛错时回落导入值并写日志', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.settingsValues = { ...DEFAULT_SETTINGS, enabled: true, temperature: 0.3 }
  fake.failValues = true

  await activate(fake.context)

  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
  assert.ok(fake.logs.some((message) => message.includes('读取设置值失败')))
})

test('activate: 宿主没有 settings 成员时按旧宿主处理,导入路径照常工作', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  const legacy = { ...fake.context } as Partial<PluginContext>
  delete legacy.settings
  fake.context = legacy as PluginContext

  await activate(fake.context)

  assert.equal(fake.registered, null)
  assert.ok(fake.logs.some((message) => message.includes('宿主未提供设置表面')))
  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('activate: 设置表面登记失败不阻断激活,回落导入值', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.context.settings.locale = () => Promise.reject(new Error('denied'))

  await activate(fake.context)

  assert.equal(fake.registered, null)
  assert.ok(fake.logs.some((message) => message.includes('登记设置表面失败')))
  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('activate: 英文宿主登记英文标签', async () => {
  await reset()
  const fake = createFakeContext()
  fake.context.settings.locale = () => Promise.resolve('en-US')

  await activate(fake.context)

  const descriptor = fake.registered
  assert.ok(descriptor !== null)
  assert.equal(descriptor.fields[0]?.label, 'Use settings page values')
  const card = fake.slotRegistrations.find((entry) => entry.slot === PARAMETER_CARD_SLOT)?.descriptor
  assert.equal(card?.title, 'LLM Tune active sampling parameters')
  assert.ok(card?.text?.includes('Source:'))
})

test('版本: package.json 与 manifest 为 0.1.2,并声明 message.card 槽位', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }

  assert.equal(pkg.version, '0.1.2')
  assert.equal(manifest.version, '0.1.2')
  assert.ok(manifest.capabilities.includes('ui:slot'))
  assert.deepEqual(manifest.slots, ['message.card'])
  assert.ok(manifest.mounts?.includes('ui:slot-data'))
})

test('参数卡片: 中文描述展示导入回落值与转义停止词,不展示设置页被关闭的旧值', () => {
  const descriptor = buildParameterCardDescriptor({
    locale: 'zh-CN',
    settingsValues: { ...DEFAULT_SETTINGS, enabled: false, temperature: 0.3 },
    imported: { temperature: 0.7, topP: 0.9, maxTokens: 2048, stop: ['\n\nUser:', 'END'] },
  })

  assert.equal(descriptor.id, PARAMETER_CARD_ID)
  assert.equal(descriptor.key, 'assistant')
  assert.equal(descriptor.when, 'last-message')
  assert.equal(descriptor.title, 'LLM Tune 当前采样参数')
  assert.equal(descriptor.items, undefined)
  const text = descriptor.text ?? ''
  assert.ok(text.includes('温度: 0.7'))
  assert.ok(text.includes('top_p: 0.9'))
  assert.ok(text.includes('max_tokens: 2048'))
  assert.ok(text.includes('停止词: "\\n\\nUser:"、"END"'))
  assert.ok(text.includes('设置页未启用;当前使用导入参数。'))
  assert.equal(text.includes('0.3'), false)
})

test('参数卡片: 英文空值用 not set,未设定时明确请求保持原样', () => {
  const descriptor = buildParameterCardDescriptor({ locale: 'en-US', settingsValues: null, imported: null })

  assert.equal(descriptor.title, 'LLM Tune active sampling parameters')
  assert.equal(descriptor.text, [
    'Temperature: not set',
    'top_p: not set',
    'max_tokens: not set',
    'Stop sequences: not set',
    'Source: The settings page is unavailable and no imported parameters are set; requests are left unchanged.',
  ].join('\n'))
})

test('参数卡片: 设置页已启用但无覆盖值时明确回落导入参数', () => {
  const descriptor = buildParameterCardDescriptor({
    locale: 'zh-CN',
    settingsValues: { ...DEFAULT_SETTINGS, enabled: true },
    imported: { temperature: 0.7, topP: 0.9, maxTokens: 2048, stop: ['A'] },
  })

  const text = descriptor.text ?? ''
  assert.ok(text.includes('温度: 0.7'))
  assert.ok(text.includes('max_tokens: 2048'))
  assert.ok(text.includes('设置页已启用,但没有覆盖值;当前使用导入参数。'))
  assert.equal(text.includes('4096'), false)
})

test('参数卡片: 设置页覆盖与导入参数逐字段混用时如实标注', () => {
  const descriptor = buildParameterCardDescriptor({
    locale: 'zh-CN',
    settingsValues: { ...DEFAULT_SETTINGS, enabled: true, temperature: 0.3 },
    imported: { temperature: 0.7, topP: 0.9, maxTokens: 2048, stop: ['END'] },
  })

  const text = descriptor.text ?? ''
  assert.ok(text.includes('温度: 0.3'))
  assert.ok(text.includes('top_p: 0.9'))
  assert.ok(text.includes('max_tokens: 2048'))
  assert.ok(text.includes('停止词: "END"'))
  assert.ok(text.includes('设置页已启用;部分字段沿用导入参数。'))
})

test('参数卡片: 设置页全部覆盖时不再标注导入来源', () => {
  const descriptor = buildParameterCardDescriptor({
    locale: 'zh-CN',
    settingsValues: {
      ...DEFAULT_SETTINGS,
      enabled: true,
      temperature: 0.2,
      'top-p': 0.4,
      'max-tokens': 512,
      stop: 'END, DONE',
    },
    imported: { temperature: 0.7, topP: 0.9, maxTokens: 2048, stop: ['IMPORTED'] },
  })

  const text = descriptor.text ?? ''
  assert.ok(text.includes('温度: 0.2'))
  assert.ok(text.includes('top_p: 0.4'))
  assert.ok(text.includes('max_tokens: 512'))
  assert.ok(text.includes('停止词: "END"、"DONE"'))
  assert.ok(text.includes('设置页已启用;当前使用设置页参数。'))
  assert.equal(text.includes('导入'), false)
})

test('activate: 登记 message.card 只读槽位,onSlotData 回流带 slot 头', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.settingsValues = { ...DEFAULT_SETTINGS, enabled: true, temperature: 0.3 }

  await activate(fake.context)

  assert.equal(fake.slotRegistrations.length, 1)
  const registered = fake.slotRegistrations[0]
  assert.ok(registered)
  assert.equal(registered?.slot, PARAMETER_CARD_SLOT)
  assert.equal(registered?.descriptor.id, PARAMETER_CARD_ID)
  assert.equal(registered?.descriptor.key, 'assistant')
  assert.equal(registered?.descriptor.when, 'last-message')
  assert.equal(registered?.descriptor.title, 'LLM Tune 当前采样参数')
  assert.ok(registered?.descriptor.text?.includes('温度: 0.3'))
  assert.ok(registered?.descriptor.text?.includes('top_p: 0.9'))
  assert.ok(registered?.descriptor.text?.includes('部分字段沿用导入参数。'))
  assert.equal(registered?.descriptor.items, undefined)

  const handler = fake.slotDataHandlers.get(PARAMETER_CARD_SLOT)
  assert.ok(handler)
  const model = handler?.(PARAMETER_CARD_SLOT, PARAMETER_CARD_ID)
  assert.equal(model?.slot, PARAMETER_CARD_SLOT)
  assert.equal(model?.id, PARAMETER_CARD_ID)
  assert.ok(model?.text?.includes('温度: 0.3'))
  assert.equal(handler?.(PARAMETER_CARD_SLOT, 'another-card'), null)
  assert.ok(fake.logs.some((message) => message.includes('已登记当前参数卡片')))
})

test('activate: onSlotData 按当前设置与导入值刷新,设置关闭后回落导入', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.settingsValues = { ...DEFAULT_SETTINGS, enabled: true, temperature: 0.3, 'max-tokens': 512 }
  await activate(fake.context)
  const handler = fake.slotDataHandlers.get(PARAMETER_CARD_SLOT)
  assert.ok(handler)

  let text = handler?.(PARAMETER_CARD_SLOT, PARAMETER_CARD_ID)?.text ?? ''
  assert.ok(text.includes('温度: 0.3'))
  assert.ok(text.includes('max_tokens: 512'))
  assert.ok(text.includes('top_p: 0.9'))
  assert.ok(text.includes('部分字段沿用导入参数。'))

  fake.settingsValues = { ...DEFAULT_SETTINGS, enabled: false, temperature: 0.3, 'max-tokens': 512 }
  text = handler?.(PARAMETER_CARD_SLOT, PARAMETER_CARD_ID)?.text ?? ''
  assert.ok(text.includes('温度: 0.7'))
  assert.ok(text.includes('max_tokens: 2048'))
  assert.ok(text.includes('设置页未启用;当前使用导入参数。'))

  importParameters(JSON.stringify({ paramsVersion: 1, temperature: 0.1 }))
  text = handler?.(PARAMETER_CARD_SLOT, PARAMETER_CARD_ID)?.text ?? ''
  assert.ok(text.includes('温度: 0.1'))
  assert.ok(text.includes('top_p: 未设置'))
  assert.ok(text.includes('max_tokens: 未设置'))
})

test('activate: 旧宿主没有 registerSlot 时只记日志,请求补丁和设置页照常', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  const notify = fake.context.ui.notify
  fake.context.ui = { notify }

  await activate(fake.context)

  assert.equal(fake.slotRegistrations.length, 0)
  assert.ok(fake.logs.some((message) => message.includes('宿主没有 ui:slot 能力')))
  assert.ok(fake.registered !== null)
  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('activate: registerSlot 拒绝 message.card 时只记日志,既有功能不受影响', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.slotReject = new Error('slot-not-granted')

  await activate(fake.context)

  assert.equal(fake.slotRegistrations.length, 0)
  assert.equal(fake.slotDataHandlers.size, 0)
  assert.ok(fake.logs.some((message) => message.includes('登记当前参数卡片失败')))
  assert.ok(fake.logs.some((message) => message.includes('slot-not-granted')))
  assert.ok(fake.registered !== null)
  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})

test('activate: onSlotData 登记失败时保留静态卡片并继续激活', async () => {
  await reset()
  const fake = createFakeContext({ [PARAMS_STORAGE_KEY]: JSON.parse(VALID_DOCUMENT) as unknown })
  fake.failSlotData = true

  await activate(fake.context)

  assert.equal(fake.slotRegistrations.length, 1)
  assert.equal(fake.slotDataHandlers.size, 0)
  assert.ok(fake.logs.some((message) => message.includes('数据刷新失败')))
  assert.deepEqual(fake.handlers[0]?.({ lastUserMessage: 'hi' }), {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stop: ['\n\nUser:'],
  })
})
