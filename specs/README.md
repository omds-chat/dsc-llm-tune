# dsc 插件规范区

本目录与 [schemas/](../schemas/runtime/meta.json) 一起收拢 dsc 插件的运行时规范、开发规范与 JSON Schema。规范内容来自 DeepSeek-Chat-Enhanced 的 `dsc-plugin-engine` 实现与其开发文档,正文随本仓库从 dsc-plugin-template 复制保留,本仓库只做收拢、机器可校验化与本地校验,不新增规则;当前同步 dsc-plugin-template 的 `spec_version` 1.3.0。

## 内容

| 文件 | 内容 |
|:---:|:---:|
| [plugin-runtime-spec.md](plugin-runtime-spec.md) | 运行时规范:产物形态与体积上限、导出契约、生命周期与超时、能力与限流、上下文成员(可见范围、事件、提示与设置、插件数据、大体积数据与 IndexedDB、联网与外源请求、资产读取与下载、请求前补丁、插件设置表面、UI 槽位、供应端点与按端点执行)、安全边界、错误降级 |
| [plugin-develop-spec.md](plugin-develop-spec.md) | 开发规范:清单字段与校验、UI 槽位白名单、资产声明块、版本与依赖、运行时 meta、作者签名与公钥位置、分发要求 |
| [spec-version.json](spec-version.json) | 规范版本与 Schema 路径,供其他仓库引用时锁定 |
| [../schemas/manifest/plugin-manifest.schema.json](../schemas/manifest/plugin-manifest.schema.json) | 清单 Schema |
| [../schemas/runtime/meta.json](../schemas/runtime/meta.json) | 运行时 meta Schema |
| [../schemas/examples/](../schemas/examples) | Schema 的正例与反例 |
| [../scripts/validate-specs.mjs](../scripts/validate-specs.mjs) | 零依赖校验脚本 |

## 权威来源与引用约定

- 权威来源是 `dsc-plugin-engine` 的实现:清单校验、能力表、限流、加载与签名都以实现为准;实现与文档不一致时以实现为准,并在「已知差异」里保留两侧口径。
- 规范的源头是 dsc-plugin-template 的 `specs/`:需要引用规范版本时按上游的 `spec_version` 选定,并用 git 标签或提交固定,不要引用浮动分支;Schema 路径以 [spec-version.json](spec-version.json) 的 `schemas` 字段为准。
- 上游实现变更后,先在上游仓库改规范与 Schema,再升 `spec_version`,最后把副本同步到本仓库;`dsc_core` 字段记录对应的宿主版本。
- 本仓库只保留副本用于本地校验,不是规范的发布源;对外引用请指向 dsc-plugin-template。
- 跨仓库引用一律用在线 URL,形如 `https://github.com/omds-chat/dsc-plugin-template/blob/main/specs/plugin-runtime-spec.md`,不写相对路径。相对路径只在发出链接的仓库里成立,到了引用方仓库会指向错误位置,克隆、镜像与离线阅读都会失效。
- 本仓库内部互相引用时才用相对路径,便于本地预览与链接检查;本仓库引用其他仓库的文档同样用在线 URL,不写 `../其他仓库/...`。
- 插件联网采用产品裁定:插件联网必须受插件引擎管控,由引擎暴露的接口提供联网能力,细则见[运行时规范](plugin-runtime-spec.md) 5.5。该条不是对 `dsc-plugin-engine` 现有行为的记述:插件与宿主同源、跑在页面主线程,引擎在技术上无法阻止插件调用全局 `fetch`,因此按契约约束写入,违反属于不合规,会在收录审核与运行日志里被指出。它也不是「上游文档与实现不一致」,所以不列入下文「已知差异」表。

## 校验

```bash
node scripts/validate-specs.mjs                          # 自检 Schema、样例与本仓库 meta 数据
node scripts/validate-specs.mjs <清单文件>                # 校验单个清单
node scripts/validate-specs.mjs <meta.json> --schema meta # 校验单个运行时 meta
```

