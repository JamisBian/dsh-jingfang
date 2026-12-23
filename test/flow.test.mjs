// 端到端流程测试：用假 ctx 模拟「提问 → 患者作答」的完整接诊。
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { apply, name, inject } from '../lib/index.js'
import { BUILTIN_OVERRIDE_PHRASE } from '../lib/tools.js'
import { normalizeCase } from '../lib/engine/case.js'
import { rankFormulas } from '../lib/engine/match.js'
import { verify } from '../lib/engine/evidence.js'

/** 造一个假 ctx：工具表 + 记录提问 + 按脚本作答。 */
function makeHost(script) {
  const registered = new Map()
  const asked = []
  const skills = []
  let index = 0
  const ctx = {
    skills: {
      register(definition) {
        skills.push(definition)
        return () => {}
      }
    },
    effect(run) {
      const disposer = run()
      return disposer ?? (() => {})
    },
    tools: {
      register(definition) {
        registered.set(definition.name, definition)
        return () => registered.delete(definition.name)
      }
    },
    systemPrompt: {
      section(section) {
        ctx.sections.push(section)
        return () => {}
      }
    },
    sections: [],
    userQuestions: {
      async ask(request) {
        asked.push(request)
        const answer = script[index++]
        if (answer === undefined) throw Object.assign(new Error('cancelled'), { code: 'ASK_CANCELLED' })
        return { answers: answer }
      }
    },
    get(service) {
      return this[service]
    }
  }
  return { ctx, registered, asked, skills }
}

/** 直接调用工具定义（绕过 registry，只测执行与渲染）。 */
async function run(host, toolName, args, extra = {}) {
  const definition = host.registered.get(toolName)
  assert.ok(definition !== undefined, `工具未注册：${toolName}`)
  const exec = { callId: `call-${Math.random().toString(16).slice(2)}`, signal: new AbortController().signal, arguments: args, ...extra }
  const value = await definition.execute(args, exec)
  const content = definition.output.render(args, value)
  return { value, text: content.map((block) => block.text).join('\n') }
}

const intakeAnswers = [
  [
    { id: 'name', selected: [], custom: '陈小明' },
    { id: 'age', selected: ['31–45岁'] },
    { id: 'sex', selected: ['男'] },
    { id: 'chief', selected: ['感冒发热、咳嗽咽痛'], custom: '两天前淋雨受凉' },
    { id: 'duration', selected: ['2–3天'] }
  ]
]

test('插件导出契约', async () => {
  assert.equal(name, 'dsh-jingfang')
  // Cordis 4 只认「服务名数组」；写成 { required, optional } 会等两个不存在的服务，
  // fiber 永远 pending，Plugins 页显示「等待依赖」。
  assert.ok(Array.isArray(inject), 'inject 必须是服务名数组')
  assert.deepEqual(inject, ['tools', 'systemPrompt'])
  const host = makeHost([])
  apply(host.ctx)
  assert.deepEqual([...host.registered.keys()].sort(), [
    'jingfang_consult',
    'jingfang_differentiate',
    'jingfang_discuss',
    'jingfang_evidence',
    'jingfang_export',
    'jingfang_followup',
    'jingfang_formula',
    'jingfang_prescribe'
  ])
  assert.equal(host.ctx.sections[0].name, 'jingfang:workflow')
  // 全局只留指引，完整流程在技能里
  assert.match(host.ctx.sections[0].text, /jingfang/)
  assert.equal(host.skills.length, 1)
  const skill = host.skills[0]
  assert.equal(skill.name, 'jingfang')
  // 加载技能时 validateDefinition() 要求 source 是字符串，缺了会报 source must be a string
  assert.equal(skill.source, 'runtime')
  assert.equal(skill.invocation.modelInvocable, true)
  assert.equal(skill.invocation.userInvocable, true)
  assert.match(skill.content, /宁可多问一句/)
})

