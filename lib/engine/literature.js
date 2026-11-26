// 中文中医文献检索桥接
//
// 中文期刊题录一律走 dsh-tcm-lit 注册的 `tcm_lit_search` 工具，本插件不再
// 自己直连 OpenAlex / Crossref：
//   · 中文检索式、限流退避、字段归一化在 dsh-tcm-lit 里已经做稳；
//   · 两处各写一套，「检索口径」和「引用格式」迟早走样；
//   · 未安装时能明确降级，而不是悄悄少查一层。
//
// 边界（与 dsh-tcm-lit 的分工）：
//   · 古籍原文（《伤寒论》《金匮要略》）与英文 PubMed 仍由 evidence.js 负责；
//   · 这里只拿中文期刊题录，不生成摘要、不补作者刊名年份；
//   · 工具缺失/超时/限流都如实记进 status + note，绝不伪造。

export const TCM_LIT_TOOL = 'tcm_lit_search'

/** 同一首方的检索结果缓存 6 小时，避免一次接诊里反复打接口。 */
const CACHE = new Map()
const CACHE_TTL_MS = 6 * 3600 * 1000

/** dsh-tcm-lit 自带 25s 超时；接诊工具等不了那么久。 */
const DEFAULT_TIMEOUT_MS = 12_000
const DEFAULT_LIMIT = 5

/**
 * 检索词：只留方名，去掉「（别名）」这类括注。
 * 方名本身已经足够具体；再拼病名容易把本来能命中的题录筛没。
 * @param {object} formula
 */
export function chineseQuery(formula) {
  return String(formula?.name ?? '')
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .trim()
}

/** 拿 tools 服务；插件没挂这个服务时返回 undefined。 */
function toolsService(ctx) {
  if (ctx === undefined || ctx === null) return undefined
  try {
    return (typeof ctx.get === 'function' ? ctx.get('tools') : ctx.tools) ?? undefined
  } catch {
    return undefined
  }
}

/**
 * 找 dsh-tcm-lit 注册的检索工具。
 * 没装 dsh-tcm-lit（或本会话拿不到该工具）就是 undefined —— 这是正常降级路径。
 * @param {object} [ctx]
 * @param {object} [agent] 工具可见性按 agent 作用域解析
 */
export function findTcmLitTool(ctx, agent) {
  const tools = toolsService(ctx)
  if (tools === undefined || typeof tools.get !== 'function') return undefined
  let definition
  try {
    definition = tools.get(TCM_LIT_TOOL, agent)
  } catch {
    // 作用域解析失败（会话还没绑定 agent 等）按「没装」处理，不阻断接诊
    definition = undefined
  }
  return definition !== undefined && definition !== null && typeof definition.execute === 'function'
    ? definition
    : undefined
}

/** 检索结果 → 本插件的题录结构。 */
function toHit(work) {
  const title = text(work?.title)
  const doi = text(work?.doi)
  const openalexId = text(work?.id)
  return {
    title,
    authors: Array.isArray(work?.authors) ? work.authors.map(text).filter((name) => name !== '').slice(0, 3) : [],
    journal: text(work?.journal),
    year: Number.isFinite(work?.year) ? String(work.year) : text(work?.year),
    doi,
    cited: Number.isFinite(work?.cited) ? work.cited : 0,
    url: doi !== '' ? `https://doi.org/${doi}` : openalexId !== '' ? `https://openalex.org/${openalexId}` : ''
  }
}

function text(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function describeError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message === '' ? '未知错误' : message
}

/** 等一个 promise，但最多等 timeoutMs；顺带响应调用方的取消信号。 */
function withDeadline(promise, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal !== undefined && signal !== null && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort)
      }
      fn()
    }
    const onAbort = () => finish(() => reject(new Error('检索已取消')))
    const timer = setTimeout(() => finish(() => reject(new Error(`检索超时（>${Math.round(timeoutMs / 1000)}s）`))), timeoutMs)
    if (signal !== undefined && signal !== null) {
      if (signal.aborted === true) {
        onAbort()
        return
      }
      if (typeof signal.addEventListener === 'function') signal.addEventListener('abort', onAbort, { once: true })
    }
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