脚本只用 Node 内置模块,不联网、不安装依赖。自检覆盖:规范版本与 Schema 路径一致、Schema 结构可用、正例通过、反例被拒绝、`package.json` 派生的 meta 通过运行时 meta Schema。若磁盘上存在构建产出的 `meta.json`,也会一并校验。

## 已知差异

本仓的规范正文、Schema 与样例集已和 dsc-plugin-template 的 `spec_version` 1.3.0 逐字对齐,校验脚本除下表所列的本地构建适配检查外与模板一致。下表只记录本仓相对上游模板仍存在的本地差异,每行给出上游位置,不修改上游文档:

| 主题 | 上游(dsc-plugin-template)口径 | 本仓口径 | 上游位置 |
|:---:|:---:|:---:|:---:|
| 构建脚本的 meta 推导 | `build.mjs` 的 `buildMeta` 与 `scripts/validate-specs.mjs` 都把 `capabilities`、`mounts`、`slots`、`conflicts` 四项原样搬运 | `scripts/validate-specs.mjs` 已同步为四项都搬运;`build.mjs` 的 `buildMeta` 沿用本插件的精简输出,只写 `name`、`version`、`license`、`description`、`author`、`repo_link`、`dependencies` 与可选 `home_page`,不搬运这四项。`package.json` 的 `dsc` 块未声明这四项,当前 `dist/meta.json` 校验不受影响;运行时清单以产物导出的 `manifest` 为准 | dsc-plugin-template 的 `build.mjs` 的 `buildMeta` 与 `scripts/validate-specs.mjs` |
| 校验脚本的构建一致性检查 | 模板 `scripts/validate-specs.mjs` 额外读取 `build.mjs` 的 `const MOUNTS` 常量,与挂载点契约比对,缺少该常量即失败 | 本仓 `validate-specs.mjs` 仅在 `build.mjs` 存在该常量时执行这项检查;本仓 `build.mjs` 沿用精简 meta 构建,没有 `MOUNTS`,故跳过。Schema 的挂载点枚举检查及版本、样例、meta 校验未删减 | dsc-plugin-template 的 `scripts/validate-specs.mjs` 中 `build.mjs 的 MOUNTS 与挂载点契约一致` 段 |
| 规范副本说明 | 模板的 `specs/README.md` 以「本仓库是唯一源头、其他仓库只做在线链接」为约定 | 本仓按自身定位把模板规范复制到本地 `specs/`,并在本文件说明来源与校验方式;规范正文本身与模板一致 | dsc-plugin-template 的 `specs/README.md` |
| 类型副本 | 1.3.0 规范列出十三个槽位、完整描述形态与所有能力 | [src/types.ts](../src/types.ts) 是按 1.3.0 对齐的本地精简副本,只展开本插件用到的能力与槽位类型;`PluginUiApi` 的槽位登记成员声明为可选,用于旧宿主运行时探测;槽位描述只展开本插件实际使用的 `message.card`。规范正文与 Schema 未删减,新槽位或新能力仍以模板与宿主源码为准 | dsc-plugin-template 的 `specs/plugin-runtime-spec.md` 5.10 与 `specs/plugin-develop-spec.md` 2.1 |

## 语言

规范正文以中文维护,与上游文档语言一致;仓库根目录的 `README.md` 与 `README.en-US.md` 保持中英两版同步。

## 历史版本列表

本文档只维护最新版本,历史版本由本节的链接负责导航。

- 1.3.0:槽位登记按 `allowedWhen` 做逐槽位校验并拒绝插件声明目录字段;消息动作回调补充只读 `message` 上下文;`events:session` 增补只读生成状态与起止变化;补充移动端右栏整页入口。
- 1.2.0:契约对齐当前宿主,收录十三槽位、`document`/`onSlotDocument`、双参数登记与完整能力表。
