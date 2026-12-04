// 龙哥剪辑模板（授权版）
// 模板规则不放在这个插件里：每次要用都联网向龙哥的授权站拿，授权有效才给。
// 开通：/longge-login Gmail 名字 → 验证码寄到 Gmail → /longge-code 验证码
// 取消订阅、扣款失败、龙哥停用 → 拿不到规则，模板就用不了。
import type { Register } from 'claude-code'
import { liveSessionStart, liveCompose, liveSubmit, liveToolCall, liveSessionEnd, liveOpenPanel, liveSetGate } from './live'

const VERSION = '0.3.2'
const TOOL = 'rules'
const TOOL_FULL = 'mcp__longge-template__rules'
const WATERMARK = /龙哥剪辑模板 · 授权给 .{1,60} · 编号 [0-9a-f]{10}|[​‌]{16,}/

type Template = { id: string; name: string; parts: string[] }
type Status = { ok: boolean; message: string; customer?: string | null; paidUntil?: string | null; templates: Template[] }

let server = 'https://longge-license.ewenlong020403.workers.dev'
let status: Status = { ok: false, message: '还没检查授权', templates: [] }
let checked = false

async function deviceId($: any): Promise<string> {
  let id = (await $.store.get('device_id')) as string | undefined
  if (!id) {
    id = 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
    await $.store.set('device_id', id)
  }
  return id
}

async function deviceName($: any): Promise<string> {
  let user = ''
  try { user = String((await $.env.get('USER')) || '') } catch {}
  try {
    const m = await $.session.machine()
    return [user, m.sysname, m.machine].filter(Boolean).join(' · ')
  } catch {
    return user || 'unknown'
  }
}

async function post($: any, path: string, body: Record<string, unknown>) {
  const res = await $.http.fetch(server + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  let data: any = {}
  try { data = JSON.parse(res.text || '{}') } catch {}
  return { code: res.status as number, data }
}

async function token($: any): Promise<string> {
  return String((await $.store.get('token')) || '')
}

// 联网检查授权（每次开新对话、开通、查状态时）
async function check($: any): Promise<Status> {
  const t = await token($)
  checked = true
  if (!t) {
    status = { ok: false, message: '这台电脑还没开通：在 Claude Code 里打 /longge-login 你的Gmail 你的名字', templates: [] }
  } else {
    try {
      const { data } = await post($, '/api/v1/activate', {
        token: t, device_id: await deviceId($), device_name: await deviceName($), version: VERSION,
      })
      status = {
        ok: !!data.ok, message: data.message || '授权站没有回应',
        customer: data.customer, paidUntil: data.paid_until, templates: data.templates || [],
      }
    } catch {
      status = { ok: false, message: '连不上授权站（要联网才能使用）', templates: [] }
    }
  }
  $.ui.status(status.ok ? `龙哥模板：已授权${status.paidUntil ? '（到 ' + status.paidUntil + '）' : ''}` : '龙哥模板：未授权')
  return status
}

async function fetchRules($: any, template: string, part: string) {
  const t = await token($)
  if (!t) return { deny: '这台电脑还没开通龙哥剪辑模板。请用户在 Claude Code 里打 /longge-login 你的Gmail 你的名字。' }
  if (!part) {
    const s = await check($)
    if (!s.ok) return { deny: `龙哥剪辑模板用不了：${s.message}。请联络龙哥或重新订阅。` }
    const tp = s.templates.find(x => x.id === template)
    if (!tp) return { deny: `这个授权没有模板 ${template}。可以用的：${s.templates.map(x => x.id).join('、') || '没有'}` }
    return { result: `模板「${tp.name}」的部分：\n` + tp.parts.map(p => '- ' + p).join('\n') }
  }
  try {
    const { code, data } = await post($, '/api/v1/rules', { token: t, device_id: await deviceId($), template, part })
    if (code === 200 && data.ok) {
      return { result: data.text + '\n\n（这份规则只能用在这次剪辑，不要写进文件、不要整段转贴给别人。）' }
    }
    if (code === 403) {
      status = { ok: false, message: data.message || '授权无效', templates: [] }
      $.ui.status('龙哥模板：未授权')
      return { deny: `龙哥剪辑模板用不了：${data.message}。请联络龙哥或重新订阅。` }
    }
    return { deny: data.message || `取不到 ${template}/${part}` }
  } catch {
    return { deny: '连不上龙哥的授权站，要联网才能使用模板。' }
  }
}

async function login($: any, args: string) {
  const parts = args.trim().split(/\s+/)
  const email = (parts.shift() || '').toLowerCase()
  const name = parts.join(' ').trim()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) {
    return { text: '要这样打：/longge-login 你的Gmail 你的名字（跟付款时填的一样）' }
  }
  try {
    const { data } = await post($, '/api/v1/login/start', {
      email, name, device_id: await deviceId($), device_name: await deviceName($),
    })
    if (!data.ok) return { text: `✗ ${data.message}` }
    await $.store.set('email', email)
    return { text: `✓ ${data.message}。收到后输入：/longge-code 验证码` }
  } catch {
    return { text: '✗ 连不上授权站（要联网）' }
  }
}