/**
 * 调 dsh-tcm-lit 检索中文期刊题录。
 *
 * @param {object} formula 方剂
 * @param {object} [options]
 * @param {object} [options.ctx] Cordis 上下文（用来取 tools 服务）
 * @param {object} [options.agent] 调用方 agent（工具可见性作用域）
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.limit]
 * @returns {Promise<{status:'ok'|'empty'|'unavailable'|'offline'|'skipped',source:string,query:string,total:number,hits:object[],note:string}>}
 */
export async function chineseEvidence(formula, options = {}) {
  const query = chineseQuery(formula)
  if (query === '') {
    return { status: 'skipped', source: 'dsh-tcm-lit', query: '', total: 0, hits: [], note: '本方没有可用作中文检索的方名' }
  }

  const tool = findTcmLitTool(options.ctx, options.agent)
  if (tool === undefined) {
    return {
      status: 'unavailable',
      source: 'dsh-tcm-lit',
      query,
      total: 0,
      hits: [],
      note: '未安装 dsh-tcm-lit（tcm_lit_search），本次未检索中文期刊文献；经文与 PubMed 的判定不受影响。'
    }
  }

  const cached = CACHE.get(query)
  if (cached !== undefined && Date.now() - cached.at < CACHE_TTL_MS) return cached.value

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const limit = Number.isFinite(options.limit) ? options.limit : DEFAULT_LIMIT
  const exec = {
    callId: options.callId ?? `jingfang-chinese-${Date.now().toString(36)}`,
    name: TCM_LIT_TOOL,
    ...(options.agent === undefined ? {} : { agent: options.agent }),
    ...(options.signal === undefined ? {} : { signal: options.signal })
  }

  try {
    const result = await withDeadline(
      Promise.resolve(tool.execute({ query, limit, chinese_only: true }, exec)),
      timeoutMs,
      options.signal
    )
    const value = normalizeResult(query, result)
    // 只缓存可用结果；unavailable/offline 下次还要重试
    if (value.status === 'ok' || value.status === 'empty') CACHE.set(query, { at: Date.now(), value })
    return value
  } catch (error) {
    return {
      status: 'offline',
      source: 'dsh-tcm-lit',
      query,
      total: 0,
      hits: [],
      note: `中文期刊检索失败（${describeError(error)}）；本次仅依据经文与 PubMed 判断，可稍后单独调用 tcm_lit_search 重试。`
    }
  }
}

/** @param {string} query @param {any} result */
function normalizeResult(query, result) {
  const raw = Array.isArray(result?.results) ? result.results : []
  const hits = raw.map(toHit).filter((hit) => hit.title !== '')
  const total = Number.isFinite(result?.total) ? result.total : hits.length
  const upstream = text(result?.source)

  if (hits.length === 0) {
    const message = text(result?.message)
    const failed = result?.status === 'error'
    return {
      status: failed ? 'offline' : 'empty',
      source: 'dsh-tcm-lit',
      upstream,
      query,
      total,
      hits: [],
      note: failed
        ? `中文期刊检索失败（${message === '' ? '数据源未返回可用结果' : message}）`
        : message === ''
          ? '中文期刊库未检索到相关题录'
          : `中文期刊库未检索到相关题录（${message}）`
    }
  }

  return {
    status: 'ok',
    source: 'dsh-tcm-lit',
    upstream,
    query,
    total,
    hits,
    note: `中文期刊命中 ${total} 条，列前 ${hits.length} 条（dsh-tcm-lit${upstream === '' ? '' : ` / ${upstream}`}）；只作旁证，不改变经文判定`
  }
}

/** 清空缓存（测试用；生产里靠 6 小时 TTL 自然过期）。 */
export function clearChineseEvidenceCache() {
  CACHE.clear()
}
