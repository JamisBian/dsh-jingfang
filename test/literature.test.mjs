// 中文文献桥接：未安装时降级、题录归一化、超时、缓存、与核查结论的拼接。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  chineseEvidence,
  chineseQuery,
  findTcmLitTool,
  TCM_LIT_TOOL
} from '../lib/engine/literature.js'
import { verify, evidenceText } from '../lib/engine/evidence.js'
import { normalizeCase } from '../lib/engine/case.js'
import { resolveFormula } from '../lib/data/index.js'

/** 假 ctx：只提供 tools 服务，tools.get 只认 tcm_lit_search。 */
function hostWith(tool) {
  return {
    get(service) {
      if (service !== 'tools') return undefined
      return {
        get(name) {
          return name === TCM_LIT_TOOL ? tool : undefined
        }
      }
    }
  }
}

function litTool(handler) {
  return {
    name: TCM_LIT_TOOL,
    async execute(args) {
      return handler(args)
    }
  }
}

const work = (overrides = {}) => ({
  id: 'W123',
  title: '桂枝汤加减治疗慢性荨麻疹临床观察',
  authors: ['张三', '李四'],
  journal: '中国中西医结合皮肤性病学杂志',
  year: 2021,
  doi: '10.1234/j.cnki.2021.01.001',
  cited: 7,
  ...overrides
})

test('未安装 dsh-tcm-lit：中文文献层明确降级，不伪造', async () => {
  const formula = resolveFormula('桂枝汤')
  assert.equal(findTcmLitTool({}), undefined)
  assert.equal(findTcmLitTool(undefined), undefined)

  const result = await chineseEvidence(formula, {})
  assert.equal(result.status, 'unavailable')
  assert.equal(result.hits.length, 0)
  assert.match(result.note, /未安装 dsh-tcm-lit/)
  assert.equal(result.query, '桂枝汤')
})

test('检索词只留方名，去掉括注', () => {
  assert.equal(chineseQuery({ name: '桂枝汤（阳旦汤）' }), '桂枝汤')
  assert.equal(chineseQuery({ name: '甘草泻心汤(别名)' }), '甘草泻心汤')
  assert.equal(chineseQuery({ name: '' }), '')
})

test('命中题录：归一化字段并带上数据源', async () => {
  const calls = []
  const formula = resolveFormula('麻黄汤')
  const tool = litTool((args) => {
    calls.push(args)
    return { status: 'ok', source: 'openalex', total: 12, results: [work({ title: '麻黄汤治疗咳嗽' })], message: '' }
  })

  const result = await chineseEvidence(formula, { ctx: hostWith(tool) })
  assert.equal(result.status, 'ok')
  assert.equal(result.source, 'dsh-tcm-lit')
  assert.equal(result.upstream, 'openalex')
  assert.equal(result.total, 12)
  assert.equal(result.hits.length, 1)
  assert.equal(result.hits[0].title, '麻黄汤治疗咳嗽')
  assert.deepEqual(result.hits[0].authors, ['张三', '李四'])
  assert.equal(result.hits[0].year, '2021')
  assert.equal(result.hits[0].url, 'https://doi.org/10.1234/j.cnki.2021.01.001')
  // 传参：中文检索式 + 限条数 + 只查中文
  assert.equal(calls[0].query, '麻黄汤')
  assert.equal(calls[0].limit, 5)
  assert.equal(calls[0].chinese_only, true)
})

test('未检索到：status empty，说明可换检索词', async () => {
  const tool = litTool(() => ({ status: 'empty', source: 'crossref', total: 0, results: [], message: '' }))
  const result = await chineseEvidence(resolveFormula('小柴胡汤'), { ctx: hostWith(tool) })
  assert.equal(result.status, 'empty')
  assert.equal(result.hits.length, 0)
  assert.match(result.note, /未检索到/)
})

test('检索抛错：如实标 offline，不吞成"没有研究"', async () => {
  const tool = litTool(() => {
    throw new Error('接口限流（HTTP 429）')
  })
  const result = await chineseEvidence(resolveFormula('白虎汤'), { ctx: hostWith(tool) })
  assert.equal(result.status, 'offline')
  assert.equal(result.hits.length, 0)
  assert.match(result.note, /接口限流/)
})