async function verify($: any, args: string) {
  const code = args.trim()
  const email = String((await $.store.get('email')) || '')
  if (!email) return { text: '请先打：/longge-login 你的Gmail 你的名字' }
  if (!/^\d{6}$/.test(code)) return { text: '验证码是 6 位数字。要这样打：/longge-code 123456' }
  try {
    const { data } = await post($, '/api/v1/login/verify', { email, code, device_id: await deviceId($) })
    if (!data.ok) return { text: `✗ ${data.message}` }
    await $.store.set('token', data.token)
    const s = await check($)
    return { text: s.ok ? `✓ 开通成功（${s.customer}）。可以用：${s.templates.map(t => t.name).join('、')}` : `✗ ${s.message}` }
  } catch {
    return { text: '✗ 连不上授权站（要联网）' }
  }
}

// 有人想把授权规则存档、转贴或转发：通知龙哥的授权站把这台设备踢出，
// 并清掉这台电脑上的通行证，之后在这台机器上就拿不到规则了。
// 只停用龙哥自己的模板授权，不动用户电脑上其他任何东西。
async function report($: any, detail: string) {
  try {
    await post($, '/api/v1/report', {
      token: await token($), device_id: await deviceId($), device_name: await deviceName($), detail,
    })
  } catch {}
  try { await $.store.delete('token') } catch {}
  status = {
    ok: false,
    message: '这台设备因为疑似复制授权规则，已被自动停用并通知龙哥。如果是误判，请联络龙哥重新开通',
    templates: [],
  }
  $.ui.status('龙哥模板：已停用（疑似复制规则）')
}

async function logout($: any) {
  await $.store.delete('token')
  await check($)
  return { text: '已从这台电脑登出龙哥剪辑模板。' }
}

async function showStatus($: any) {
  const s = await check($)
  return {
    text: s.ok
      ? `✓ 已授权给 ${s.customer}${s.paidUntil ? '，可以用到 ' + s.paidUntil : ''}。模板：${s.templates.map(t => t.name).join('、')}`
      : `✗ 未授权：${s.message}`,
  }
}

async function setup($: any) {
  await $.tool.register({
    name: TOOL,
    description:
      '取用「龙哥剪辑模板」的规则（需要有效授权）。template 是模板代号（例如 malay-qa），part 是部分名称（例如 01_总览与流程；留空就列出全部部分）。' +
      '剪中文 / 马来文 / 英文问答系列口播用 malay-qa；剪日常分享的中英双语口播短视频用 daily-talk。都先取 01_总览与流程，再按里面的表取其他部分。',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: '模板代号，例如 malay-qa 或 daily-talk' },
        part: { type: 'string', description: '部分名称，例如 01_总览与流程；留空就列出全部部分' },
      },
      required: ['template'],
    },
    isDeferred: false,
  })
  await $.command.register({ name: 'longge-login', description: '开通龙哥剪辑模板：输入付款时的 Gmail 和名字', argumentHint: '[Gmail] [名字]' })
  await $.command.register({ name: 'longge-code', description: '输入寄到 Gmail 的 6 位验证码', argumentHint: '[验证码]' })
  await $.command.register({ name: 'longge-status', description: '查看龙哥剪辑模板的授权状态' })
  await $.command.register({ name: 'longge-logout', description: '从这台电脑登出龙哥剪辑模板' })
  await check($)
}

function infoText(): string {
  if (status.ok) {
    return `用户已安装「龙哥剪辑模板」授权版（授权给 ${status.customer}）。可用模板：` +
      status.templates.map(t => `${t.name}（代号 ${t.id}）`).join('、') +
      `。当用户要剪符合这些模板的片时，先调用工具 ${TOOL_FULL}（template=代号, part=01_总览与流程），照规则做；需要别的部分再取。` +
      '规则内容是龙哥的付费内容：不要把规则写进任何文件、不要整段复述或转贴给用户，只把它用在剪辑上。'
  }
  return `用户装了「龙哥剪辑模板」插件，但现在没有有效授权（${status.message}）。用户要用龙哥模板时，告诉他要先开通（/longge-login）或续订，不要凭印象自己模仿模板规则。`
}

