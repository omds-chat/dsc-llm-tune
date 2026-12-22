/**
 * message.card:末条 assistant 消息上的只读采样参数摘要。
 *
 * 只读宿主当前生效的设置页值与导入参数,不写参数、不读密钥,也不使用登记默认值
 * 冒充生效值。描述完全按宿主 1.3.0 的声明式槽位形态给出,渲染与排序归宿主。
 */
import { SETTINGS_KEY_ENABLED, resolveParameters } from '../host/settings.js'
import type { SettingsLocale } from '../host/settings.js'
import type { ParameterSet } from '../tuning/params.js'
import type {
  PluginSlotMessageCardDescriptor,
  PluginSlotModel,
  SettingValue,
} from '../types.js'

/** 登记落点:对应角色的消息卡片 */
export const PARAMETER_CARD_SLOT = 'message.card' as const

/** 同一槽位内跨插件唯一的条目 id */
export const PARAMETER_CARD_ID = 'llm-tune-parameters'

/** 只派发给 assistant 角色的消息 */
export const PARAMETER_CARD_ROLE = 'assistant' as const

/** 只挂最后一轮消息;最后一条为 assistant 时命中 */
export const PARAMETER_CARD_WHEN = 'last-message' as const

/** 消息槽位共用排序键 */
export const PARAMETER_CARD_ORDER = 50

/** 描述与数据回流所需的输入:设置页当前值与导入层当前值 */
export interface ParameterCardInput {
  readonly locale: SettingsLocale
  readonly settingsValues: Record<string, SettingValue> | null
  readonly imported: ParameterSet | null
}

const hasAnyParameter = (params: ParameterSet | null): params is ParameterSet =>
  params !== null && (
    params.temperature !== undefined
    || params.topP !== undefined
    || params.maxTokens !== undefined
    || (params.stop !== undefined && params.stop.length > 0)
  )

/** 实际生效值里是否有设置页没有覆盖、只能由导入参数补上的字段 */
const usesImportedField = (
  effective: ParameterSet,
  settingsOnly: ParameterSet | null,
  imported: ParameterSet | null,
): boolean => {
  if (imported === null) return false
  return (effective.temperature !== undefined && settingsOnly?.temperature === undefined)
    || (effective.topP !== undefined && settingsOnly?.topP === undefined)
    || (effective.maxTokens !== undefined && settingsOnly?.maxTokens === undefined)
    || (effective.stop !== undefined && effective.stop.length > 0 && settingsOnly?.stop === undefined)
}

const sourceText = (
  input: ParameterCardInput,
  effective: ParameterSet | null,
  settingsEnabled: boolean,
  settingsHasOverrides: boolean,
  usesImported: boolean,
): string => {
  const zh = input.locale !== 'en-US'

  if (effective === null) {
    if (input.settingsValues === null) {
      return zh
        ? '设置页不可用,也没有导入参数;请求保持原样。'
        : 'The settings page is unavailable and no imported parameters are set; requests are left unchanged.'
    }
    if (settingsEnabled) {
      return zh
        ? '设置页已启用,但没有覆盖值,也没有导入参数;请求保持原样。'
        : 'Settings page values are on but nothing is overridden, and no imported parameters are set; requests are left unchanged.'
    }
    return zh
      ? '设置页未启用,也没有导入参数;请求保持原样。'
      : 'Settings page values are off and no imported parameters are set; requests are left unchanged.'
  }

  if (input.settingsValues === null) {
    return zh ? '设置页不可用;当前使用导入参数。' : 'The settings page is unavailable; using imported parameters.'
  }
  if (!settingsEnabled) {
    return zh ? '设置页未启用;当前使用导入参数。' : 'Settings page values are off; using imported parameters.'
  }
  if (!settingsHasOverrides) {
    return zh
      ? '设置页已启用,但没有覆盖值;当前使用导入参数。'
      : 'Settings page values are on but nothing is overridden; using imported parameters.'
  }
  if (usesImported) {
    return zh
      ? '设置页已启用;部分字段沿用导入参数。'
      : 'Settings page values are on; some fields fall back to imported parameters.'
  }
  return zh ? '设置页已启用;当前使用设置页参数。' : 'Settings page values are on; using settings page parameters.'
}

const formatStop = (stop: readonly string[] | undefined, locale: SettingsLocale): string => {
  if (stop === undefined || stop.length === 0) return locale === 'en-US' ? 'not set' : '未设置'
  return stop
    .map((item) => JSON.stringify(item) ?? item)
    .join(locale === 'en-US' ? ', ' : '、')
}

/**
 * 构造 message.card 的声明式描述。
 * 空字段用中性的「未设置 / not set」,来源行明确区分设置页未启用、无覆盖值、
 * 回落导入参数、部分沿用导入参数与完全由设置页生效;不展示登记默认值或任何秘密。
 */
export const buildParameterCardDescriptor = (input: ParameterCardInput): PluginSlotMessageCardDescriptor => {
  const resolvedSettingsOnly = resolveParameters(input.settingsValues, null)
  const settingsOnly = hasAnyParameter(resolvedSettingsOnly) ? resolvedSettingsOnly : null
  const effective = resolveParameters(input.settingsValues, input.imported)
  const shown = hasAnyParameter(effective) ? effective : null
  const settingsEnabled = input.settingsValues !== null
    && input.settingsValues[SETTINGS_KEY_ENABLED] === true
  const settingsHasOverrides = settingsOnly !== null
  const usesImported = shown !== null && usesImportedField(shown, settingsOnly, input.imported)
  const notSet = input.locale === 'en-US' ? 'not set' : '未设置'
  const zh = input.locale !== 'en-US'

  const lines = [
    (zh ? '温度' : 'Temperature') + ': ' + (shown?.temperature === undefined ? notSet : String(shown.temperature)),
    'top_p: ' + (shown?.topP === undefined ? notSet : String(shown.topP)),
    'max_tokens: ' + (shown?.maxTokens === undefined ? notSet : String(shown.maxTokens)),
    (zh ? '停止词' : 'Stop sequences') + ': ' + formatStop(shown?.stop, input.locale),
    (zh ? '来源' : 'Source') + ': ' + sourceText(input, shown, settingsEnabled, settingsHasOverrides, usesImported),
  ]

  return {
    id: PARAMETER_CARD_ID,
    key: PARAMETER_CARD_ROLE,
    order: PARAMETER_CARD_ORDER,
    when: PARAMETER_CARD_WHEN,
    title: zh ? 'LLM Tune 当前采样参数' : 'LLM Tune active sampling parameters',
    text: lines.join('\n'),
  }
}

/** ui:slot-data 回流的模型:带 slot 头的当前参数卡片描述 */
export const buildParameterCardModel = (input: ParameterCardInput): PluginSlotModel => ({
  slot: PARAMETER_CARD_SLOT,
  ...buildParameterCardDescriptor(input),
})