test('数据源返回 error：同样标 offline', async () => {
  const tool = litTool(() => ({ status: 'error', results: [], total: 0, message: 'OpenAlex 失败：连接超时' }))
  const result = await chineseEvidence(resolveFormula('大承气汤'), { ctx: hostWith(tool) })
  assert.equal(result.status, 'offline')
  assert.match(result.note, /连接超时/)
})

test('超时：按 offline 降级，不拖住接诊', async () => {
  const tool = litTool(() => new Promise(() => {}))
  const started = Date.now()
  const result = await chineseEvidence(resolveFormula('葛根汤'), { ctx: hostWith(tool), timeoutMs: 30 })
  assert.equal(result.status, 'offline')
  assert.match(result.note, /超时/)
  assert.ok(Date.now() - started < 2000, '超时后应立即返回')
})

test('同一方名 6 小时内只查一次', async () => {
  let count = 0
  const tool = litTool(() => {
    count += 1
    return { status: 'ok', source: 'openalex', total: 1, results: [work()], message: '' }
  })
  const formula = resolveFormula('桂枝汤')
  const host = hostWith(tool)
  const first = await chineseEvidence(formula, { ctx: host })
  const second = await chineseEvidence(formula, { ctx: host })
  assert.equal(first.status, 'ok')
  assert.deepEqual(second, first)
  assert.equal(count, 1)
})

test('中文题录不能把无条文支撑的方抬成 supported', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    assert.match(String(url), /eutils\.ncbi\.nlm\.nih\.gov/)
    return {
      ok: true,
      async json() {
        return { esearchresult: { idlist: [], count: '0' } }
      }
    }
  }
  try {
    const formula = resolveFormula('四逆汤')
    const tool = litTool(() => ({
      status: 'ok',
      source: 'openalex',
      total: 3,
      results: [work({ title: '四逆汤临床应用概况', doi: '' })],
      message: ''
    }))
    const c = normalizeCase({
      patient: { name: '某', age: 30, sex: '女' },
      chief: '咽痛',
      symptoms: ['sore_throat'],
      tongue: ['舌红'],
      pulse: ['数']
    })

    const report = await verify(c, formula, { ctx: hostWith(tool) })
    assert.equal(report.chinese.status, 'ok')
    assert.equal(report.chinese.hits.length, 1)
    assert.equal(report.verdict, 'modern-only', report.reason)
    assert.match(report.reason, /中文期刊/)

    const text = evidenceText(report)
    assert.match(text, /中文期刊（dsh-tcm-lit）/)
    assert.match(text, /四逆汤临床应用概况/)
    assert.match(text, /现代文献/)

    // 关掉联网：中文层同步跳过，结论回到只用经典条文
    const offline = await verify(c, formula, { online: false })
    assert.equal(offline.chinese.status, 'skipped')
    assert.notEqual(offline.verdict, 'modern-only')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('检索式带一个主症；查不到时自动放宽为方名', async () => {
  const { normalizeCase } = await import('../lib/engine/case.js')
  const { clearChineseEvidenceCache } = await import('../lib/engine/literature.js')
  clearChineseEvidenceCache()
  const calls = []
  const formula = resolveFormula('桂枝汤')
  const tool = litTool((args) => {
    calls.push(args.query)
    if (args.query.includes(' ')) return { status: 'empty', total: 0, results: [], message: '' }
    return { status: 'ok', source: 'openalex', total: 1, results: [work()], message: '' }
  })
  const caseData = normalizeCase({
    symptoms: ['aversion_wind', 'fever', 'spontaneous_sweat', 'headache'],
    pulse: ['pulse_float']
  })
  assert.equal(chineseQuery(formula, caseData), '桂枝汤 恶风')
  const result = await chineseEvidence(formula, { ctx: hostWith(tool), caseData })
  assert.equal(result.status, 'ok')
  assert.equal(result.query, '桂枝汤')
  assert.deepEqual(calls, ['桂枝汤 恶风', '桂枝汤'])
})