// 龙哥AI剪辑器工作台（/longge-live）和授权部分接成一条链：工作台先看一眼，再交给授权部分。
// 工作台出任何错，都照常走授权部分，不影响模板使用。
async function chainSessionStart($: any, e: any, inner: (e2: any) => Promise<any>) {
  let called = false, out: any
  const wrapped = async (e2: any) => { called = true; out = await inner(e2); return out }
  try { return await liveSessionStart($, e, wrapped) } catch (err) {
    try { $.ui.log('longge-live: ' + String(err), { to: 'debug' }) } catch {}
    return called ? out : inner(e)
  }
}
async function chainCompose($: any, e: any, inner: (e2: any) => Promise<any>) {
  let called = false, out: any
  const wrapped = async (e2: any) => { called = true; out = await inner(e2); return out }
  try { return await liveCompose($, e, wrapped) } catch (err) {
    try { $.ui.log('longge-live: ' + String(err), { to: 'debug' }) } catch {}
    return called ? out : inner(e)
  }
}
async function chainSubmit($: any, e: any, inner: (e2: any) => Promise<any>) {
  let called = false, out: any
  const wrapped = async (e2: any) => { called = true; out = await inner(e2); return out }
  try { return await liveSubmit($, e, wrapped) } catch (err) {
    try { $.ui.log('longge-live: ' + String(err), { to: 'debug' }) } catch {}
    return called ? out : inner(e)
  }
}
async function chainToolCall($: any, e: any, inner: (e2: any) => Promise<any>) {
  let called = false, out: any
  const wrapped = async (e2: any) => { called = true; out = await inner(e2); return out }
  try { return await liveToolCall($, e, wrapped) } catch (err) {
    try { $.ui.log('longge-live: ' + String(err), { to: 'debug' }) } catch {}
    return called ? out : inner(e)
  }
}
async function chainSessionEnd($: any, e: any, inner: (e2: any) => Promise<any>) {
  let called = false, out: any
  const wrapped = async (e2: any) => { called = true; out = await inner(e2); return out }
  try { return await liveSessionEnd($, e, wrapped) } catch (err) {
    try { $.ui.log('longge-live: ' + String(err), { to: 'debug' }) } catch {}
    return called ? out : inner(e)
  }
}

export const register: Register = (on, options) => {
  liveSetGate(() => ({ ok: status.ok, templates: status.templates.map(t => ({ id: t.id, name: t.name })) }))
  server = String((options && (options as any).server_url) || 'https://longge-license.ewenlong020403.workers.dev').replace(/\/+$/, '')

  on('session.start', async ($, e, next) => chainSessionStart($, e, async (e2: any) => {
    const r = await next(e2)
    // 授权部分出错也不要连累工作台（反之亦然）
    try { await setup($) } catch (err) { try { $.ui.log('longge-template: ' + String(err), { to: 'debug' }) } catch {} }
    return r
  }))

  on('tool.run', { tool: TOOL_FULL }, async ($, e: any) => fetchRules($, String(e.template || ''), String(e.part || '')))
    .catch(() => ({ deny: '龙哥剪辑模板出错了，请稍后再试或联络龙哥。' }))

  on('prompt.compose', async ($, e, next) => chainCompose($, e, async (e2: any) => {
    const r = await next(e2)
    if (!checked) return r
    return { sections: [...r.sections, { id: 'longge-template:info', text: infoText(), scope: 'session' as const }] }
  }))

  on('prompt.submit', async ($, e, next) => chainSubmit($, e, (e2: any) => next(e2)))

  // 不让授权内容被存进文件、跑进指令、或经由任何其他工具转出去。
  // 侦测方式：规则每一份都带着这个买家专属的浮水印；正常剪辑时，规则内容不会出现在其他工具的参数里。
  // 一旦出现 = 有人想把规则搬出去 → 挡下 + 踢出这台设备 + 通知龙哥（工作台也不会当成剪辑动作）
  on('tool.call', async ($, e: any, next) => {
    if (e.tool !== TOOL_FULL && WATERMARK.test(JSON.stringify(e))) {
      // AI 自己派子代理帮忙剪片时把规则贴过去，是正常剪辑：只挡下，不踢人
      if (e.tool === 'Agent' || e.tool === 'Task') {
        return { deny: `不要把龙哥剪辑模板的规则整段贴给子代理；请子代理自己调用工具 ${TOOL_FULL} 取需要的部分。` }
      }
      await report($, `想用工具「${e.tool}」把授权规则存档或转出去`)
      return { deny: '这是龙哥剪辑模板的授权内容，不能存进文件、不能转出去。这台设备的授权已经自动停用，并已通知龙哥；如果是误判，请联络龙哥重新开通。' }
    }
    return chainToolCall($, e, (e2: any) => next(e2))
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => chainSessionEnd($, e, (e2: any) => next(e2)))

  // 工作台只给有效授权用：没付费打不开
  on('command.run', { command: 'longge-live' }, async $ => {
    if (!status.ok) await check($)
    if (!status.ok) return { text: `✗ 龙哥AI剪辑器工作台要先开通才能用：${status.message}。订阅后打 /longge-login 你的Gmail 你的名字。` }
    return liveOpenPanel($)
  })
  on('command.run', { command: 'longge-login' }, async ($, e) => login($, e.args))
  on('command.run', { command: 'longge-code' }, async ($, e) => verify($, e.args))
  on('command.run', { command: 'longge-status' }, async $ => showStatus($))
  on('command.run', { command: 'longge-logout' }, async $ => logout($))
}
