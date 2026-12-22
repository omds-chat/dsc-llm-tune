import type { PluginManifest } from './types.js'

/**
 * 插件清单,从地址安装时由产物自带的 manifest 提供。
 *
 * conflicts 是本插件这一侧的互斥声明:dsc-humanize 也改写同一次请求的采样参数,
 * 同时启用时补丁会按登记顺序互相覆盖。宿主按 conflicts 判定冲突但不拒绝安装:
 * 对方已启用时本插件保持停用并写入待决定冲突,由用户在插件面板选择保留哪一个。
 * 双向互斥的另一侧由 dsc-humanize 的清单声明。
 *
 * settings:locale 与 settings:surface 是宿主插件设置表面的两项申请:前者读宿主语言
 * 用于字段标签与消息卡片选词,后者在激活期登记参数字段描述,由宿主渲染设置表单。
 * ui:slot 与 slots 的 message.card 白名单用于登记末条 assistant 消息上的只读参数摘要卡;
 * 它只展示当前生效值,不登记动作回调。ui:slot-data 是旧版挂载点残留,1.3.0 的槽位授权
 * 只按 ui:slot 与 slots 白名单逐位置判定;保留该挂载点只用于兼容旧宿主。
 */
export const manifest: PluginManifest = {
  id: 'dsc-llm-tune',
  name: 'LLM Tune',
  version: '0.1.2',
  engines: '^1.0.0',
  conflicts: ['dsc-humanize'],
  capabilities: ['notify', 'plugins:storage', 'chat:request', 'settings:locale', 'settings:surface', 'ui:slot'],
  mounts: ['chat:before-request', 'ui:slot-data'],
  slots: ['message.card'],
}
