# Changelog

## 0.4.0

- feat: **对齐 dsh-zhongzhong 上线后的通用调整**（经方部分）：
  - **预填病历**：`/jingfang` 后附 JSON 可作为 initial case；`consult` 跳过已填字段、`askedQuestions`、`asked` 选项，整卡无内容时不再空跑；主诉/症状/舌脉齐全时提示直接 `differentiate`。
  - **最终数据**：所有带 `case` 入参的工具在返回值与卡片末尾附 `final_data`（按输入 JSON 字段格式，完整保留 `worsened`、`askedQuestions`、`boosts`、`familyAnswers`、`selectedFormula` 等内部状态），模型最终答复原样回传即可复现。
  - **下一轮问诊**：`jingfang_consult({ stage: "revisit" })` 在严重副作用停药后只补问新出现/加重/指标变化；旧病历与已采集内容沿用，已问过的题不再重复。
  - **用法核对**：`jingfang_followup` 先问是否按处方说明服用（剂量/次数/煎法/服法）；未按说明或说不清时返回 `status=usage`，先纠正用法、不加减换方，不把副作用直接归因于方证。严重副作用停药后带 `reconsult=true` 转 `revisit`。
  - **方族 boost 与选方持久化**：方族答案写入 `case.familyAnswers`、boost 写入 `case.boosts`；`rankFormulas` 默认读取 boost，`differentiate`/`evidence`/高匹配例外/`prescribe` 共用同一口径。`choose_formula` 与 `selected_formula` 的选择写入 `case.selectedFormula`，重入不再重复问。
  - **判定前补问**：`differentiate` 在给出结论前强制从 top-8 候选补问一次尚未采集的主症（w≥3），减少过早停止提问。
  - **年龄直填**：`age` 改为直接填写周岁（支持 43 / 43岁 / 四十三 / 十八周岁），不再点选年龄段；分段表仅兼容旧会话。
  - **危险信号**：补充妊娠期出血/腹痛/发热、3 岁以下幼儿急性症状、出血伴明显乏力等红旗。
  - **技能注册**：等待 `skills` 服务挂载后再注册 `/jingfang`，POINTER 与技能一起出现，避免菜单错位。
  - **质疑判定**：与首选差 <4% 的并列首选不再误判为 `revise`；`discuss` 依据中补充高匹配例外说明。
- fix: `classicEvidence` 纳入症状库别名，问诊用词与原文表述更容易对上；`prescribe` 处方笺新增「高匹配度例外」专节与用药警示。
- feat: 中文期刊检索式改为「方名 + 本案最高权重主症」，零命中自动放宽为方名重查（与 dsh-zhongzhong 同一口径）；PubMed 三层证据不变。
- docs: 提示词、README、客户端卡片同步预填 JSON、final_data、revisit、用法核对与 boost 持久化。
- test: 新增预填/最终数据/方族持久化/双候选选择写回/年龄直填/下一轮问诊/用法核对/红旗测试；全量 111 项通过。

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