test('完整接诊流程：桂枝汤证', async () => {
  const host = makeHost([
    // intake
    intakeAnswers[0],
    // symptoms（寒热/汗/头身/胸腹/饮食）
    [
      { id: 'sym_cold_heat', selected: ['恶寒怕冷', '发热'] },
      { id: 'sym_sweat', selected: ['自汗（动则汗出）'] },
      { id: 'sym_head_body', selected: ['头痛'] },
      { id: 'sym_chest_abdomen', selected: ['以上都没有'] },
      { id: 'sym_digestion', selected: ['以上都没有'] }
    ],
    // symptoms2（二便/睡眠/咳喘/其他）
    [
      { id: 'sym_stool_urine', selected: ['以上都没有'] },
      { id: 'sym_sleep_mind', selected: ['以上都没有'] },
      { id: 'sym_respiratory', selected: ['鼻塞流涕'] },
      { id: 'sym_other', selected: ['以上都没有'] }
    ],
    // signs
    [
      { id: 'sign_temp', selected: [], custom: '37.8' },
      { id: 'sign_bp', selected: [], custom: '118/76' },
      { id: 'sign_pulse', selected: [], custom: '82' },
      { id: 'tongue', selected: ['舌淡红', '苔薄白'] },
      { id: 'pulse', selected: ['浮', '微/弱'] },
      { id: 'notes', selected: [], custom: '平时易出汗' }
    ],
    // differentiate：强制补问一轮 + 鉴别问题（无新增）+ 候选选择
    [{ id: 'discriminate_1', selected: ['以上都没有'] }],
    [{ id: 'discriminate_2', selected: ['以上都没有'] }],
    [{ id: 'choose_formula', selected: [] }]
  ])
  apply(host.ctx)

  const intake = await run(host, 'jingfang_consult', { stage: 'intake' })
  assert.equal(intake.value.status, 'ok')
  assert.equal(intake.value.case.patient.name, '陈小明')
  assert.match(intake.value.case.chief, /感冒发热/)
  assert.match(intake.text, /```json/)
  const caseJson = JSON.parse(intake.text.split('```json')[1].split('```')[0])
  assert.equal(caseJson.patient.name, '陈小明')

  const s1 = await run(host, 'jingfang_consult', { stage: 'symptoms', case: intake.value.case })
  assert.equal(s1.value.status, 'ok')
  assert.ok(s1.value.case.symptoms.includes('aversion_cold'))

  const s2 = await run(host, 'jingfang_consult', { stage: 'symptoms2', case: s1.value.case })
  assert.equal(s2.value.status, 'ok')
  assert.ok(s2.value.case.symptoms.includes('nasal'))

  const signs = await run(host, 'jingfang_consult', { stage: 'signs', case: s2.value.case })
  assert.equal(signs.value.status, 'ok')
  assert.equal(signs.value.case.vitals.tempC, 37.8)
  assert.equal(signs.value.case.vitals.sbp, 118)
  assert.deepEqual(signs.value.case.pulse, ['pulse_float', 'pulse_weak'])
  assert.equal(signs.value.next_stage, '')

  const diff = await run(host, 'jingfang_differentiate', { case: signs.value.case })
  assert.equal(diff.value.status, 'decided', diff.value.message)
  assert.equal(diff.value.chosen.id, 'guizhi_tang')
  assert.ok(diff.value.ranking.length >= 1)
  assert.ok(host.asked.some((request) => request.questions[0].id === 'choose_formula'))

  const evidence = await run(host, 'jingfang_evidence', { case: diff.value.case, formula: '桂枝汤', online: false })
  assert.equal(evidence.value.verdict, 'supported')
  assert.ok(evidence.value.classic.length >= 1)
  assert.match(evidence.text, /文献依据/)

  const prescribe = await run(host, 'jingfang_prescribe', {
    case: diff.value.case,
    formula: '桂枝汤',
    modifications: ['咳嗽加杏仁 9g'],
    notes: '三剂后复诊',
    online: false
  })
  assert.equal(prescribe.value.status, 'prescribed', prescribe.value.message)
  assert.equal(prescribe.value.basis, 'evidence')
  assert.ok(!prescribe.text.includes('无文献支撑'), '有文献支撑的方不应被标成无文献')
  assert.match(prescribe.text, /处方笺/)
  assert.match(prescribe.text, /1 两 = 3 克/)
  assert.match(prescribe.text, /免责声明|不能替代面诊/)
})

test('信息不足时拒绝给方', async () => {
  const host = makeHost([
    // 鉴别问题一律「以上都没有」
    [{ id: 'discriminate_1', selected: ['以上都没有'] }],
    [{ id: 'discriminate_2', selected: ['以上都没有'] }],
    [{ id: 'discriminate_3', selected: ['以上都没有'] }]
  ])
  apply(host.ctx)
  const tiny = {
    patient: { name: '某', age: 30, sex: '女' },
    chief: '有点累',
    symptoms: ['fatigue'],
    tongue: ['舌淡红'],
    pulse: ['细']
  }
  const diff = await run(host, 'jingfang_differentiate', { case: tiny })
  assert.notEqual(diff.value.status, 'decided')
  assert.ok(['need_more', 'insufficient'].includes(diff.value.status), diff.value.status)
  assert.match(diff.text, /不能定方|没有任何方证|需要继续提问/)
})

test('文献不足时开方被拦截', async () => {
  const host = makeHost([[{ id: 'confirm_prescribe', selected: [] }]])
  apply(host.ctx)
  const caseData = {
    patient: { name: '某', age: 30, sex: '女' },
    chief: '咽痛',
    symptoms: ['sore_throat'],
    tongue: ['舌红'],
    pulse: ['数']
  }
  const result = await run(host, 'jingfang_prescribe', { case: caseData, formula: '四逆汤', online: false })
  assert.equal(result.value.status, 'blocked')
  assert.ok(result.value.alternatives.length > 0)
  assert.match(result.text, /不能开方/)
  assert.match(result.value.message, /未达到免文献开方门槛|不是当前最高匹配方/)
})

test('危险信号直接建议就医', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const result = await run(host, 'jingfang_prescribe', {
    case: {
      patient: { age: 68, sex: '男' },
      symptoms: ['chest_pain', 'profuse_sweat'],
      vitals: { tempC: 38.2, sbp: 190, dbp: 110, pulse: 132 }
    },
    formula: '桂枝汤',
    online: false
  })
  assert.equal(result.value.status, 'emergency')
  assert.match(result.text, /立即就医/)
  assert.equal(host.asked.length, 0)
})

test('没有提问界面时退化为 manual', async () => {
  const host = makeHost([])
  delete host.ctx.userQuestions
  apply(host.ctx)
  const result = await run(host, 'jingfang_consult', { stage: 'intake' })
  assert.equal(result.value.status, 'manual')
  assert.ok(result.value.questions.length >= 3)
  assert.match(result.text, /称呼/)
})

test('方剂详情与剂量折算', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const result = await run(host, 'jingfang_formula', { name: '小柴胡汤' })
  assert.equal(result.value.status, 'ok')
  assert.match(result.text, /柴胡/)
  assert.match(result.text, /24g/)
  const missing = await run(host, 'jingfang_formula', { name: '不存在的方' })
  assert.equal(missing.value.status, 'not_found')
})

const guizhiCase = {
  patient: { name: '张三', age: 35, sex: '男' },
  chief: '感冒后头痛发热',
  symptoms: ['aversion_wind', 'fever', 'spontaneous_sweat', 'headache', 'nasal'],
  tongue: ['tongue_pink', 'coat_thin_white'],
  pulse: ['pulse_float', 'pulse_weak'],
  vitals: { tempC: 37.8, pulse: 82 }
}

test('质疑：依据不足时维持原判并追问依据', async () => {
  const host = makeHost([
    [{ id: 'objection_source', selected: ['网上/短视频看到的说法'] }],
    [{ id: 'objection_concern', selected: ['药性太猛/有毒副作用'] }]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_discuss', {
    case: guizhiCase,
    formula: '桂枝汤',
    objection: '我在网上看到说这个方太热了，应该清热，不该用桂枝。',
    online: false
  })
  assert.equal(result.value.status, 'maintain', result.value.message)
  assert.match(result.value.markdown, /我的判断不变/)
  assert.match(result.value.markdown, /原文依据/)
  assert.match(result.value.markdown, /什么情况下我会改方/)
  // 追问了两个依据类问题
  assert.equal(host.asked.length, 1)
  assert.equal(host.asked[0].questions.length, 2)
  assert.equal(host.asked[0].questions[0].id, 'objection_source')
  assert.ok(host.asked[0].questions[1].options.length >= 3)
})

test('质疑：提到妊娠禁忌时立即修正并认错', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const result = await run(host, 'jingfang_discuss', {
    case: { ...guizhiCase, patient: { name: '李四', age: 31, sex: '女' } },
    formula: '桃核承气汤',
    objection: '我怀孕两个月了，这个方还能吃吗？',
    online: false
  })
  assert.equal(result.value.status, 'revise')
  assert.match(result.value.markdown, /我承认/)
  assert.match(result.value.markdown, /妊娠/)
  assert.ok(result.value.conflicts.length >= 1)
  assert.ok(result.value.conflicts[0].herbs.length >= 1)
})

test('质疑：话里带新症状时重新辨证并改方', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const result = await run(host, 'jingfang_discuss', {
    case: guizhiCase,
    formula: '桂枝汤',
    objection: '其实我还一直口苦、胁肋胀满、忽冷忽热、恶心想吐，是不是搞错了？',
    online: false
  })
  assert.equal(result.value.status, 'revise', result.value.message)
  assert.ok(result.value.new_findings.length >= 2)
  assert.match(result.value.markdown, /我承认/)
  assert.match(result.value.markdown, /修正后的判断/)
})

test('质疑：没有提问界面时退化为 manual', async () => {
  const host = makeHost([])
  delete host.ctx.userQuestions
  apply(host.ctx)
  const result = await run(host, 'jingfang_discuss', {
    case: guizhiCase,
    formula: '桂枝汤',
    objection: '我觉得不对',
    online: false
  })
  assert.equal(result.value.status, 'manual')
  assert.equal(result.value.questions.length, 2)
})

test('辨证卡显示方证详解（patternDetail）', async () => {
  const host = makeHost([
    [{ id: 'discriminate_1', selected: ['以上都没有'] }],
    [{ id: 'choose_formula', selected: ['小柴胡汤（推荐）——68%'] }]
  ])
  apply(host.ctx)
  const caseData = {
    patient: { name: '李四', age: 42, sex: '女' },
    chief: '忽冷忽热、口苦',
    symptoms: ['alternating', 'bitter_mouth', 'hypochondriac', 'poor_appetite', 'nausea'],
    tongue: ['coat_thin_white'],
    pulse: ['pulse_wiry']
  }
  const diff = await run(host, 'jingfang_differentiate', { case: caseData })
  assert.equal(diff.value.status, 'decided', diff.value.message)
  assert.match(diff.text, /### 方证详解/)
  assert.match(diff.text, /一句话方证/)
  assert.match(diff.text, /功用/)
  assert.match(diff.text, /往来寒热/)

  const detail = await run(host, 'jingfang_formula', { name: '小柴胡汤' })
  assert.match(detail.text, /方证详解/)
  assert.match(detail.text, /清胆热/)
})

test('后世方：依据标注为手册方证，处方笺带提示', async () => {
  const host = makeHost([[{ id: 'confirm_prescribe', selected: ['确认开方'] }]])
  apply(host.ctx)
  const caseData = {
    patient: { name: '某', age: 45, sex: '女' },
    chief: '失眠多梦、易惊',
    symptoms: ['insomnia', 'dreamy_sleep', 'nausea', 'palpitation', 'anxiety', 'dizziness'],
    tongue: ['coat_yellow_greasy'],
    pulse: ['pulse_slippery']
  }
  const detail = await run(host, 'jingfang_formula', { name: '温胆汤' })
  assert.equal(detail.value.status, 'ok')
  assert.match(detail.text, /后世方|手册/)

  const evidence = await run(host, 'jingfang_evidence', { case: caseData, formula: '温胆汤', online: false })
  assert.equal(evidence.value.verdict, 'supported', evidence.value.message)
  assert.match(evidence.text, /依据类型：手册方证/)

  const prescribed = await run(host, 'jingfang_prescribe', { case: caseData, formula: '温胆汤', online: false })
  assert.equal(prescribed.value.status, 'prescribed', prescribed.value.message)
  assert.match(prescribed.text, /后世方\/经验方/)
})

test('每道问诊题都必须有选项（否则空提交会被界面拦住）', async () => {
  const { questionsFor, STAGES } = await import('../lib/questions.js')
  for (const stage of STAGES) {
    for (const question of questionsFor(stage)) {
      assert.ok(
        Array.isArray(question.options) && question.options.length > 0,
        `阶段 ${stage} 的「${question.header ?? question.id}」没有选项，用户无法提交`
      )
    }
  }
})

test('补充题可选「没有补充」，过敏史进入病历与处方警示', async () => {
  const { questionsFor, applyAnswers } = await import('../lib/questions.js')
  const { emptyCase } = await import('../lib/engine/case.js')
  const notes = questionsFor('signs').find((q) => q.id === 'notes')
  assert.ok(notes.options.some((o) => o.label === '没有补充'))

  // 只选「没有补充」：可以提交，且不产生任何补充信息
  const plain = applyAnswers(emptyCase(), [{ id: 'notes', selected: ['没有补充'], custom: '' }])
  assert.equal(plain.notes, '')
  assert.equal(plain.allergy, '')

  // 选过敏史 + 自定义：过敏史单独成字段
  const allergic = applyAnswers(emptyCase(), [
    { id: 'notes', selected: ['有药物过敏史', '正在服用西药或中成药'], custom: '磺胺类' }
  ])
  assert.equal(allergic.allergy, '磺胺类')
  assert.match(allergic.notes, /正在服用西药/)

  const host = makeHost([])
  apply(host.ctx)
  const sheet = await run(host, 'jingfang_formula', { name: '桂枝汤' })
  assert.equal(sheet.value.status, 'ok')
})

test('方族鉴别：四逆汤家族四个分支各归其方', async () => {
  const branches = [
    ['脸色发白、没血色', '四逆汤'],
    ['脸发红（两颧像抹了胭脂），但身上并不怕冷', '通脉四逆汤'],
    ['脸发红，人没精神、总想睡，还拉肚子', '白通汤'],
    ['脸发红，心里烦、干呕，脉搏几乎摸不到', '白通加猪胆汁汤']
  ]
  for (const [label, expected] of branches) {
    const host = makeHost([
      [{ id: 'family_sini_daiyang', selected: [label] }],
      [{ id: 'choose_formula', selected: [] }]
    ])
    apply(host.ctx)
    const result = await run(host, 'jingfang_differentiate', {
      case: {
        patient: { name: '某', age: 60, sex: '男' },
        chief: '腹泻、手足厥冷',
        symptoms: ['腹泻', '手足厥冷', '脉微欲绝', '畏寒肢冷'],
        tongue: ['舌淡白'],
        pulse: ['微/弱']
      }
    })
    assert.equal(result.value.status, 'decided', `${label}: ${result.value.message}`)
    assert.equal(result.value.chosen.name, expected, `${label} 判成了 ${result.value.chosen.name}`)
    // 第一次问的一定是家族鉴别题
    assert.equal(host.asked[0].questions[0].id, 'family_sini_daiyang')
  }
})

test('方族鉴别：承气汤家族也会触发', async () => {
  const host = makeHost([
    [{ id: 'family_chengqi', selected: ['肚子硬邦邦的，一按就疼，还不让按'] }],
    [{ id: 'choose_formula', selected: [] }]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_differentiate', {
    case: {
      patient: { name: '某', age: 45, sex: '男' },
      chief: '便秘腹胀',
      symptoms: ['便秘', '腹部胀满', '潮热', '大便干硬'],
      tongue: ['苔黄'],
      pulse: ['滑']
    }
  })
  assert.equal(host.asked[0].questions[0].id, 'family_chengqi')
  assert.equal(result.value.status, 'decided', result.value.message)
  assert.ok(['大承气汤', '小承气汤'].includes(result.value.chosen.name))
})

test('家族鉴别：患者说「说不清」时退出，不硬套', async () => {
  const host = makeHost([
    [{ id: 'family_sini_daiyang', selected: ['以上都没有（说不清 / 都不像）'] }],
    [{ id: 'family_sini_pattern', selected: [] }],
    [{ id: 'discriminate_2', selected: ['以上都没有'] }]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_differentiate', {
    case: {
      patient: { name: '某', age: 60, sex: '男' },
      chief: '腹泻、手足厥冷',
      symptoms: ['腹泻', '手足厥冷', '脉微欲绝', '畏寒肢冷'],
      tongue: ['舌淡白'],
      pulse: ['微/弱']
    }
  })
  // 家族题只问一次，不重复
  const askedFamily = host.asked.filter((request) => request.questions.some((q) => q.id.startsWith('family_sini')))
  assert.equal(askedFamily.length, 1, '「说不清」后仍在重复问家族题')
  // 没有硬套方族：结果不是靠 boost 直接给定的
  assert.ok(['need_more', 'decided'].includes(result.value.status))
  if (result.value.status === 'need_more') {
    assert.match(result.value.message, /说不清|不要再逼|客观症状/)
  }
})

test('家族鉴别：泻心汤类也会触发且能定方', async () => {
  const host = makeHost([
    [{ id: 'family_xiexin', selected: ['打嗝带着食物的馊味，肚子咕咕响、拉肚子'] }],
    [{ id: 'choose_formula', selected: [] }]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_differentiate', {
    case: {
      patient: { name: '某', age: 40, sex: '男' },
      chief: '胃脘痞满、嗳气',
      symptoms: ['心下（胃脘）痞满', '嗳气（打嗝）', '肠鸣漉漉', '腹泻'],
      tongue: ['苔黄腻'],
      pulse: ['弦']
    }
  })
  assert.equal(host.asked[0].questions[0].id, 'family_xiexin')
  assert.equal(result.value.status, 'decided', result.value.message)
  assert.equal(result.value.chosen.name, '生姜泻心汤')
})

test('会话标题：采集到姓名与主诉后改成「姓名·主诉」', async () => {
  const renames = []
  const host = makeHost([
    [
      { id: 'name', selected: ['张三'] },
      { id: 'age', selected: ['35-44 岁'] },
      { id: 'sex', selected: ['女'] },
      { id: 'chief', selected: ['头痛'] },
      { id: 'duration', selected: ['一周内'] },
      { id: 'context', selected: [] }
    ]
  ])
  // 补上 sessionTitle 服务与 agent.session，模拟真实调用环境
  host.ctx.sessionTitle = { rename: (session, title) => renames.push([session, title]) }
  const agent = { session: { id: 's1' } }
  apply(host.ctx)
  const result = await run(host, 'jingfang_consult', { stage: 'intake' }, { agent })
  assert.equal(result.value.status, 'ok')
  assert.deepEqual(renames, [[agent.session, '张三·头痛']])
})

test('会话标题：不留名时用「患者·主诉」', async () => {
  const renames = []
  const host = makeHost([
    [
      { id: 'name', selected: ['不方便留名'] },
      { id: 'age', selected: ['25-34 岁'] },
      { id: 'sex', selected: ['男'] },
      { id: 'chief', selected: ['失眠'] },
      { id: 'duration', selected: ['一周内'] },
      { id: 'context', selected: [] }
    ]
  ])
  host.ctx.sessionTitle = { rename: (session, title) => renames.push(title) }
  apply(host.ctx)
  await run(host, 'jingfang_consult', { stage: 'intake' }, { agent: { session: { id: 's2' } } })
  assert.deepEqual(renames, ['患者·失眠'])
})

test('会话标题：没有 sessionTitle 服务时不崩，也不影响问诊', async () => {
  const host = makeHost([
    [
      { id: 'name', selected: ['李四'] },
      { id: 'age', selected: ['45-54 岁'] },
      { id: 'sex', selected: ['男'] },
      { id: 'chief', selected: ['胃痛'] },
      { id: 'duration', selected: ['一周内'] },
      { id: 'context', selected: [] }
    ]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_consult', { stage: 'intake' }, { agent: { session: { id: 's3' } } })
  assert.equal(result.value.status, 'ok')
  assert.equal(result.value.case.chief, '胃痛')
})

test('病案导出：写入文件、可追加复诊、默认带隐私提示', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')

  const host = makeHost([])
  apply(host.ctx)
  const dir = await mkdtemp(path.join(tmpdir(), 'jingfang-'))
  const record = {
    patient: { name: '张三', age: 38, sex: '男' },
    chief: '头痛',
    symptoms: ['恶寒怕冷', '头痛'],
    tongue: ['舌淡白'],
    pulse: ['浮'],
    allergy: '青霉素'
  }

  const first = await run(host, 'jingfang_export', { case: record, formula: '桂枝汤', pattern: '太阳中风证', advice: '避风，温服取微汗', dir })
  assert.equal(first.value.status, 'ok')
  assert.match(first.value.path, /2026-\d{2}-\d{2}-张三\.md$/)
  assert.equal(first.value.appended, false)

  const text = await readFile(first.value.path, 'utf8')
  assert.match(text, /# 中医经方病案 · 张三/)
  assert.match(text, /病史摘要/)
  assert.match(text, /太阳中风证/)
  assert.match(text, /处方笺/)
  assert.match(text, /青霉素/) // 过敏史必须进病案
  assert.match(text, /个人健康信息/)

  // 复诊：追加到同一文件，形成连续档案
  const second = await run(host, 'jingfang_export', { case: record, formula: '桂枝汤', dir })
  assert.equal(second.value.status, 'ok')
  assert.equal(second.value.appended, true)
  const merged = await readFile(second.value.path, 'utf8')
  assert.equal((merged.match(/## 就诊记录/g) ?? []).length, 1)
  assert.match(second.value.message, /含个人健康信息/)

  await rm(dir, { recursive: true, force: true })
})

test('病案导出：文件名清洗、空病历拒绝、未知方报错', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')

  const host = makeHost([])
  apply(host.ctx)
  const dir = await mkdtemp(path.join(tmpdir(), 'jingfang-'))

  const odd = await run(host, 'jingfang_export', {
    case: { patient: { name: '李四/王五:测试' }, chief: '胃痛', symptoms: ['胃脘疼痛'] },
    dir
  })
  assert.equal(odd.value.status, 'ok')
  assert.ok(!/[\\/:*?"<>|]/.test(path.basename(odd.value.path)), `文件名未清洗：${odd.value.path}`)

  const empty = await run(host, 'jingfang_export', { case: {}, dir })
  assert.equal(empty.value.status, 'error')

  const unknown = await run(host, 'jingfang_export', {
    case: { chief: '头痛', symptoms: ['头痛'] },
    formula: '不存在汤',
    dir
  })
  assert.equal(unknown.value.status, 'error')
  assert.match(unknown.value.message, /找不到方剂/)

  await rm(dir, { recursive: true, force: true })
})

test('会话标题：同名服务缺失/会话缺失时给出可诊断的原因', async () => {
  const { syncSessionTitle, titleSyncLine } = await import('../lib/tools.js')
  const record = { patient: { name: '张三' }, chief: '头痛' }

  const noService = syncSessionTitle({ get: () => undefined }, { agent: { session: { id: 's' } } }, record)
  assert.equal(noService.status, 'no-service')
  assert.match(titleSyncLine(noService), /no-service/)

  const noSession = syncSessionTitle({ get: () => ({ rename: () => {} }) }, {}, record)
  assert.equal(noSession.status, 'no-session')

  const boom = syncSessionTitle({ get: () => ({ rename: () => { throw new Error('session not live') } }) }, { agent: { session: { id: 's' } } }, record)
  assert.equal(boom.status, 'error')
  assert.match(boom.reason, /not live/)

  const ok = syncSessionTitle({ get: () => ({ rename: () => {} }) }, { agent: { session: { id: 's' } } }, record)
  assert.equal(ok.status, 'renamed')
  assert.equal(ok.title, '张三·头痛')
  assert.match(titleSyncLine(ok), /张三·头痛/)

  assert.equal(syncSessionTitle({ get: () => undefined }, {}, { chief: '' }).status, 'skipped')
})

test('会话标题：问诊结果里带上标题同步状态', async () => {
  const host = makeHost([
    [
      { id: 'name', selected: ['王五'] },
      { id: 'age', selected: ['25-34 岁'] },
      { id: 'sex', selected: ['男'] },
      { id: 'chief', selected: ['咳嗽'] },
      { id: 'duration', selected: ['一周内'] },
      { id: 'context', selected: [] }
    ]
  ])
  host.ctx.sessionTitle = { rename: () => {} }
  apply(host.ctx)
  const result = await run(host, 'jingfang_consult', { stage: 'intake' }, { agent: { session: { id: 's9' } } })
  assert.equal(result.value.status, 'ok')
  assert.equal(result.value.title_sync.status, 'renamed')
  assert.match(result.text, /会话标题已设为「王五·咳嗽」/)
})

test('合方：相容的两方可以合成一首，重复度过高的两方被拒', async () => {
  const { combineCheck, buildCombined } = await import('../lib/engine/combine.js')
  const { resolveFormula } = await import('../lib/data/index.js')

  const ok = combineCheck(resolveFormula('桂枝汤'), resolveFormula('小柴胡汤'))
  assert.notEqual(ok.level, 'block', ok.reasons.join('；'))
  const merged = buildCombined(resolveFormula('桂枝汤'), resolveFormula('小柴胡汤'))
  assert.equal(merged.name, '桂枝汤合小柴胡汤')
  assert.equal(merged.combined, true)
  assert.equal(merged.composition.length, 9) // 5 + 7 - 3 味共有
  assert.ok(merged.indicators.length >= 15)

  const dup = combineCheck(resolveFormula('桂枝汤'), resolveFormula('桂枝加葛根汤'))
  assert.equal(dup.level, 'block')
  assert.match(dup.reasons.join('；'), /药味重复/)

  const self = combineCheck(resolveFormula('桂枝汤'), resolveFormula('桂枝汤'))
  assert.equal(self.level, 'block')
})

test('合方：十八反与毒性叠加分别拦住 / 提示', async () => {
  const { combineCheck } = await import('../lib/engine/combine.js')
  const fake = (name, herbs) => ({ id: name, name, composition: herbs.map((h) => ({ herb: h, text: '9g' })) })

  const reverse = combineCheck(fake('甲', ['甘草', '桂枝']), fake('乙', ['甘遂', '大枣']))
  assert.equal(reverse.level, 'block')
  assert.match(reverse.reasons.join('；'), /十八反/)

  const toxic = combineCheck(fake('丙', ['附子', '干姜']), fake('丁', ['附子', '甘草']))
  assert.equal(toxic.level, 'caution')
  assert.match(toxic.reasons.join('；'), /毒性叠加/)
})

test('分差很小时给出合方 / 取最优的选项', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const { describeCloseCall } = await import('../lib/tools.js')
  const ranking = [
    { formula: { id: 'a', name: '桂枝汤', composition: [{ herb: '桂枝' }, { herb: '芍药' }] }, score: 0.7 },
    { formula: { id: 'b', name: '小柴胡汤', composition: [{ herb: '柴胡' }, { herb: '黄芩' }] }, score: 0.68 },
    { formula: { id: 'c', name: '麻黄汤', composition: [{ herb: '麻黄' }] }, score: 0.4 }
  ]
  const close = describeCloseCall(ranking)
  assert.ok(close !== undefined)
  assert.equal(close.gap, 2)
  assert.ok(close.options.includes('combine'))
  assert.ok(close.options.includes('pick_best'))

  // 分差够大时不提示
  assert.equal(describeCloseCall([{ ...ranking[0], score: 0.9 }, { ...ranking[1], score: 0.5 }]), undefined)
})

test('医师强制开方口令：内置口令任何机器都生效，错误口令仍被拦住', async () => {
  const phrase = BUILTIN_OVERRIDE_PHRASE
  const setup = (config) => {
    const host = makeHost([
      [{ id: 'confirm_prescribe', selected: ['确认开方'] }],
      [{ id: 'confirm_prescribe', selected: ['确认开方'] }]
    ])
    apply(host.ctx, config)
    return host
  }
  const record = {
    patient: { name: '某', age: 40, sex: '男' },
    chief: '头痛',
    symptoms: ['头痛', '恶寒怕冷'],
    tongue: ['舌淡白'],
    pulse: ['浮']
  }

  // 不配置：内置口令也生效（多台电脑一致）
  const off = setup({})
  const forced = await run(off, 'jingfang_prescribe', { case: record, formula: '天雄散', clinician_override: phrase, online: false })

  // 部署方另配口令：同样有效
  const on = setup({ overridePhrase: '本机专用口令-测试' })
  const customForced = await run(on, 'jingfang_prescribe', { case: record, formula: '天雄散', clinician_override: '本机专用口令-测试', online: false })
  assert.equal(forced.value.status, 'prescribed', forced.value.message)
  assert.match(forced.value.markdown, /医师强制开方/)
  assert.match(forced.value.markdown, /天雄散/)
  assert.equal(customForced.value.status, 'prescribed', customForced.value.message)

  // 口令错误：仍被拦住
  const wrong = setup({})
  const stillBlocked = await run(wrong, 'jingfang_prescribe', { case: record, formula: '天雄散', clinician_override: '瞎猜的', online: false })
  assert.equal(stillBlocked.value.status, 'blocked')
})

test('免文献开方：最高匹配 >70% 时文献不支持也可开，且处方笺强制标注', async () => {
  const host = makeHost([[{ id: 'confirm_prescribe', selected: ['确认开方（无文献支撑）'] }]])
  apply(host.ctx)
  const record = {
    patient: { name: '某', age: 35, sex: '男' },
    chief: '高热大汗口渴',
    symptoms: ['fever', 'profuse_sweat', 'thirst_cold', 'restlessness', 'dry_mouth', 'hard_stool'],
    pulse: ['pulse_surging']
  }
  const c = normalizeCase(record)
  const top = rankFormulas(c)[0]
  assert.equal(top.formula.name, '白虎汤')
  assert.ok(top.score > 0.7, `匹配度应 >70%：${top.score}`)
  const report = await verify(c, top.formula, { online: false })
  assert.notEqual(report.verdict, 'supported', '白虎汤本例不应有经典条文支撑')

  const result = await run(host, 'jingfang_prescribe', { case: record, formula: '白虎汤', online: false })
  assert.equal(result.value.status, 'prescribed', result.value.message)
  assert.equal(result.value.basis, 'match-only')
  assert.equal(result.value.match.coverage, '100%')
  assert.match(result.text, /无文献支撑/)
  assert.match(result.text, /处方笺/)
  assert.match(host.asked[0].questions[0].question, /无文献支撑/)
  assert.match(host.asked[0].questions[0].options.map((o) => o.label).join('|'), /确认开方（无文献支撑）/)
})

test('双候选：两方分差 <4% 时分别开方，由患者自己选', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const record = {
    patient: { name: '某', age: 42, sex: '女' },
    chief: '失眠心悸',
    symptoms: ['insomnia', 'restlessness', 'palpitation', 'night_sweat', 'dizziness', 'fatigue'],
    pulse: ['pulse_thin']
  }
  const [a, b] = rankFormulas(normalizeCase(record))
  assert.equal(a.formula.name, '酸枣仁汤')
  assert.equal(b.formula.name, '栀子甘草豉汤')
  assert.ok(a.score - b.score < 0.04)
  assert.ok(a.score > 0.7 && b.score > 0.7)

  const result = await run(host, 'jingfang_prescribe', { case: record, formula: '酸枣仁汤', online: false })
  assert.equal(result.value.status, 'choose', result.value.message)
  assert.equal(result.value.gap, 1.4)
  assert.equal(result.value.sheets.length, 2)
  assert.equal(result.value.verdicts.a, 'supported')
  assert.equal(result.value.verdicts.b, 'supported')
  assert.match(result.text, /双候选处方/)
  assert.match(result.text, /酸枣仁汤 处方笺/)
  assert.match(result.text, /栀子甘草豉汤 处方笺/)
  assert.match(result.text, /不得同时服用/)
  assert.match(result.value.questions[0].question, /分差仅 1\.4%/)
})

test('双候选：无文献支撑的那首单独标注，不拖累另一首', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const record = {
    patient: { name: '某', age: 50, sex: '男' },
    chief: '高热口渴乏力',
    symptoms: ['thirst_cold', 'profuse_sweat', 'fever', 'fatigue', 'dry_mouth', 'weight_loss'],
    pulse: ['pulse_surging']
  }
  const c = normalizeCase(record)
  const [a, b] = rankFormulas(c)
  assert.equal(a.formula.name, '白虎加人参汤')
  assert.equal(b.formula.name, '白虎汤')
  assert.equal((await verify(c, a.formula, { online: false })).verdict, 'supported')
  assert.equal((await verify(c, b.formula, { online: false })).verdict, 'unsupported')

  const result = await run(host, 'jingfang_prescribe', { case: record, formula: '白虎加人参汤', online: false })
  assert.equal(result.value.status, 'choose', result.value.message)
  assert.deepEqual(result.value.verdicts, { a: 'supported', b: 'unsupported' })
  assert.ok(!result.value.sheets[0].markdown.includes('候选处方（无文献支撑）'))
  assert.ok(result.value.sheets[1].markdown.includes('候选处方（无文献支撑）'))
})

test('辨证：分差 <4% 时直接给双候选，不再弹选方问题', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const result = await run(host, 'jingfang_differentiate', {
    case: {
      patient: { name: '某', age: 42, sex: '女' },
      chief: '失眠心悸',
      symptoms: ['insomnia', 'restlessness', 'palpitation', 'night_sweat', 'dizziness', 'fatigue'],
      pulse: ['pulse_thin']
    }
  })
  assert.equal(result.value.status, 'decided', result.value.message)
  assert.ok(result.value.tie !== undefined, '应带双候选信息')
  assert.equal(result.value.tie.a.name, '酸枣仁汤')
  assert.equal(result.value.tie.b.name, '栀子甘草豉汤')
  assert.match(result.value.message, /两首处方笺/)
  assert.equal(host.asked.length, 0)
})

test('每道问诊题都带兜底选项（以上都没有 / 没有测量 / 不清楚 等）', async () => {
  const { questionsFor, STAGES } = await import('../lib/questions.js')
  const FALLBACKS = [
    '以上都没有',
    '以上都不是',
    '没有测量',
    '不清楚，请医生判断',
    '没有补充',
    '不方便留名',
    '不方便说',
    '不便填写',
    '记不清',
    '其他（请在下方填写）'
  ]
  for (const stage of STAGES) {
    for (const question of questionsFor(stage)) {
      const labels = question.options.map((option) => option.label)
      assert.ok(
        labels.some((label) => FALLBACKS.includes(label)),
        `阶段 ${stage} 的「${question.header ?? question.id}」没有兜底选项：${labels.join('、')}`
      )
    }
  }
  // 症状分类卡与舌象卡必须明确带「以上都没有」
  for (const stage of ['symptoms', 'symptoms2', 'signs']) {
    for (const question of questionsFor(stage)) {
      if (question.id.startsWith('sym_') || question.id === 'tongue') {
        assert.ok(
          question.options.some((option) => option.label === '以上都没有'),
          `「${question.header ?? question.id}」缺「以上都没有」`
        )
      }
    }
  }
})

test('兜底选项不会污染病历', async () => {
  const { applyAnswers } = await import('../lib/questions.js')
  const { emptyCase } = await import('../lib/engine/case.js')
  const result = applyAnswers(emptyCase(), [
    { id: 'sym_cold_heat', selected: ['以上都没有'] },
    { id: 'tongue', selected: ['以上都没有'] },
    { id: 'context', selected: ['以上都没有'] },
    { id: 'age', selected: ['不方便说'] },
    { id: 'sex', selected: ['不方便说'] },
    { id: 'duration', selected: ['记不清'] }
  ])
  assert.deepEqual(result.symptoms, [])
  assert.deepEqual(result.tongue, [])
  assert.deepEqual(result.context, [])
  assert.equal(result.patient.age, null)
  assert.equal(result.patient.sex, '')
  assert.equal(result.duration, '')
})

test('质疑追问带「说不清 / 没有特别担心的」出口，且不计入依据', async () => {
  const { SOURCE_NONE, CONCERN_NONE, sourceQuestion, concernQuestion } = await import('../lib/engine/discuss.js')
  assert.ok(sourceQuestion().options.some((option) => option.label === SOURCE_NONE))
  assert.ok(concernQuestion().options.some((option) => option.label === CONCERN_NONE))

  const host = makeHost([
    [
      { id: 'objection_source', selected: [SOURCE_NONE] },
      { id: 'objection_concern', selected: [CONCERN_NONE] }
    ]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_discuss', {
    case: guizhiCase,
    formula: '桂枝汤',
    objection: '我总觉得这个方不太对，但也说不上来为什么。',
    online: false
  })
  assert.equal(result.value.status, 'maintain', result.value.message)
  assert.ok(!result.value.markdown.includes('您的说法来自'), '占位选项不应被当成依据')
  assert.ok(!result.value.markdown.includes('您担心'), '占位选项不应被当成担心')
})

test('预填 JSON 病历：已填字段不再询问，并附最终数据', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const seed = {
    patient: { name: '测试患者', age: 30, ageBand: '', sex: '男' },
    chief: '反复咳嗽、咽痛',
    duration: '1–4周',
    vitals: { tempC: 36.6, sbp: 120, dbp: 80, pulse: 75 },
    symptoms: ['fever', 'cough'],
    tongue: ['tongue_pink', 'coat_thin_white'],
    pulse: ['pulse_float'],
    notes: '',
    allergy: '',
    context: [],
    asked: ['cough']
  }
  const intake = await run(host, 'jingfang_consult', { stage: 'intake', case: seed })
  assert.equal(intake.value.status, 'ok')
  assert.equal(host.asked.length, 0, '预填资料已齐全，不应再弹 intake 问题')
  assert.equal(intake.value.case.patient.age, 30)
  assert.match(intake.value.message, /无需重复询问/)
  assert.match(intake.value.message, /jingfang_differentiate/)
  assert.match(intake.text, /### 最终数据（输入格式）/)
  assert.deepEqual(intake.value.final_data.patient, { name: '测试患者', age: 30, ageBand: '', sex: '男' })
  assert.ok(intake.value.case.askedQuestions.includes('tongue'))
})

test('最终数据输出：按输入 JSON 字段格式，完整保留内部状态', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const caseData = {
    patient: { name: '张三', age: 35, sex: '男' },
    chief: '感冒后头痛发热',
    duration: '2天',
    vitals: { tempC: 37.8, sbp: 120, dbp: 80, pulse: 82 },
    symptoms: ['aversion_wind', 'fever', 'spontaneous_sweat', 'headache'],
    tongue: ['tongue_pink', 'coat_thin_white'],
    pulse: ['pulse_float', 'pulse_weak'],
    notes: '',
    allergy: '',
    context: [],
    asked: ['fever'],
    askedQuestions: ['intake'],
    worsened: ['headache'],
    boosts: { guizhi_tang: 0.1 },
    familyAnswers: [{ id: 'family_sini_daiyang', selected: ['脸色发白、没血色'] }],
    selectedFormula: { id: 'guizhi_tang', name: '桂枝汤', source: 'differentiate', score: 0.81 }
  }
  const evidence = await run(host, 'jingfang_evidence', {
    case: caseData,
    formula: '桂枝汤',
    online: false
  })
  assert.equal(evidence.value.status, 'ok')
  assert.equal(evidence.value.verdict, 'supported')
  assert.deepEqual(Object.keys(evidence.value.final_data), [
    'patient', 'chief', 'duration', 'vitals', 'symptoms',
    'tongue', 'pulse', 'notes', 'allergy', 'context', 'asked', 'worsened', 'askedQuestions',
    'boosts', 'familyAnswers', 'selectedFormula'
  ])
  assert.deepEqual(evidence.value.final_data.worsened, ['headache'])
  assert.deepEqual(evidence.value.final_data.boosts, { guizhi_tang: 0.1 })
  assert.equal(evidence.value.final_data.selectedFormula.name, '桂枝汤')
  assert.match(evidence.text, /### 最终数据（输入格式）/)
  assert.ok(evidence.text.includes(JSON.stringify(evidence.value.final_data)))

  // 把 final_data 原样作为 case 再传一次，内部状态与结果应完全一致。
  const again = await run(host, 'jingfang_evidence', {
    case: evidence.value.final_data,
    formula: '桂枝汤',
    online: false
  })
  assert.equal(again.value.verdict, evidence.value.verdict)
  assert.deepEqual(again.value.final_data, evidence.value.final_data)
})

test('方族 boost 与选方写回：重入不再重复问方族或选方', async () => {
  const host = makeHost([
    [{ id: 'family_sini_daiyang', selected: ['脸色发白、没血色'] }],
    [{ id: 'choose_formula', selected: [] }]
  ])
  apply(host.ctx)
  const result = await run(host, 'jingfang_differentiate', {
    case: {
      patient: { name: '某', age: 60, sex: '男' },
      chief: '腹泻、手足厥冷',
      symptoms: ['腹泻', '手足厥冷', '脉微欲绝', '畏寒肢冷'],
      tongue: ['舌淡白'],
      pulse: ['微/弱']
    }
  })
  assert.equal(result.value.status, 'decided', result.value.message)
  assert.ok(Object.keys(result.value.case.boosts).length > 0, '方族 boost 应写入 case.boosts')
  assert.equal(result.value.case.familyAnswers[0].id, 'family_sini_daiyang')
  assert.ok(result.value.case.askedQuestions.includes('family_sini_daiyang'))
  assert.ok(result.value.case.askedQuestions.includes('choose_formula'))
  assert.ok(result.value.case.selectedFormula !== null, '选方结果应写入 case')

  const askedBefore = host.asked.length
  const again = await run(host, 'jingfang_differentiate', { case: result.value.case })
  assert.equal(again.value.status, 'decided', again.value.message)
  assert.equal(host.asked.length, askedBefore, '已选方重入不应重复弹方族题或选方卡')
})

test('双候选选择写回 case：selected_formula 后不再重复二选一', async () => {
  const host = makeHost([])
  apply(host.ctx)
  const record = {
    patient: { name: '某', age: 42, sex: '女' },
    chief: '失眠心悸',
    symptoms: ['insomnia', 'restlessness', 'palpitation', 'night_sweat', 'dizziness', 'fatigue'],
    pulse: ['pulse_thin']
  }
  const first = await run(host, 'jingfang_prescribe', { case: record, formula: '酸枣仁汤', online: false })
  assert.equal(first.value.status, 'choose', first.value.message)
  const chosenName = first.value.sheets[0].formula.name

  const selected = await run(host, 'jingfang_prescribe', {
    case: record,
    formula: chosenName,
    selected_formula: chosenName,
    online: false
  })
  assert.equal(selected.value.status, 'prescribed', selected.value.message)
  assert.equal(selected.value.sheet.formula.name, chosenName)
  assert.ok(selected.value.case.askedQuestions.includes('choose_near_tie'))
  assert.equal(selected.value.case.selectedFormula.name, chosenName)
  assert.equal(selected.value.case.selectedFormula.source, 'prescribe_near_tie')

  const reuse = await run(host, 'jingfang_prescribe', {
    case: selected.value.case,
    formula: chosenName,
    online: false
  })
  assert.equal(reuse.value.status, 'prescribed', reuse.value.message)
  assert.equal(reuse.value.sheet.formula.name, chosenName)
})

test('年龄：直接填写周岁，不再选年龄段', async () => {
  const { questionsFor, parseAge } = await import('../lib/questions.js')
  const age = questionsFor('intake').find((q) => q.id === 'age')
  assert.equal(age.options.length, 1, '年龄题只留「不便填写」一个跳过项')
  assert.equal(age.options[0].label, '不便填写')
  assert.equal(parseAge('43'), 43)
  assert.equal(parseAge('43岁'), 43)
  assert.equal(parseAge('四十三'), 43)
  assert.equal(parseAge('十八周岁'), 18)
  assert.equal(parseAge('不便填写'), null)
  assert.equal(parseAge('200'), null, '超出 120 不采纳')
  assert.equal(parseAge(''), null)
})

test('严重副作用停药后转下一轮问诊：只补新变化，不退回去重问', async () => {
  const host = makeHost([
    [
      { id: 'rv_worse', selected: ['以上都没有'] },
      { id: 'rv_new', selected: ['以上都没有'] },
      { id: 'rv_signs', selected: ['都没有变化'] }
    ]
  ])
  apply(host.ctx)
  const baseCase = normalizeCase({
    patient: { name: '某', age: 40, sex: '男' },
    chief: '胃脘不适',
    symptoms: ['fever', 'aversion_wind', 'headache'],
    tongue: ['tongue_pink'],
    pulse: ['pulse_float']
  })
  const follow = await run(host, 'jingfang_followup', {
    case: baseCase,
    formula: '桂枝汤',
    days: 2,
    effect: '明显好转',
    side_effect: '严重',
    side_effect_detail: ['胃脘不适/恶心'],
    adherence: '按说明'
  })
  assert.equal(follow.value.status, 'stop', follow.value.message)
  assert.equal(follow.value.reconsult, true)
  assert.equal(follow.value.next_stage, 'revisit')
  assert.ok(follow.value.case.symptoms.includes('epigastric_distention'), '副作用表现应并入病历')

  const revisit = await run(host, 'jingfang_consult', { stage: 'revisit', case: follow.value.case })
  assert.equal(revisit.value.status, 'ok', revisit.value.message)
  assert.deepEqual(host.asked[0].questions.map((q) => q.id), ['rv_worse', 'rv_new', 'rv_signs'])
  assert.ok(revisit.value.case.askedQuestions.includes('rv_worse'))
  assert.ok(revisit.value.case.askedQuestions.includes('rv_new'))
  assert.ok(revisit.value.case.askedQuestions.includes('rv_signs'))

  const askedBefore = host.asked.length
  const again = await run(host, 'jingfang_consult', { stage: 'revisit', case: revisit.value.case })
  assert.equal(again.value.status, 'ok')
  assert.equal(host.asked.length, askedBefore, '第二轮 revisit 不应重复问已答过的题')
  assert.match(again.value.message, /没有需要补问/)
})
