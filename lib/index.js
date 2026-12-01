// dsh-jingfang host half
//
// 中医经方问诊插件：把「问诊 → 辨证 → 文献核查 → 开方」做成可执行的状态机。
// 依赖全部内联，不 import @deepseek-ai/* —— 插件装进 profile 后没有那套依赖。

import { registerJingfangTools } from './tools.js'
import { PROMPT, POINTER } from './prompt.js'

/** Cordis 插件名，必须与 cordis.patch.yml 中的行名一致。 */
export const name = 'dsh-jingfang'

/**
 * Cordis 4 的 `inject` 只接受「服务名数组」或「服务名 → 拦截配置」的对象；
 * `{ required, optional }` 是 Koishi 的写法，这里会被当成两个名叫 required /
 * optional 的服务，fiber 永远停在 pending（Plugins 页显示「等待依赖」）。
 *
 * 必需：工具注册表、系统提示词。
 * 可选：userQuestions、skills —— 不进 inject，运行时用 ctx.get() 探测，拿不到就降级。
 */
export const inject = ['tools', 'systemPrompt']

/** 运行时技能名：用户可用 `/jingfang` 直接唤起。 */
export const SKILL_NAME = 'jingfang'

/** 提示词段落名与顺序（100–199 是工具指引区）。 */
export const SECTION = { name: 'jingfang:workflow', order: 120 }

/**
 * 插件配置（写在 profile 的 cordis.patch.yml 里，不随仓库发布）。
 *
 * @property {string} [overridePhrase] 额外医师口令：内置口令随插件发布（任何电脑生效），
 *   这里配的口令同样有效，两者都接受；模型在 jingfang_prescribe 里带上口令才会放行，
 *   并强制加注「医师参考方」警示。口令不写进 README/病案，避免普通患者误用。
 * @property {boolean} [allowCombine] 是否允许合方，默认 true。
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{overridePhrase?: string, allowCombine?: boolean}} [config]
 */
export function apply(ctx, config = {}) {
  // 全局只留一句「什么时候该用」，完整流程放进技能，避免污染普通会话
  ctx.systemPrompt.section({
    name: SECTION.name,
    order: SECTION.order,
    text: POINTER
  })
  registerJingfangTools(ctx, config)

  // 用户可输入 /jingfang 唤起；模型也可在识别到中医诉求时自行加载
  //
  // `source` 不能省：注册时只校验 name/description/invocation，但真正加载技能时
  // `validateDefinition()` 要求 source/provider/content 都是字符串，缺了就会报
  // `loaded skill "jingfang" source must be a string`。
  const skills = typeof ctx.get === 'function' ? ctx.get('skills') : ctx.skills
  if (skills !== undefined && typeof skills.register === 'function') {
    ctx.effect(() =>
      skills.register({
        name: SKILL_NAME,
        description: '中医经方接诊：先问诊（选项列表）→ 方证辨证 → 文献核查（经文 + PubMed + 中文期刊 dsh-tcm-lit）→ 确认后开方；服药后复诊走「效不更方」，加减一两味再谈换方；含守正答辩。用户提到中医、经方、身体不适、想开方时使用。',
        whenToUse: '中医问诊、经方辨证、方剂咨询、症状自查',
        source: 'runtime',
        content: PROMPT,
        invocation: { modelInvocable: true, userInvocable: true }
      })
    )
  }
}

export { registerJingfangTools }
