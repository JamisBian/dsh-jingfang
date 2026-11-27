# Changelog

## 0.1.1

- chore: 工具出口统一走 `jsonSafe()` 深清洗（新增 `lib/engine/json-safe.js`）：丢弃 `undefined` 键、`NaN`/`±Infinity` 转 `null`、`BigInt`/`Date` 转字符串、循环引用转 `'[Circular]'`，与 `dsh-zhongzhong` 0.2.2 保持同一套出口防护。宿主对工具返回值做 JSON 往返校验，`undefined` 键在往返后消失会被判为 `value is not lossless JSON`——`dsh-zhongzhong` 的 `zhongzhong_prescribe` 正是栽在此处。本仓库实测现状无此问题（六个工具主路径均为无损 JSON），本次属预防性加固。
- test: 新增 `test/json-safe.test.mjs`：`jsonSafe` 单测 + `jingfang_formula` / `differentiate` / `evidence` / `prescribe`（出方与拒绝两条分支）/ `discuss` 的返回值无损 JSON 断言。
