// 回归：工具返回值必须是「无损 JSON」
//
// 宿主对工具返回值做 JSON 往返校验（序列化再解析后须与原值严格相等）。
// undefined 键在往返后消失，会被判为 `value is not lossless JSON`，
// 整个工具调用失败。`dsh-zhongzhong` 的 zhongzhong_prescribe 就栽在这上面，
// 本仓库随之加同一套出口防护。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../lib/index.js'
import { jsonSafe } from '../lib/engine/json-safe.js'
import { normalizeCase } from '../lib/engine/case.js'

/** 宿主校验口径：JSON 往返后必须严格相等。 */
function assertLossless(value) {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(value)), value)
}

function makeHost(script = []) {
  const registered = new Map()
  let index = 0
  const ctx = {
    systemPrompt: { section: () => () => {} },
    effect: (run) => run() ?? (() => {}),
    tools: {
      register(definition) {
        registered.set(definition.name, definition)
        return () => {}
      }
    },
    userQuestions: {
      async ask(request) {
        const answer = script[index++]
        if (answer === undefined) throw Object.assign(new Error('cancelled'), { code: 'ASK_CANCELLED' })
        return { answers: answer }
      }
    },
    get(service) {
      return this[service]
    }
  }
  apply(ctx, {})
  return { ctx, registered }
}

async function run(host, toolName, args) {
  const definition = host.registered.get(toolName)
  assert.ok(definition !== undefined, `工具未注册：${toolName}`)
  const exec = { callId: 'c1', signal: new AbortController().signal, arguments: args }
  return definition.execute(args, exec)
}

/** 桂枝汤证。 */
const guizhiCase = normalizeCase({
  patient: { name: '张三', age: 35, sex: '男' },
  chief: '感冒后头痛发热',
  symptoms: ['aversion_wind', 'fever', 'spontaneous_sweat', 'headache', 'nasal'],
  tongue: ['tongue_pink', 'coat_thin_white'],
  pulse: ['pulse_float', 'pulse_weak'],
  vitals: { tempC: 37.8, pulse: 82 }
})

test('jsonSafe：丢掉 undefined 键、数组补 null、非有限数转 null', () => {
  const cleaned = jsonSafe({
    a: 1,
    b: undefined,
    c: NaN,
    d: Infinity,
    e: { f: undefined, g: 'x' },
    h: [1, undefined, NaN],
    i: null,
    j: new Date('2026-11-27T00:00:00.000Z')
  })
  assert.deepStrictEqual(cleaned, {
    a: 1,
    c: null,
    d: null,
    e: { g: 'x' },
    h: [1, null, null],
    i: null,
    j: '2026-11-27T00:00:00.000Z'
  })
  assertLossless(cleaned)
})

test('jsonSafe：循环引用不炸', () => {
  const node = { name: 'x' }
  node.self = node
  assert.deepStrictEqual(jsonSafe(node), { name: 'x', self: '[Circular]' })
})

test('开方成功分支：处方笺完整且返回值无损', async () => {
  const host = makeHost([[{ id: 'confirm_prescribe', selected: ['确认开方'] }]])
  const value = await run(host, 'jingfang_prescribe', { case: guizhiCase, formula: '桂枝汤', online: false })

  assert.equal(value.status, 'prescribed')
  assert.equal(value.sheet.formula.name, '桂枝汤')
  assert.ok(value.sheet.composition.length > 0)
  assert.ok(typeof value.sheet.decoction === 'string' && value.sheet.decoction !== '')
  assertLossless(value)
})

test('其余工具主路径：返回值均为无损 JSON', async () => {
  const plan = [
    ['jingfang_formula', { name: '桂枝汤' }],
    ['jingfang_differentiate', { case: guizhiCase }],
    ['jingfang_evidence', { case: guizhiCase, formula: '桂枝汤', online: false }],
    ['jingfang_prescribe', { case: guizhiCase, formula: '十枣汤', online: false }],
    ['jingfang_discuss', { case: guizhiCase, formula: '桂枝汤', objection: '我觉得不对，应该是麻黄汤证', online: false }]
  ]
  for (const [toolName, args] of plan) {
    const value = await run(makeHost([]), toolName, args)
    assertLossless(value)
  }
})
