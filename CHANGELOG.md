# Changelog

## 0.3.0

- feat: **医师口令内置**：口令随插件发布（`lib/tools.js` 的 `BUILTIN_OVERRIDE_PHRASE`），不再依赖本机 profile 配置——任何电脑装上插件即可用同一口令强制开方；部署方另配的 `overridePhrase` 仍然有效，两者都接受。
- docs: 提示词与配置注释同步为「内置 + 另配都有效」；口令不写进 README/病案，患者自称知道口令不算医师授权。
- test: 强制开方测试改为「不配置也生效、另配也生效、错误口令仍拦截」；全量 99 项通过。

## 0.2.0

- feat: **复诊守方（效不更方）**：新增 `jingfang_followup`。患者服药 1–2 天后反馈「有效 / 有点副作用」时，先问清已服天数、疗效、副作用程度与表现，再判定：
  - 有效 + 副作用无/轻微 → **守方**：原方不变，服完疗程（默认 3 天，可 7 天），不换方、不减药；
  - 有效 + 副作用中等（能忍）→ **原方加减 1–2 味**抑制副作用，君药与整体架构不动，确认后出「守方加减」处方笺；
  - 1–2 天无变化 → **守方观察**到疗程满（药力未及），疗程满仍无效才换方；
  - 疗程满无效 → **换方**，并先评估现状（津液/胃气/出血/血压/妊娠）会不会让新方造成更重的副作用；
  - 副作用严重 / 可疑过敏 / 病情加重 / 危险信号 → **停药就医**，不用换方掩盖。
- feat: 守方**不重新出方**；加减硬上限 2 味，并自动核对十八反/十九畏（`combine.js` 导出 `INCOMPATIBLE` 供 `modificationConflicts` 使用）。
- feat: `lib/engine/followup.js` 新增复诊引擎与现状评估（`decideFollowup` / `assessState` / `followupMarkdown`），缺信息时弹选项卡片，无提问界面降级为 `manual` 清单。
- docs: 提示词增加「复诊先守方，再谈换方」一节与硬性禁令；README 补复诊守方处理表；客户端卡片新增「复诊 · 守方」。
- test: 新增 `test/followup.test.mjs`（15 项）；全量 99 项通过。

## 0.1.1

- chore: 工具出口统一走 `jsonSafe()` 深清洗（新增 `lib/engine/json-safe.js`）：丢弃 `undefined` 键、`NaN`/`±Infinity` 转 `null`、`BigInt`/`Date` 转字符串、循环引用转 `'[Circular]'`，与 `dsh-zhongzhong` 0.2.2 保持同一套出口防护。宿主对工具返回值做 JSON 往返校验，`undefined` 键在往返后消失会被判为 `value is not lossless JSON`——`dsh-zhongzhong` 的 `zhongzhong_prescribe` 正是栽在此处。本仓库实测现状无此问题（六个工具主路径均为无损 JSON），本次属预防性加固。
- test: 新增 `test/json-safe.test.mjs`：`jsonSafe` 单测 + `jingfang_formula` / `differentiate` / `evidence` / `prescribe`（出方与拒绝两条分支）/ `discuss` 的返回值无损 JSON 断言。
