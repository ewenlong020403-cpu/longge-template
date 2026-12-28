// 龙哥AI剪辑器 · 剪辑工作台（打 /longge-live 打开）
// 看着 Claude 每一个真实动作（读素材、跑 ffmpeg、写剪辑表、出预览），
// 把它变成「代理事件」写进 ~/.longge-live/live.js；旁边的窗口每 0.4 秒读一次，照着做动画。
// 所有东西只留在这台电脑，不上传。

import { mediaCommand, rendererEnv } from './preflight'

type Ev = Record<string, unknown> & { n?: number; type: string }

const WATCH = /(^|[\\/])(timeline|layout|events|captions|sfx)\.json$/
const MAX = 600

let LIVE = ''
let sid = 'S' + Date.now().toString(36)
let seq = 0
let events: Ev[] = []
let dur = 0
let step = -1
// 素材、进度、版本、预览影片这几种「状态」事件一定要留着：剪很多次以后旧事件会被切掉，不留的话重开面板素材框变空、进度变 0、换素材找不到档、画面变黑
const PIN = new Set(['projects', 'media', 'step', 'versions', 'ai', 'lib', 'grade', 'cappos', 'big', 'els', 'blur', 'capfont', 'capbehind', 'preview', 'srcpreview', 'key', 'bmask', 'strip', 'wave', 'loud', 'keyppl', 'steps'])   // 缩图、波形、响度、背景有人：每个档只送一次，要钉住，不然事件一多就被挤掉，晚开的面板会看不到
const pinned = new Map<string, Ev>()
// 每个剪辑表最近一次读出的整批轨道事件（片段、字幕、动效、音效…）：被切掉时也补回去，晚开或重开的面板轨道才不会缺
const tablePin = new Map<string, Ev[]>()
const collectors = new Set<{ pk: string, out: Ev[] }>()
// 会被面板改到的剪辑表（captions.json、sfx.json 是旧格式的项目）
const TABLES = ['timeline.json', 'layout.json', 'events.json', 'captions.json', 'sfx.json']
/* 旧格式的项目：字幕放在 captions.json、音效放在 sfx.json，layout.json / events.json 里没有。读、写都照同一个判断：
   layout.json（events.json）里有就以它为准，没有才用另外那个档 */
const capsOf = (x: any): any[] | null => Array.isArray(x) ? x : x && Array.isArray(x.caps) ? x.caps : x && Array.isArray(x.captions) ? x.captions : null
const sfxOf = (x: any): any[] | null => Array.isArray(x) ? x : x && Array.isArray(x.sfx) ? x.sfx : x && Array.isArray(x.events) ? x.events : null
async function srcFiles($: any, proj: string) {
  const rj = async (f: string): Promise<any> => { try { return JSON.parse(String(await $.fs.read(proj + '/' + f))) } catch { return null } }
  const ly = await rj('layout.json'), ev = await rj('events.json')
  const cp = (capsOf(ly) || []).length ? null : await rj('captions.json'), sx = (sfxOf(ev) || []).length ? null : await rj('sfx.json')
  return { cap: capsOf(cp) ? 'captions.json' : 'layout.json', sfx: sfxOf(sx) ? 'sfx.json' : 'events.json', ly, ev, cp, sx }
}
const capSrc = new Map<string, string>()           // 每个项目的字幕上次是从哪个档读的
/* 每一次「自动改」是一步，纪录在 .longge_history/<时间>/：改之前的剪辑表、after.json（改之后）、step.json（改了什么）、undone（撤掉了）。
   撤销、重做、操作记录、「上一个颜色」都以这份清单为准：关掉重开、换草稿、AI 接着改过都对得上 */
let stepsOf = ''                                   // 步骤清单已经送过的项目
const STEPC = new Map<string, any>()               // 每一步的说明：写好就不会变，读过的记着
const LYNAME: Record<string, string> = { grade: '调色', capPos: '字幕位置', capFont: '字幕字体', capBehind: '字在人前 / 人后', blur: '打码', key: '抠像', els: '画面元素', big: '大字', caps: '字幕', captions: '字幕', box: '动效' }
async function stepInfo($: any, D: string): Promise<any> {
  const c = STEPC.get(D); if (c) return c
  let m: any = null
  try { m = JSON.parse(String(await $.fs.read(D + '/step.json'))) || {}; await $.fs.stat(D + '/after.json') } catch { m = null }
  if (!m) {
    // 旧版留下的步骤没有说明：比一比前后，写得出改了什么、原本是什么颜色。连「改完的样子」都没有的撤不了，不列
    try {
      const a = JSON.parse(String(await $.fs.read(D + '/after.json'))), nm: string[] = []
      m = {}
      for (const f of TABLES) {
        if (a[f] == null) continue
        let b = ''; try { b = String(await $.fs.read(D + '/' + f)) } catch { continue }
        if (b === a[f]) continue
        if (f === 'timeline.json') { nm.push('画面片段'); continue }
        if (f === 'events.json' || f === 'sfx.json') { nm.push('音效'); continue }
        if (f === 'captions.json') { nm.push('字幕'); continue }
        const x = JSON.parse(b), y = JSON.parse(a[f])
        for (const k of new Set([...Object.keys(x || {}), ...Object.keys(y || {})])) if (LYNAME[k] && !jeq(x[k], y[k])) nm.push(LYNAME[k]!)
        if (x && y && !jeq(x.grade || null, y.grade || null)) { const g = { ...(x.grade || {}) }; delete g.ff; m.g = { l: [JSON.stringify(g)] } }
      }
      const u = [...new Set(nm)]
      if (u.length) m.lb = '改了' + u.join('、')
      if (m.g && u.length === 1) m.g.o = 1
    } catch { return null }
  }
  STEPC.set(D, m); return m
}
async function stepList($: any, proj: string, all = false): Promise<any[]> {
  const H = proj + '/.longge_history'
  let names: string[] = []
  try { names = (await $.fs.list(H)).filter((d: any) => d.kind === 'dir' && /^\d{4}-\d\d-\d\dT/.test(d.name)).map((d: any) => String(d.name)).sort().slice(-400) } catch { return [] }
  if (!all) names = names.slice(-160)
  const L = (await Promise.all(names.map(async id => {
    const D = H + '/' + id, m = await stepInfo($, D)
    if (!m) return null
    const tm = id.match(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/)
    const un = await $.fs.read(D + '/undone').then((x: any) => String(x).trim() || '0').catch(() => '')
    return { id, t: Number(m.t) || (tm ? Date.parse(`${tm[1]}T${tm[2]}:${tm[3]}:${tm[4]}.${tm[5]}Z`) : 0), ...(m.lb ? { lb: String(m.lb) } : {}), ...(m.g ? { g: m.g } : {}), ...(un ? { un } : {}) }
  }))).filter(Boolean) as any[]
  if (all) return L
  let k = 0, i = L.length; while (i > 0 && k < 60) if (!L[--i]!.un) k++   // 面板看得到最近 60 步就够了
  return L.slice(i)
}
// 面板送来的「这一步改了什么」：只收认得的几样，太大就不要
function stepMeta(x: any): any {
  const o: any = {}
  if (!x || typeof x !== 'object') return o
  if (x.lb) o.lb = String(x.lb).slice(0, 80)
  if (Number(x.t) > 1e12) o.t = Math.round(Number(x.t))
  if (x.g && Array.isArray(x.g.l)) o.g = { l: x.g.l.slice(-20).map((s: any) => typeof s === 'string' ? s.slice(0, 400) : 0), ...(x.g.o ? { o: 1 } : {}) }
  return o
}
let toolBusy = 0, toolAt = 0                       // AI 正在跑会改档的工具 / 上一次跑完的时间
const seen = new Map<string, string>()          // 每个剪辑决定的指纹，避免重复
const mtimes = new Map<string, number>()        // 盯着的文件上次改动时间
const projects = new Set<string>()              // 目前在剪的项目（只放一个）
// 这个对话的 AI 真的碰过的项目（写剪辑表、cd 进去、认到的）：开机接着显示的上次项目不算，别的对话在剪它时不会被抢
const touched = new Set<string>()
// 换到另一个项目 → 面板清空重来，不把两个项目混在一起
function useProject(d: string, fresh = true) {
  if (projects.has(d)) return
  const had = projects.size > 0
  projects.clear(); projects.add(d)
  if (fresh) takeOver = true                       // 这个对话开始剪另一支：工作台换过来显示它
  if (!fresh || !had) return
  sid = 'S' + Date.now().toString(36); events = []; dur = 0; step = -1
  seen.clear(); mtimes.clear(); lastVideo = ''; lastSrc = ''; pinned.clear(); tablePin.clear(); stepsOf = ''
}
// 「新剪一支」交给 AI 的素材：AI 会在素材旁边建项目资料夹 → 插件自己去那里找（不靠 AI 的指令长什么样）
let jobFiles: string[] = [], jobAt = 0, lastSrc = ''
let pickedAt = 0                                   // 用户自己在工作台换影片的时间：之前写的别支不会把他拉走
// ---------- 授权门槛：没付费打不开工作台；只显示用授权模板剪的项目 ----------
type Gate = { ok: boolean; templates: { id: string; name: string }[] }
let gate: () => Gate = () => ({ ok: false, templates: [] })
export function liveSetGate(g: () => Gate) { gate = g }
const MARKER = '/.longge_template'
let sessionTpl = ''                                // 这次对话取过规则的模板代号
let sessCwd = ''
const tplOk = (id: string) => gate().templates.some(t => t.id === id)
async function okProject($: any, d: string): Promise<boolean> {
  if (!gate().ok || !d) return false
  const id = String(await $.fs.read(d + MARKER).catch(() => '')).trim()
  if (tplOk(id)) return true
  $.ui.status('龙哥AI剪辑器：这个项目不是用你开通的模板剪的，工作台不显示')
  return false
}
// 这个对话在用旧面板吗：用户在旧面板上交给 AI、讲话、写标记；或 AI 碰到一个「这个对话开始以前就有」的旧面板项目
let fromPanel = false
const bornAt = Date.now()
const COPY = /[\\/](?:接续|我的剪辑)(?:[\\/]|$)/                  // 双端工作台自己的副本，里面也有剪辑表，不算旧面板
export async function oldPanelFolder($: any, dir: string): Promise<boolean> {
  let d = String(dir || '').replace(/[\\/]+$/, '')
  for (let k = 0; k < 3 && /[\\/]./.test(d) && !COPY.test(d); k++, d = dirOf(d))
    for (const f of [MARKER, '/timeline.json', '/.longge_history']) {
      const st = await $.fs.stat(d + f).catch(() => null)
      if (st && !(st.mtimeMs >= bornAt)) return true
    }
  return false
}
export async function livePanelUsed($: any): Promise<boolean> {
  if (fromPanel) return true
  for (const d of touched) if (await oldPanelFolder($, d)) return fromPanel = true
  return false
}
// Do not use a project merely restored from another conversation.
export async function liveSpeechProject($: any) {
  const dir = [...projects][0] || ''
  if (!dir || !touched.has(dir) || !sessionTpl || !tplOk(sessionTpl) || !await okProject($, dir)) return null
  const id = String(await $.fs.read(dir + MARKER).catch(() => '')).trim()
  return id === sessionTpl ? {dir, template: id} : null
}
// 用授权模板剪的项目 → 在项目里留一个记号，工作台才会显示它
async function claim($: any, d: string) {
  if (!sessionTpl || !tplOk(sessionTpl) || !d) return
  const id = String(await $.fs.read(d + MARKER).catch(() => '')).trim()
  if (!id) await $.fs.write(d + MARKER, sessionTpl).catch(() => {})
}
let lastVideo = ''
let writing = false
let dirty = false

const dirOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '')
const base = (p: string) => p.split(/[\\/]/).pop() || p
const r2 = (x: unknown) => Math.round(Number(x) * 100) / 100

async function home($: any) {
  if (LIVE) return LIVE
  const h = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || '.'
  LIVE = h.replace(/[\\/]$/, '') + '/.longge-live'
  return LIVE
}

function withPinned(): Ev[] {
  const win = events.slice(-MAX), first = win.length ? win[0]!.n! : Infinity
  const old = [...new Set([...pinned.values(), ...[...tablePin.values()].flat()])].filter(e => e.n! < first).sort((a, b) => a.n! - b.n!)
  return old.length ? old.concat(win) : win
}

let savedProj = '', liveRenameFails = 0
let takeOver = false   // 这个对话要接手工作台（开面板、换到新项目、原来的对话关掉了）
let ownLive = false    // live.js 最后是不是这个对话写的（连线程序重启后，只有重启前是主人才强制拿回）
// 工作台现在是别的还开着的对话在用（hb.js 的心跳不是自己的、10 秒内还在跳）
async function otherOwner($: any): Promise<boolean> {
  try {
    const m = String(await $.fs.read((await home($)) + '/hb.js')).match(/\((\d+),(\d+)\)/)
    // 自己连线程序重启前的旧端口也算自己（重启那几秒 hb.js 还是旧端口的心跳）
    // 旧端口只有「自己断线前写的心跳」才算自己（端口空出来后可能被新开的对话拿去用）
    return !!m && Number(m[1]) !== bridgePort && !(Number(m[1]) === prevPort && Number(m[2]) <= prevAt) && Date.now() - Number(m[2]) < 10000
  } catch { return false }
}
// 别的对话是主人、心跳还在，而且正在出片（hb.js 带 busy）
async function otherBusy($: any): Promise<boolean> {
  try { return (await otherOwner($)) && String(await $.fs.read((await home($)) + '/hb.js')).includes('/*busy*/') } catch { return false }
}
// live.js 现在显示的项目（别的对话正在剪的那支）
async function liveProj($: any): Promise<string> {
  try {
    const m = String(await $.fs.read((await home($)) + '/live.js')).match(/"proj":("(?:[^"\\]|\\.)*")/)
    return m && m[1] ? String(JSON.parse(m[1])).replace(/[\\/]+$/, '') : ''
  } catch { return '' }
}
let takeRetry = 0
async function flush($: any, force = false) {
  if (!booted) return                              // 还没开工（授权没确认）：不要用空项目盖掉 live.js
  if (force) takeOver = true
  if (holdN > 0) return                           // 换项目中 / 重读中：整批准备好再一次写出去（面板才会直接摆好、不重播动画）
  if (writing) { dirty = true; return }
  writing = true
  try {
    do {
      dirty = false
      // 别的对话正在用工作台：这个对话随便跑个工具不要抢过来（不然面板来回跳、一直清空）
      if (!takeOver && await otherOwner($)) { if (takeOver) { dirty = true; continue } ownLive = false; return }   // 等 otherOwner 时有人要求接手：不能丢掉这次写入
      if (!uiSynced) { uiSynced = true; await syncUi($).catch(() => {}) }
      // 上面等的时候有人开始暂停写出（重读到一半）：先不写，等放开那次 flush 再写整批
      if (holdN > 0) { dirty = true; return }
      const bp = bridgePort
      const body = JSON.stringify({ sid, seq, dur, step, bridge: bp, hb: 1, uiv: UIV, bkey: BKEY, tpls: gate().ok ? gate().templates : [], auto: !!autoRender, proj: [...projects][0] || '', events: withPinned() })
      // 先写到暂存档再一步换过去：面板不会读到写一半的档（Windows 档案被占用时就直接写）
      const hd = await home($), txt = `window.__LIVE&&window.__LIVE(${body});`
      // Windows：面板正在读 live.js 时换不过去 → 等一下再换（最多 8 次），真的不行才直接写
      let moved = false
      await beat($)                                // 先写心跳再写 live.js：面板看到连线时心跳档已经在了
      try {
        await $.fs.write(hd + '/live.js.' + sid + '.tmp', txt)   // 每个对话用自己的暂存档：两个对话同时写不会互相换到对方的内容
        for (let k = 0; k < 8 && !moved; k++) {
          try { await $.fs.rename(hd + '/live.js.' + sid + '.tmp', hd + '/live.js'); moved = true }
          catch { try { await $.clock.sleep(40 + k * 30) } catch { break } }
        }
      } catch {}
      // 换不过去时不要马上直接写（面板刚好在读会读到写一半的档、跳「Invalid or unexpected token」）：
      // 等一下整轮重来（最多 5 轮，期间内容也会更新成最新的），真的一直不行才直接写
      if (!moved && liveRenameFails < 5) { liveRenameFails++; dirty = true; try { await $.clock.sleep(150) } catch {} ; continue }
      if (!moved) await $.fs.write(hd + '/live.js', txt)
      liveRenameFails = 0; ownLive = true
      await beat($)                                // live.js 换成自己之后再写一次心跳：换的时候旧主人可能把 hb.js 写回它的
      // live.js 真的写成了才算接手（换不过去重试时要留着，不然被原主人的心跳抢回去）；端口还没好（刚开工）也先留着，等端口好了那次才算
      if (bp) {   // 再读一次确认 live.js 真的是自己的（旧主人可能同时在写、晚一步盖回去）：不是就再写一轮，最多 5 次
        let cur = 0; try { const m = String(await $.fs.read(hd + '/live.js')).match(/"bridge":(\d+)/); cur = m ? Number(m[1]) : 0 } catch {}
        if (cur === bp || takeRetry >= 5) { takeOver = false; takeRetry = 0 } else { takeRetry++; dirty = true; try { await $.clock.sleep(60) } catch {} ; continue }
      }
      const cur = [...projects][0]   // 记住最后剪的项目：Claude 重开或插件重载后接着显示它
      if (cur && cur !== savedProj) { savedProj = cur; await $.fs.write((await home($)) + '/project.txt', cur); void noteRecent($, cur).catch(() => {}) }
    } while (dirty)
  } catch (err) {
    $.ui.log('longge-live: 写不了 live.js ' + String(err), { to: 'debug' })
  } finally { writing = false }
}

let autoQuick = false   // 自动改后的重读：全部直接放好，不播代理动画
let rereading = false   // 剪辑表改了：整条轨道重送（没变的标 quick，界面直接放好不播动画）
function emit($: any, ev: Ev, key?: string) {
  if (key) {
    const fp = JSON.stringify(ev)
    const same = seen.get(key) === fp
    if (same && !rereading) return
    seen.set(key, fp)
    ev.key = key
    if (same || autoQuick) ev.quick = true
  }
  ev.n = ++seq
  events.push(ev)
  for (const c of collectors) if (ev.type === 'reset' || (key && key.startsWith(c.pk))) c.out.push(ev)
  if (PIN.has(ev.type) && (ev.type !== 'lib' || key)) pinned.set(ev.type === 'step' ? 'step|' + ev.i : ev.type + '|' + (key || ''), ev)
  if (events.length > MAX * 2) events = events.slice(-MAX)
  void flush($)
}

function setStep($: any, i: number) {
  if (i > step) { step = i; emit($, { type: 'step', i }) }
}

const STEPS = ['看素材 + 转写', '挑每句最好的一遍', '剪空白和重讲', '上字幕', '加动效', '配音效 + 混音', '调色', '逐帧审核', '导出']
function status($: any, text?: string) {
  $.ui.status(text ? `龙哥AI剪辑器 · ${text}` : `龙哥AI剪辑器 · ${step >= 0 ? STEPS[Math.min(step, 8)] : '待命'}`)
}

// 出片时暂时改写的剪辑表（拿掉字幕出纯画面、换成抠像档）：改写期间不要读，不然面板会显示暂时版本、放回原样后又不重读
const HOLD = new Set<string>()

// ================= 人在前面改、AI 在后面跑（像剪映）=================
// 你在面板改的（拖、剪短、改字…）插件写进剪辑表时，记下「改之前 base」和「你改好的 human」。
// AI 之后要是拿旧内容整份重写（程序里记着旧的、没重读），就做三方合并：AI 没动的地方用你的，AI 真的改了的用 AI 的。
// AI 写出来的版本已经包含你的改动 → 表示它看过了，就不用再护。
const GUARD = new Map<string, { base: any; human: any; at: number }>()
const SNAP = new Map<string, any>()          // 每个剪辑表上次读到的内容（算 AI 这次改了哪里，面板闪给你看）
const HUMAN = new Map<string, string>()      // 面板自动改 / 撤销刚写进去的原字：认得出是人改的，不是 AI
const guardDirty = new Set<string>()          // 这一轮有护住你的改动的项目：AI 做完这一轮重出一次草稿
const jeq = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b)
const isObj = (x: any) => x != null && typeof x === 'object' && !Array.isArray(x)
const idOf = (x: any): string | null => isObj(x) && x.id != null ? String(x.id) : null
// 片段识别码：没写 id 或 id 重复的用「#第几段」代替（读表、面板、套用三边一样，不然面板改片段套不上）
function segIds(list: any[]): string[] {
  const used = new Set<string>(), raw = list.map(s => s && s.id != null && String(s.id) !== '' ? String(s.id) : ''), taken = new Set(raw.filter(Boolean))
  // 后备编号要避开已用的和别段写进档的 id（面板删段后 #2、#3 会被写进档，新加的段不能再拿到同一个）
  return list.map((_s, i) => { let id = raw[i]; if (!id || used.has(id)) { let k = i + 1; while (used.has('#' + k) || taken.has('#' + k)) k++; id = '#' + k } used.add(id); return id })
}
// 音效的 key：同一秒、同说明的第二个起加 #2、#3，面板删/移其中一个不会连另一个一起改
function sfKeys(pk: string, list: any[]) {
  const m = new Map<any, string>(), cnt = new Map<string, number>()
  for (const f of list) { if (f == null || f.start == null) continue; const b = pk + 'sf' + (f.what || '') + f.start, c = (cnt.get(b) || 0) + 1; cnt.set(b, c); m.set(f, c > 1 ? b + '#' + c : b) }
  return m
}
export function merge3(b: any, h: any, a: any, n: { k: number; lost?: number; cf?: number; un?: boolean }): any {
  if (jeq(h, b) || jeq(a, h)) return a          // 你没改这里 / AI 已经跟你一样
  if (jeq(a, b)) { n.k++; return h }             // AI 用的是旧的：保留你的
  if (isObj(b) && isObj(h) && isObj(a)) {
    const o: any = { ...a }
    for (const k of new Set([...Object.keys(b), ...Object.keys(h)])) {
      const v = merge3(b[k], h[k], a[k], n)
      if (v === undefined) delete o[k]; else o[k] = v
    }
    return o
  }
  if (Array.isArray(b) && Array.isArray(h) && Array.isArray(a)) {
    if ((b.length || h.length) && [b, h, a].every(l => l.every((x: any) => idOf(x) != null))) {
      // 有 id 的（片段、画面元素）：照 id 一个个合
      const B = new Map(b.map((x: any) => [idOf(x)!, x])), Hm = new Map(h.map((x: any) => [idOf(x)!, x])), A = new Map(a.map((x: any) => [idOf(x)!, x]))
      const sameOrder = jeq(a.map(idOf).filter((i: any) => B.has(i)), b.map(idOf).filter((i: any) => A.has(i)))
      const order: string[] = sameOrder
        ? [...h.map(idOf) as string[], ...(a.map(idOf) as string[]).filter(i => !B.has(i) && !Hm.has(i))]
        : [...a.map(idOf) as string[], ...(h.map(idOf) as string[]).filter(i => !B.has(i) && !A.has(i))]
      if (sameOrder && !jeq(h.map(idOf), b.map(idOf).filter((i: any) => Hm.has(i)))) n.k++   // 你改了顺序
      const out: any[] = []
      for (const id of order) {
        const bx = B.get(id), hx = Hm.get(id), ax = A.get(id)
        if (bx !== undefined && hx === undefined) { if (ax === undefined) continue; if (jeq(ax, bx)) { n.k++; continue } out.push(ax); continue }  // 你删掉的
        if (bx === undefined && hx !== undefined) { if (ax === undefined) { n.k++; out.push(hx) } else out.push(ax); continue }                // 你新增的
        if (bx === undefined) { out.push(ax); continue }                                                                                     // AI 新增的
        if (ax === undefined) continue                                                                                                       // AI 删掉的：照 AI
        out.push(merge3(bx, hx, ax, n))
      }
      return out
    }
    // 你改了顺序或删/加了几条（面板移动、删片段后字幕音效会重排时间）：不能按位置合，照文字把你的每一条配回原来那条再合，顺序照你的
    const sig = (x: any) => JSON.stringify(x, (_k, v) => typeof v === 'number' ? 0 : v)
    const kept = (l: any[]) => l.length === b.length && l.every((x: any, i: number) => sig(x) === sig(b[i]) || !b.some((y: any, j: number) => j !== i && sig(y) === sig(x)))
    if (kept(a) && !kept(h)) {
      const used = new Set<number>(), out: any[] = []
      n.k++
      for (const x of h) { const j = b.findIndex((y: any, k: number) => !used.has(k) && sig(y) === sig(x)); if (j < 0) { out.push(x); continue } used.add(j); out.push(merge3(b[j], x, a[j], n)) }
      b.forEach((y: any, j: number) => { if (!used.has(j) && !jeq(a[j], y)) n.lost = (n.lost || 0) + 1 })   // 你删掉、AI 又改过的：照你的删掉（不要用旧时间复活），提醒一声请检查
      return out
    }
    if (b.length === h.length && h.length === a.length) return a.map((x: any, i: number) => merge3(b[i], h[i], x, n))   // 字幕、音效：一条一条合
    if (n.un) { const r = mergeByTime(b, h, a, n); if (r) return r }
    // 条数不同（AI 加/删了几条）：你改过的那几条，到 AI 的版本里找原样那条换回你的；找不到就记成「可能被盖掉」
    const out = [...a], used = new Set<number>()
    if (h.length === b.length) {
      for (let i = 0; i < b.length; i++) {
        if (jeq(h[i], b[i]) || out.some(x => jeq(x, h[i]))) continue
        const j = out.findIndex((x, k) => !used.has(k) && jeq(x, b[i]))
        if (j >= 0) { out[j] = h[i]; used.add(j); n.k++ } else n.lost = (n.lost || 0) + 1
      }
      return out
    }
    // 你也加/删了：AI 的版本已经有你加的、没有你删的，就算它看过了；不然提醒
    const seen = h.every((x: any) => a.some((y: any) => jeq(x, y))) && b.filter((x: any) => !h.some((y: any) => jeq(x, y))).every((x: any) => !a.some((y: any) => jeq(x, y)))
    if (!seen) n.lost = (n.lost || 0) + 1
    return a
  }
  n.cf = (n.cf || 0) + 1   // 两边都改了同一个地方：照 AI 的，记一笔（撤销时才说得出有几处没动）
  return a
}
// 撤销 / 重做用：三边条数不一样（你那一步删 / 加了几条，AI 之后又加 / 删了几条）→ 一条条对回来，再照时间排好
const startOf = (x: any) => Array.isArray(x) ? (typeof x[0] === 'number' ? x[0] : NaN) : isObj(x) ? Number(x.start ?? x.s ?? x.t) : NaN
function mergeByTime(b: any[], h: any[], a: any[], n: any): any[] | null {
  if (![b, h, a].every(l => l.every(x => Number.isFinite(startOf(x))))) return null
  const sig = (x: any) => JSON.stringify(x, (_k, v) => typeof v === 'number' ? 0 : v)
  const pair = (l: any[]) => {
    const m = new Map<number, number>(), used = new Set<number>(), put = (i: number, j: number) => { m.set(i, j); used.add(j) }
    b.forEach((x, i) => { const j = l.findIndex((y, k) => !used.has(k) && jeq(x, y)); if (j >= 0) put(i, j) })                                       // 一模一样
    b.forEach((x, i) => { if (m.has(i)) return; let best = -1, bd = 1e9; l.forEach((y, k) => { if (used.has(k) || sig(y) !== sig(x)) return; const d = Math.abs(startOf(y) - startOf(x)); if (d < bd) { bd = d; best = k } }); if (best >= 0) put(i, best) })   // 字一样、只是换了时间
    b.forEach((x, i) => { if (m.has(i)) return; const j = l.findIndex((y, k) => !used.has(k) && Math.abs(startOf(y) - startOf(x)) < 0.02); if (j >= 0) put(i, j) })   // 同一个时间、换了字
    return { m, used }
  }
  const H = pair(h), A = pair(a), out: any[] = []
  b.forEach((x, i) => {
    const hj = H.m.get(i), aj = A.m.get(i)
    if (aj == null) return                                                        // AI 删掉的：照 AI
    if (hj == null) { if (jeq(a[aj], x)) n.k++; else { n.cf = (n.cf || 0) + 1; out.push(a[aj]) } return }   // 这一步加的：拿掉（AI 又改过的留着）
    out.push(merge3(x, h[hj], a[aj], n))
  })
  h.forEach((y, j) => { if (!H.used.has(j)) { out.push(y); n.k++ } })             // 这一步删掉的：放回来
  a.forEach((y, j) => { if (!A.used.has(j)) out.push(y) })                        // AI 新加的：留着
  return out.map((x, i) => ({ x, i })).sort((p, q) => startOf(p.x) - startOf(q.x) || p.i - q.i).map(p => p.x)
}
function setGuard(p: string, before: any, after: any) {
  const g = GUARD.get(p)
  GUARD.set(p, { base: g ? g.base : before, human: after, at: Date.now() })
  HUMAN.set(p, JSON.stringify(after, null, 1))
}
// AI 改了哪里：跟上次读到的比，片段 / 字幕 / 元素 / 音效一个个列出来，面板闪给你看
function aiDiff(name: string, prev: any, cur: any) {
  const L = (d: any, ks: string[]) => Array.isArray(d) ? d : (d && ks.map(k => d[k]).find(Array.isArray)) || []
  const byIdx = (p: any[], c: any[]) => c.map((x, i) => jeq(x, p[i]) ? -1 : i).filter(i => i >= 0)
  if (name === 'timeline.json') {
    const Lp = L(prev, ['segs', 'segments']), Lc = L(cur, ['segs', 'segments']), pi = segIds(Lp), ci = segIds(Lc)
    const P = new Map(Lp.map((s: any, i: number) => [pi[i], s]))
    return { segs: Lc.map((s: any, i: number) => s && !jeq(P.get(ci[i]!), s) ? ci[i]! : '').filter(Boolean) }
  }
  if (name === 'layout.json' || name === 'captions.json') {
    const PE = new Map(L(prev && prev.els, []).map((e: any) => [String(e && e.id), e]))
    const els = (cur && Array.isArray(cur.els) ? cur.els : []).filter((e: any) => e && !jeq(PE.get(String(e.id)), e)).map((e: any) => String(e.id))
    return { caps: byIdx(L(prev, ['caps', 'captions']), L(cur, ['caps', 'captions'])), els, pos: !!(prev && cur && !jeq(prev.capPos, cur.capPos)) }
  }
  if (name === 'events.json' || name === 'sfx.json') return { sfs: byIdx(L(prev, ['sfx', 'events']), L(cur, ['sfx', 'events'])) }
  return {}
}
const pendingAiChg: any[] = []
// 即时画面要自己播音效、背景音乐：照名字在项目的音效 / 音乐资料夹找档（10 秒内用快取）
const AUD_DIRS = ['音效', 'sfx', 'SFX', 'sounds', '音乐', 'music', 'bgm', '素材']
const audIdx = new Map<string, { at: number; m: Map<string, string> }>()
async function audioIndex($: any, proj: string): Promise<Map<string, string>> {
  const c = audIdx.get(proj); if (c && Date.now() - c.at < 10000) return c.m
  const m = new Map<string, string>()
  for (const sub of AUD_DIRS) {
    try { for (const f of await $.fs.list(proj + '/' + sub)) if (f.kind !== 'dir' && /\.(mp3|wav|m4a|aac|ogg)$/i.test(f.name)) { const k = f.name.replace(/\.[^.]+$/, '').toLowerCase(); if (!m.has(k)) m.set(k, proj + '/' + sub + '/' + f.name); if (!m.has(f.name.toLowerCase())) m.set(f.name.toLowerCase(), proj + '/' + sub + '/' + f.name) } } catch {}
  }
  audIdx.set(proj, { at: Date.now(), m }); return m
}
async function audioUrl($: any, proj: string, ...names: any[]): Promise<string> {
  for (const n0 of names) {
    const n = String(n0 || '').trim(); if (!n) continue
    if (/[\\/]/.test(n) || /\.(mp3|wav|m4a|aac|ogg)$/i.test(n)) {      // 写成路径的：照路径找
      const p = /^([a-zA-Z]:|\/)/.test(n) ? n : proj + '/' + n
      if (await $.fs.stat(p).then(() => true).catch(() => false)) return fileUrl(p)
    }
    const m = await audioIndex($, proj), k = n.split(/[\\/]/).pop()!.toLowerCase()
    const hit = m.get(k) || m.get(k.replace(/\.[^.]+$/, ''))
    if (hit) return fileUrl(hit)
  }
  return ''
}
const TBL_NAME: any = { 'timeline.json': '片段', 'layout.json': '字幕和画面元素', 'captions.json': '字幕', 'events.json': '音效', 'sfx.json': '音效' }
// 出抠像 / 字在人后草稿时会「暂时改写」剪辑表或字幕表。改之前先把原档存到项目的 .longge_restore/；
// 万一中途 Claude 被关掉、没来得及放回，下次打开这个项目会自动放回原档（字幕、剪辑不会不见）
let swapping = 0
async function swapBegin($: any, p: string, raw: string) {
  const d = p.replace(/[\\/][^\\/]+$/, '')
  await $.fs.write(d + '/.longge_restore/' + base(p), raw)   // 存不了就不改写（会丢错，出片照常走没抠像的路）
  swapping++
}
async function swapEnd($: any, p: string) {
  swapping = Math.max(0, swapping - 1)
  try { await $.fs.remove(p.replace(/[\\/][^\\/]+$/, '') + '/.longge_restore/' + base(p)) } catch {}
}
async function recoverSwaps($: any, proj: string) {
  if (swapping) return
  for (const f of ['timeline.json', 'layout.json']) {
    const b = proj + '/.longge_restore/' + f
    let raw = ''
    try { raw = String(await $.fs.read(b)) } catch { continue }
    let cur = ''
    try { cur = String(await $.fs.read(proj + '/' + f)) } catch {}
    // 只有现在的档还是「暂时版」才放回：剪辑表还指着 .longge_key（抠像版）、或字幕表的字幕被清空了；之后有人改过就不动
    let temp = !cur.trim()
    try { if (f === 'timeline.json') temp = temp || cur.includes('.longge_key/'); else { const c = JSON.parse(cur), o = JSON.parse(raw); const n = (x: any) => Object.values(x || {}).filter(Array.isArray).reduce((m: number, a: any) => m + a.length, 0); temp = temp || (n(c) < n(o) && JSON.stringify({ ...c, caps: 0, captions: 0 }) === JSON.stringify({ ...o, caps: 0, captions: 0 })) } } catch {}
    if (temp) try { JSON.parse(raw); await $.fs.write(proj + '/' + f, raw); $.ui.log('longge-live：上次出草稿中途被关掉，已把 ' + f + ' 放回原样', { to: 'debug' }) } catch {}
    try { await $.fs.remove(b) } catch {}
  }
}
// ---------- 读剪辑表，把里面每个决定变成事件 ----------
async function readTable($: any, path: string, byEdit = false) {
  let data: any
  if (HOLD.has(path)) return
  let raw = ''
  try { raw = String(await $.fs.read(path)); data = JSON.parse(raw) } catch { return }
  const name = base(path).toLowerCase()
  const proj = dirOf(path)
  if (!(await okProject($, proj))) return
  // 不是面板刚写的 → 是 AI（或它的程序）写的：先护住你在面板改的，再算它改了哪里
  const byHuman = HUMAN.get(path) === raw
  const g = GUARD.get(path)
  if (g && !byHuman && byEdit) GUARD.delete(path)   // AI 用 Edit 改的：是在最新的档上改（连你改的一起看过），它改回原样也是故意的，不要再放回你的
  else if (g && !byHuman) {
    if (Date.now() - g.at > 3 * 3600e3) GUARD.delete(path)
    else {
      const n: { k: number; lost?: number } = { k: 0 }
      const m = merge3(g.base, g.human, data, n)
      if (n.k && !jeq(m, data)) {
        const out = JSON.stringify(m, null, 1)
        try {
          await $.fs.write(path, out)
          const st = await $.fs.stat(path).catch(() => null); if (st) mtimes.set(path, st.mtimeMs)
          data = m; guardDirty.add(proj)
          emit($, { type: 'guard', file: name, n: n.k, msg: `AI 用旧的${TBL_NAME[name] || '剪辑表'}整份重写，你在面板改的 ${n.k} 处已经保留` + (n.lost ? `，另有 ${n.lost} 处可能被盖掉，请检查` : '') })
          status($, `AI 重写了 ${name}：你在面板改的 ${n.k} 处已保留`)
        } catch {}
      } else if (!n.k && !jeq(data, g.human)) {
        if (n.lost) emit($, { type: 'guard', file: name, n: 0, msg: `AI 整份重写了${TBL_NAME[name] || '剪辑表'}，你在面板改的 ${n.lost} 处可能被盖掉，请检查一下` })
        GUARD.delete(path)      // AI 的版本已经有你的改动（又加了它自己的）：它看过了
      }
    }
  }
  const prev = SNAP.get(path)
  SNAP.set(path, data)
  if (prev !== undefined && !byHuman && !jeq(prev, data)) {
    const d: any = aiDiff(name, prev, data)
    if (Object.values(d).some((v: any) => Array.isArray(v) ? v.length : v)) pendingAiChg.push({ type: 'aichg', file: name, ...d, t: Date.now() })
  }
  useProject(proj)
  // 抠像出片时会暂时把素材换成 .longge_key 里的抠像档，出完马上换回来：这个暂时版本不要显示（不然缩图和源时间会跳、轨道会被清空）
  if (name === 'timeline.json') { const l0: any[] = Array.isArray(data) ? data : (data && (data.segs || data.segments)) || []; if (l0.some(x => x && /[\\/]\.longge_key[\\/]/.test(String(x.src ?? '')))) return }
  const pk = proj + '|'
  // 字幕在 captions.json 的旧项目：layout.json 只管画面设定（重读它不能把字幕轨清空），captions.json 只管字幕（不能把大字、画面元素、调色清掉）
  const SF: any = name === 'timeline.json' ? { ly: 1 } : await srcFiles($, proj)
  if (name === 'captions.json' && (SF.cap !== name || HOLD.has(proj + '/layout.json')) || name === 'sfx.json' && SF.sfx !== name) return   // 新格式的项目旁边还留着旧档：不要拿来盖掉
  const capHere = name === SF.cap, lyHere = name === 'layout.json' || (name === 'captions.json' && !SF.ly)
  if (name === 'layout.json') { const was = capSrc.get(proj); capSrc.set(proj, SF.cap); if (was && was !== SF.cap && !capHere) mtimes.delete(proj + '/captions.json') }   // 字幕搬去另一个档了：下一次重读
  const lanes = name === 'timeline.json' ? ['lv'] : (capHere || lyHere) ? [...(capHere ? ['lc'] : []), ...(lyHere ? ['lm'] : [])] : (name === 'events.json' ? SF.sfx === name : name === 'sfx.json') ? ['ls'] : []
  const had = [...seen.keys()].some(k => k.startsWith(pk))
  // 先把每段要用的档案都找好，再「清空 + 全部片段」一次送出：不然面板会在只收到前几段时就以为影片只有那么长（按播放会跳回开头）
  const PRE = new Map<any, string>()
  if (name === 'timeline.json') { const l0: any[] = Array.isArray(data) ? data : (data && (data.segs || data.segments)) || []; for (const s of l0) if (s && s.t0 != null) PRE.set(s, await segFile($, proj, String(s.src ?? ''))) }
  else if (name === 'events.json' || name === 'sfx.json') { const l0: any[] = Array.isArray(data) ? data : (data && (data.sfx || data.events)) || []; for (const f of l0) if (f && f.start != null) PRE.set(f, await audioUrl($, proj, f.file, f.path, f.src, f.name, f.sfx)) }
  const col = { pk, out: [] as Ev[] }
  if (lanes.length) collectors.add(col)
  if (lanes.length && had) emit($, { type: 'reset', lanes })
  rereading = had
  try {
  if (name === 'timeline.json') {
    const list: any[] = Array.isArray(data) ? data : data.segs || data.segments || []
    const ids = segIds(list)
    for (let j = 0; j < list.length; j++) {
      const s = list[j]
      if (s == null || s.t0 == null) continue
      const t1 = Number(s.t1 ?? s.t0)
      dur = Math.max(dur, t1)
      const sp = String(s.src ?? '')   // 素材写成路径（不在「素材」资料夹里）也要有波形
      if (/[\\/]/.test(sp)) { const ap = /^([a-zA-Z]:|\/)/.test(sp) ? sp : proj + '/' + sp; void ensureWave($, ap); void ensureStrip($, ap) }
      const fp = PRE.has(s) ? PRE.get(s)! : await segFile($, proj, sp)   // 即时画面：面板直接播这个原素材
      emit($, { type: 'seg', id: ids[j]!, src: s.src ?? '', si: r2(s.src_in ?? 0), so: r2(s.src_out ?? 0), t0: r2(s.t0), t1: r2(t1), ...(fp ? { fp, url: fileUrl(fp) } : {}) }, pk + 'seg' + ids[j])
    }
    if (list.length) setStep($, 2)
  } else if (name === 'layout.json' || name === 'captions.json') {
    const caps: any[] = !capHere ? [] : Array.isArray(data) ? data : data.caps || data.captions || []
    if (data && data.dur) dur = Math.max(dur, Number(data.dur))
    for (let i = 0; i < caps.length; i++) {   // key 用原阵列索引（跳过的也算），跟套用时的 caps.forEach 对得上
      const c = caps[i]
      if (c == null) continue
      const s = Array.isArray(c) ? c[0] : c.start ?? c.s
      const e = Array.isArray(c) ? c[1] : c.end ?? c.e
      const t = Array.isArray(c) ? (c[2] || c[3] || '') : c.text ?? c.t ?? ''
      const k = Array.isArray(c) ? (c[4] || '') : c.key ?? c.k ?? ''
      if (s == null) continue
      dur = Math.max(dur, Number(e ?? s))
      const pos = !Array.isArray(c) && c.pos && typeof c.pos === 'object' ? normPos(c.pos) : null
      const font = !Array.isArray(c) && c.font ? fontRef(proj, c.font) : null
      const behind = !Array.isArray(c) && typeof c.behind === 'boolean' ? c.behind : null
      emit($, { type: 'cap', s: r2(s), e: r2(e ?? s), t: String(t), k: String(k), ...(pos ? { pos } : {}), ...(font ? { font } : {}), ...(behind != null ? { behind } : {}) }, pk + 'cap' + i)
    }
    const box: any[] = (lyHere && data && data.box) || [], setl = lyHere && !Array.isArray(data)   // setl：调色、打码、字幕位置…这些画面设定
    for (const b of box) {
      const t = Array.isArray(b) ? b[1] : b.t ?? b.start
      const label = Array.isArray(b) ? b[2] : b.label ?? b.what ?? ''
      if (t == null) continue
      emit($, { type: 'mo', s: r2(Math.max(Number(t) - 0.4, 0)), label: String(label) }, pk + 'mo' + label + t)
    }
    if (setl) emit($, { type: 'grade', g: (data && data.grade) || null }, pk + 'grade')
    if (setl) emit($, { type: 'blur', list: normBlur(data && data.blur) }, pk + 'blur')
    if (setl) {
      const kl = normKey(data && data.key)
      emit($, { type: 'key', list: kl }, pk + 'key')
      for (const k of kl) if (k && k.bg === 'media' && k.media) void bgPeople($, String(k.media))
    }
    if (setl) emit($, { type: 'capbehind', on: !!(data && data.capBehind === true) }, pk + 'capbehind')
    if (setl) emit($, { type: 'capfont', f: (data && data.capFont && fontRef(proj, data.capFont)) || null }, pk + 'capfont')
    if (setl) emit($, { type: 'cappos', p: (data && data.capPos && normPos(data.capPos)) || null }, pk + 'cappos')
    if (lyHere) emit($, { type: 'big', list: Array.isArray(data) ? [] : normBig(data && data.big) }, pk + 'big')
    if (setl) {
      const mus: any[] = data && data.music ? (Array.isArray(data.music) ? data.music : [data.music]) : []
      const out: any[] = []
      for (const m of mus) {
        if (!m) continue
        const file = typeof m === 'string' ? m : (m.file || m.path || m.src || m.name)
        const url = await audioUrl($, proj, file)
        const st = Number(m.s ?? m.start ?? 0) || 0, en = Number(m.e ?? m.end ?? (data.dur || 0)) || 0
        const vol = Number(m.vol ?? m.volume); const db = Number(m.db ?? m.gain)
        out.push({ file: String(file || ''), url, s: r2(st), e: en > st ? r2(en) : 0, off: Number(m.off ?? m.in ?? 0) || 0, vol: Number.isFinite(vol) ? vol : Number.isFinite(db) ? Math.pow(10, db / 20) : 0.25, fadeIn: Number(m.fadeIn ?? 0) || 0, fadeOut: Number(m.fadeOut ?? 0) || 0 })
      }
      emit($, { type: 'music', list: out }, pk + 'music')
      const cs = data && data.capStyle
      emit($, { type: 'capstyle', st: cs && typeof cs === 'object' ? cs : null }, pk + 'capstyle')
    }
    if (lyHere) emit($, { type: 'els', list: Array.isArray(data) ? [] : await elsWithUrl($, proj, normEls(data && data.els)) }, pk + 'els')
    if (data && data.grade) setStep($, 6)
    if (caps.length) setStep($, 3)
    if (box.length) setStep($, 4)
  } else if (name === 'events.json' || name === 'sfx.json') {
    const list: any[] = !lanes.length ? [] : Array.isArray(data) ? data : data.sfx || data.events || []
    const sk = sfKeys(pk, list)
    for (const f of list) {
      if (f == null || f.start == null) continue
      const url = PRE.has(f) ? PRE.get(f)! : await audioUrl($, proj, f.file, f.path, f.src, f.name, f.sfx)
      const vol = Number(f.vol ?? f.volume); const db = Number(f.db ?? f.gain)
      emit($, { type: 'sf', s: r2(f.start), name: String(f.name || f.sfx || '音效'), what: String(f.what || ''), ...(url ? { url } : {}), ...(Number.isFinite(vol) ? { vol } : Number.isFinite(db) ? { vol: Math.pow(10, db / 20) } : {}) }, sk.get(f))
    }
    if (list.length) setStep($, 5)
  }
  } finally { rereading = false; if (collectors.delete(col)) tablePin.set(path, col.out) }
  for (const ev of pendingAiChg.splice(0)) emit($, ev)   // 轨道换新以后再闪：AI 改了哪几样
  status($)
}

// AI 常把剪好的片放进这些资料夹（不一定放项目最上层）
const OUT_DIRS = ['成片', 'renders', 'render', 'output', 'outputs', 'out', 'export', 'exports', 'preview', 'previews', '输出', '预览', '导出']
const VID_RE = /\.(mp4|mov|m4v|webm|mkv)$/i
// 还没剪出片时先放的「原素材」：项目素材资料夹 → 剪辑表第一段 → 新剪一支交给 AI 的档
async function firstSource($: any, proj: string): Promise<string> {
  for (const sub of ['素材', 'media', 'footage', 'raw', '原素材']) {
    const L: any[] = await $.fs.list(proj + '/' + sub).catch(() => [])
    const f = L.find(it => it.kind !== 'dir' && VID_RE.test(it.name) && !it.name.startsWith('.'))
    if (f) return proj + '/' + sub + '/' + f.name
  }
  try {
    const tl = JSON.parse(String(await $.fs.read(proj + '/timeline.json')))
    const src = String((Array.isArray(tl) ? tl : tl.segs || tl.segments || [])[0]?.src || '')
    for (const c of [src, proj + '/' + src, proj + '/素材/' + src]) if (src && VID_RE.test(c) && await $.fs.stat(c).then(() => true).catch(() => false)) return c
  } catch {}
  return jobFiles.find(f => VID_RE.test(f)) || ''
}
// 找出 AI 正在剪的项目：指令里提到的资料夹、新剪一支的素材旁边新建的资料夹（有 timeline.json 的）
async function discover($: any, cmd: string) {
  const H = (await home($)).replace(/[\\/]\.longge-live$/, '')
  const cands = new Set<string>()
  for (const m of String(cmd || '').slice(0, 20000).matchAll(/"([^"]+)"|'([^']+)'|([^\s"'|;&<>()]+)/g)) {
    let x = (m[1] || m[2] || m[3] || '').replace(/^(~|\$HOME)(?=[\\/])/, H)
    if (!(x.startsWith('/') || /^[A-Za-z]:[\\/]/.test(x)) || x.length < 3) continue
    x = x.replace(/[\\/]+$/, '')
    cands.add(x); cands.add(dirOf(x)); cands.add(dirOf(dirOf(x)))
  }
  if (jobAt) for (const f of jobFiles) {
    const r = dirOf(f); cands.add(r)
    for (const it of await $.fs.list(r).catch(() => [])) if (it.kind === 'dir' && !String(it.name).startsWith('.')) cands.add(r + '/' + it.name)
  }
  let best = '', bt = 0
  for (const d of cands) {
    if (!d || projects.has(d)) continue
    const st = await $.fs.stat(d + '/timeline.json').catch(() => null)
    if (st && st.mtimeMs > bt) { bt = st.mtimeMs; best = d }
  }
  if (!best) return
  // 已经在显示一个项目：「新剪一支」之后新建的项目，或 AI 刚写好的另一支（比现在这支新、两分钟内写的）才换过去
  // AI 去翻旧项目当参考时不会跳走（旧项目的剪辑表没有刚改过）
  if (projects.size && !(jobAt && bt > jobAt)) {
    const cur = [...projects][0]
    const cst = await $.fs.stat(cur + '/timeline.json').catch(() => null)
    if (!(bt > (cst ? cst.mtimeMs : 0) && bt > pickedAt && Date.now() - bt < 120000)) return
  }
  // 别的对话正在显示这一支（剪辑表是它刚改的）：不换项目、不接手
  const busy = await otherOwner($) && await liveProj($) === best.replace(/[\\/]+$/, '')
  if (busy && projects.size) return
  await claim($, best)
  if (await okProject($, best)) { useProject(best, !busy); if (!busy) touched.add(best) }
}
// ---------- 切换影片：工作台列出最近剪过的项目，点一下换过去（像剪映首页的「草稿」） ----------
// 记在 ~/.longge-live/recent.json；再加上这些项目旁边、同一层用开通模板剪的项目
// 即时画面要知道每个片段的原素材在哪：照出片程序的找法（接上「素材」资料夹；../.longge_key/ 这种相对路径也接得上）
function joinNorm(a: string, b: string) {
  const out: string[] = []
  for (const x of (a + '/' + b).split(/[\\/]+/)) { if (x === '..') { if (out.length > 1) out.pop() } else if (x !== '.' && (x || !out.length)) out.push(x) }
  return out.join('/')
}
async function segFile($: any, proj: string, sp: string): Promise<string> {
  if (!sp) return ''
  const cands = /^([a-zA-Z]:|\/)/.test(sp) ? [sp] : [joinNorm(proj + '/素材', sp), joinNorm(proj, sp)]
  for (const c of cands) if (await $.fs.stat(c).then((x: any) => x.kind !== 'dir').catch(() => false)) return c
  return ''
}
async function recentDirs($: any): Promise<string[]> {
  try { const a = JSON.parse(String(await $.fs.read((await home($)) + '/recent.json'))); return Array.isArray(a) ? a.map(String) : [] } catch { return [] }
}
async function noteRecent($: any, d: string) {
  if (!d) return
  const a = (await recentDirs($)).filter(x => x !== d); a.unshift(d)
  await $.fs.write((await home($)) + '/recent.json', JSON.stringify(a.slice(0, 30)))
}
async function quietOk($: any, d: string) {      // 不跳提示的 okProject：只列开通模板剪的项目
  if (!gate().ok || !d) return false
  const id = String(await $.fs.read(d + MARKER).catch(() => '')).trim()
  return tplOk(id) && await $.fs.stat(d + '/timeline.json').then(() => true).catch(() => false)
}
async function projVideo($: any, d: string): Promise<{ p: string, t: number }> {
  let best = { p: '', t: 0 }
  for (const dir of [d, ...OUT_DIRS.map(x => d + '/' + x)]) {
    for (const it of await $.fs.list(dir).catch(() => [])) {
      if (it.kind === 'dir' || !VID_RE.test(it.name) || String(it.name).startsWith('.')) continue
      const st = await $.fs.stat(dir + '/' + it.name).catch(() => null)
      if (st && st.size > 2048 && st.mtimeMs > best.t) best = { p: dir + '/' + it.name, t: st.mtimeMs }
    }
  }
  if (!best.p) { const f = await firstSource($, d).catch(() => ''); if (f) best = { p: f, t: 0 } }
  return best
}
async function projThumbCached($: any, p: string, t: number): Promise<string> {
  if (!p) return ''
  const out = (await home($)) + '/thumbs/p' + hashStr(p + '|' + t) + '.jpg'
  return (await $.fs.stat(out).catch(() => null)) ? fileUrl(out) : ''
}
async function projThumb($: any, p: string, t: number): Promise<string> {
  if (!p) return ''
  const dir = (await home($)) + '/thumbs', out = dir + '/p' + hashStr(p + '|' + t) + '.jpg'
  if (await $.fs.stat(out).catch(() => null)) return fileUrl(out)
  try {
    await $.fs.write(dir + '/.keep', '')
    const r = await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', '-ss', '1', '-i', p, '-frames:v', '1', '-vf', 'scale=240:-2', out], { timeoutMs: 20000 })
    if (r.exitCode === 0 && await $.fs.stat(out).catch(() => null)) return fileUrl(out)
  } catch {}
  return ''
}
// 草稿页要列「全部」剪过的：除了最近清单和旁边的，再到常放影片的地方找两层（桌面、影片、文件、下载、剪辑…）
let scanCache: { t: number, dirs: string[] } = { t: 0, dirs: [] }
async function scanRoots($: any): Promise<string[]> {
  if (Date.now() - scanCache.t < 60000) return scanCache.dirs
  const h = (await home($)).replace(/[\\/]\.longge-live$/, '')
  const roots = ['Desktop', '桌面', 'Movies', 'Videos', 'Documents', 'Downloads', '剪辑', 'OneDrive/Desktop', 'OneDrive/桌面', 'OneDrive/Documents'].map(x => h + '/' + x)
  for (const r of await recentDirs($)) { const g = dirOf(dirOf(r)); if (g && g.length > h.length && !roots.includes(g)) roots.push(g) }   // 最近项目再上一层
  const found: string[] = []
  let budget = 900                                   // 最多看这么多个资料夹，免得卡
  const isProj = async (d: string) => !!(await $.fs.stat(d + MARKER).catch(() => null))
  for (const r of roots) {
    const L1 = (await $.fs.list(r).catch(() => [])).filter((it: any) => it.kind === 'dir' && !String(it.name).startsWith('.'))
    for (const it of L1.slice(0, 150)) {
      if (--budget < 0) break
      const d1 = r + '/' + it.name
      if (await isProj(d1)) { found.push(d1); continue }
      const L2 = (await $.fs.list(d1).catch(() => [])).filter((x: any) => x.kind === 'dir' && !String(x.name).startsWith('.'))
      for (const x of L2.slice(0, 60)) { if (--budget < 0) break; const d2 = d1 + '/' + x.name; if (await isProj(d2)) found.push(d2) }
    }
  }
  scanCache = { t: Date.now(), dirs: found }
  return found
}
async function projectList($: any, withThumbs = true) {
  const cur = [...projects][0] || ''
  const rec = await recentDirs($)
  const cands: string[] = []
  const add = (d: string) => { d = String(d || '').replace(/[\\/]+$/, ''); if (d && !cands.includes(d)) cands.push(d) }
  add(cur); rec.forEach(add)
  for (const d of [cur, ...rec.slice(0, 10)]) {          // 旁边同一层的项目（以前剪的、还没记进清单的）
    if (!d) continue
    for (const it of (await $.fs.list(dirOf(d)).catch(() => [])).filter((x: any) => x.kind === 'dir' && !String(x.name).startsWith('.')).slice(0, 200)) add(dirOf(d) + '/' + it.name)
  }
  for (const d of await scanRoots($).catch(() => [])) add(d)
  const out: any[] = []
  for (const d of cands.slice(0, 300)) {
    if (!(await quietOk($, d))) continue
    let at = 0
    for (const f of ['timeline.json', 'layout.json', 'captions.json']) { const st = await $.fs.stat(d + '/' + f).catch(() => null); if (st && st.mtimeMs > at) at = st.mtimeMs }
    const vd = await projVideo($, d)
    out.push({ dir: d, name: base(d), at: Math.max(at, vd.t), thumb: '', vp: vd.p, vt: vd.t, cur: d === cur })
  }
  out.sort((a, b) => b.at - a.at)                      // 最新改过的在最前面
  const L = out.slice(0, 60)
  for (const x of L) { x.thumb = withThumbs ? await projThumb($, x.vp, x.vt) : await projThumbCached($, x.vp, x.vt); if (!withThumbs && x.vp && !x.thumb) x.wait = true; delete x.vp; delete x.vt }   // wait：有影片，缩图还在做
  return L
}
let switching = false
async function projOp($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const send = async (extra: any = {}) => { emit($, { type: 'projects', list: await projectList($), t: Date.now(), ...extra }); await flush($) }
  if (P.projop === 'list') {                          // 先马上送一份（只用已经做好的缩图），缩图都做好再送一次
    const L0 = await projectList($, false)
    emit($, { type: 'projects', list: L0, t: Date.now() }); await flush($)
    if (L0.some(x => !x.thumb)) return send()
    return
  }
  if (P.projop !== 'switch') return
  const d = String(P.dir || '').replace(/[\\/]+$/, '')
  if (!d || switching) return
  if (projects.has(d)) return send({ ok: base(d) })
  const L = await projectList($, false)
  if (!L.some(x => x.dir === d)) { emit($, { type: 'projects', list: L, t: Date.now(), fail: '这个项目不在清单里（被移走了？）' }); await flush($); return }
  switching = true
  try {
    // 正在出草稿 / 导出：等它出完再换，免得出到一半写进另一个项目
    if (autoBusy) { emit($, { type: 'projects', list: L, t: Date.now(), wait: '正在出草稿，出完就换过去…' }); await flush($) }
    for (let k = 0; k < 1200 && autoBusy; k++) await $.clock.sleep(250)
    markQ = ''; autoNext = null; jobAt = 0         // 自己换的：AI 之后在别的项目动作，不会被拉回去
    pickedAt = Date.now()                          // 自己换回来的：刚才 AI 写过的那支不会再把你拉走
    holdN++                                        // 用计数：跟出草稿的暂停重叠时谁先放开都不会盖掉别人
    useProject(d, true)                            // 新的一份事件：轨道、预览、调色都换成这个项目的
    touched.add(d)                                 // 在这个对话的工作台自己换的：算这个对话在剪
    if (!projects.has(d)) { projects.clear(); projects.add(d) }
    autoQuick = true                               // 换过去的项目直接摆好，不重播一遍剪辑动画
    try { await rescan($).catch(() => {}) } finally { autoQuick = false; holdN-- }
    await noteRecent($, d).catch(() => {})
    emit($, { type: 'projects', list: await projectList($, false), t: Date.now(), ok: base(d) }); await flush($)   // 先说「换好了」、马上可以再换；缩图在后面慢慢做
  } finally { switching = false }
  void send().catch(() => {})
}
// 浏览器播不出来的影片（ProRes、Windows 上的 HEVC、怪格式）→ 转一份一定播得出来的 H.264 小档给面板看
const proxyBusy = new Map<string, Set<string>>()   // 正在转的档 → 等着要的种类（原素材 / 草稿 / 即时画面可能同时要同一个档）
async function makeProxy($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const src = String(P.proxy || ''), kind = P.kind === 'src' ? 'srcpreview' : P.kind === 'live' ? 'liveproxy' : 'preview'
  if (!VID_RE.test(src) && !/\.(avi|mts|mxf)$/i.test(src)) return
  const st = await $.fs.stat(src).catch(() => null)
  // 即时画面要的代理档带 kind:'live'，面板就不会把「播不出来/转档中」盖在主预览上
  const pemit = (o: any, ks: Iterable<string>) => { const a = [...ks]; if (a.some(k => k !== 'liveproxy')) emit($, { type: 'proxy', ...o }); if (a.includes('liveproxy')) emit($, { type: 'proxy', kind: 'live', ...o }) }
  if (!st) { pemit({ state: 'fail', path: src, msg: '找不到这个影片档（被移走了？）' }, [kind]); await flush($); return }
  const out = (await home($)) + '/proxy/' + hashStr(src + '|' + st.mtimeMs + '|' + st.size) + '.mp4'
  const done = (kinds: Iterable<string> = [kind]) => { for (const k of kinds) emit($, { type: k, path: src, url: fileUrl(out) + '?v=' + st.mtimeMs, name: base(src), proxy: true }); pemit({ state: 'done', path: src }, kinds) }
  if (await $.fs.stat(out).then((x: any) => x.size > 2048).catch(() => false)) { done(); await flush($); return }
  if (proxyBusy.has(out)) { proxyBusy.get(out)!.add(kind); return }   // 已经在转：转好一起通知
  const want = new Set<string>([kind]); proxyBusy.set(out, want)
  pemit({ state: 'busy', msg: '这个影片格式浏览器播不出来，正在转一份可以看的预览…' }, [kind]); await flush($)
  try {
    await $.fs.write(dirOf(out) + '/.keep', '')
    const tmp = out.replace(/\.mp4$/, '.tmp.mp4')
    const r = await runLong($, ['ffmpeg', '-v', 'error', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='trunc(min(720,iw)/2)*2':-2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp], { timeoutMs: 1800000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
    if (r.exitCode === 0) { await $.fs.rename(tmp, out); done(want) }
    else pemit({ state: 'fail', path: src, msg: '转不出可以看的预览：' + String(r.stderr || '').slice(-160) }, want)
  } finally { proxyBusy.delete(out); await flush($) }
}

// Bash 跑完以后：看看盯着的剪辑表和输出的影片有没有变
async function rescan($: any) {
  for (const proj of projects) {
    await recoverSwaps($, proj).catch(() => {})
    { const r = await findRenderer($, proj); if (JSON.stringify(r) !== JSON.stringify(autoRender)) { autoRender = r; await flush($) } }
    for (const f of ['timeline.json', 'layout.json', 'events.json', 'captions.json', 'sfx.json']) {
      const p = proj + '/' + f
      try {
        const st = await $.fs.stat(p)
        if (mtimes.get(p) !== st.mtimeMs) { mtimes.set(p, st.mtimeMs); await readTable($, p) }
      } catch {}
    }
    if (stepsOf !== proj) { stepsOf = proj; emit($, { type: 'steps', steps: await stepList($, proj) }) }   // 撤销、操作记录、「上一个颜色」：打开项目就有
    // 素材资料夹：把每个素材放进界面左上角的「素材」区
    for (const sub of ['素材', 'media', 'footage', 'raw', '原素材']) {
      try {
        const L: any[] = await $.fs.list(proj + '/' + sub)
        for (const it of L) {
          if (it.kind === 'dir' || !/\.(mp4|mov|m4v|mp3|wav|m4a|jpe?g|png)$/i.test(it.name)) continue
          const p = proj + '/' + sub + '/' + it.name
          emit($, { type: 'media', path: p, url: fileUrl(p), thumb: await thumbOf($, p), name: it.name }, 'media|' + p)
          void ensureWave($, p)
          void ensureStrip($, p)
          if (/\.(mp4|mov|m4v|jpe?g|png)$/i.test(it.name)) void bgPeople($, p)   // 先数好有没有人，挑抠像背景时就能提醒
        }
      } catch {}
    }
    try {
      let best = '', bt = 0
      // 项目根目录，加上 AI 常放成品的资料夹（renders、output、输出…）：放哪里都找得到，不会剪好了还黑着
      for (const sub of ['', ...OUT_DIRS]) {
        const dir = sub ? proj + '/' + sub : proj
        const list: any[] = await $.fs.list(dir).catch(() => [])
        for (const it of list) {
          if (it.kind === 'dir' || !/\.(mp4|mov|m4v|webm)$/i.test(it.name) || it.name.startsWith('.')) continue   // .render_tmp.mp4 这类写到一半的不算
          const p = dir + '/' + it.name
          const st = await $.fs.stat(p).catch(() => null)
          if (!st || st.size < 2048) continue
          if (st.mtimeMs > bt) { bt = st.mtimeMs; best = p }
        }
      }
      // 还没有剪好的片：先放原素材，画面不会一片黑
      if (!best && !lastVideo) {
        const src = await firstSource($, proj)
        if (src && src !== lastSrc) { lastSrc = src; emit($, { type: 'srcpreview', path: src, url: fileUrl(src), name: base(src) }) }
      }
      // 对比页用：每一版预览 / 草稿 / 导出的成片（按时间排）
      const vers: any[] = []
      const addVer = async (dir: string, kind: string) => {
        const L: any[] = await $.fs.list(dir).catch(() => [])
        for (const it of L) {
          if (it.kind === 'dir' || !/\.(mp4|mov)$/i.test(it.name) || it.name.startsWith('.')) continue
          const p = dir + '/' + it.name
          const st = await $.fs.stat(p).catch(() => null); if (!st || !st.size) continue
          vers.push({ name: it.name, path: p, url: fileUrl(p) + '?v=' + st.mtimeMs, t: st.mtimeMs, kind: kind || (/draft/i.test(it.name) ? '草稿' : '预览') })
        }
      }
      await addVer(proj, ''); await addVer(proj + '/成片', '成片')
      for (const sub of OUT_DIRS) if (sub !== '成片') await addVer(proj + '/' + sub, '')
      vers.sort((x, y) => x.t - y.t)
      emit($, { type: 'versions', list: vers }, 'versions|' + proj)
      const key = best + '@' + bt
      if (best && key !== lastVideo) {
        const first = lastVideo === ''
        lastVideo = key
        {
          emit($, { type: 'preview', path: best, url: fileUrl(best) + '?v=' + bt, name: base(best) })
          void ensureWave($, best).catch(() => {}); void ensureLoud($, best).catch(() => {})   // 音量表：成片的声音曲线 + 整体响度
          setStep($, 7)
        }
      }
    } catch {}
  }
}

// Bash 指令 → 哪个代理在做什么
function classifyBash(cmd: string): Ev | null {
  const c = cmd.toLowerCase()
  if (/scribe|elevenlabs|whisper|asr/.test(c)) return { type: 'act', ag: '转写-01', job: '语音转文字', log: '转写语音 · 逐字时间码' }
  if (/hyperframes.*render|render\.sh|finish\.sh|-crf/.test(c)) return { type: 'act', ag: '审核-01', job: '输出预览', log: '渲染预览版' }
  if (/ffmpeg[^|]*-ss/.test(c) || /cut[_a-z0-9]*\.py/.test(c)) return { type: 'act', ag: '剪辑-01', job: '切片段', log: '照剪辑表切出片段' }
  if (/mix[_a-z0-9]*\.py|loudnorm|amix/.test(c)) return { type: 'act', ag: '混音-01', job: '混音', log: '人声、音效、音乐混在一起' }
  if (/build[_a-z0-9]*\.py|layout|gsap/.test(c)) return { type: 'act', ag: '动效-01', job: '排动效', log: '排版字幕和动效' }
  if (/eq=|colorbalance|lut3d|curves/.test(c)) return { type: 'act', ag: '调色-01', job: '调色', log: '调色' }
  if (/ffprobe|ffmpeg/.test(c)) return { type: 'act', ag: '转写-01', job: '看素材', log: '读取素材规格' }
  return null
}

// ---------- 剪片过程可视化：AI 每做一步 → 面板用图示 + 白话显示（不给学员看代码） ----------
// k 是图示种类（面板自己画的图示，不用别家的商标），say 是白话，f 是相关档名
function flowOf(tool: string, e: any): { k: string; say: string; f?: string } {
  const fn = (x: string) => base(String(x || '').replace(/["']/g, ''))
  if (tool === 'Bash') {
    const c = String(e.command || ''), lc = c.toLowerCase()
    const py = c.match(/(?:python3?|node|bash|sh)\s+(?:-[a-z]\s+)*["']?([^\s"'|;&]+\.(?:py|js|mjs|sh))/i)
    if (/scribe|elevenlabs|whisper|speech.?to.?text|transcri/.test(lc)) return { k: 'mic', say: '把讲的话转成文字（每个字的时间都记下来）' }
    if (/hyperframes[^|;&]*render|render\.py|longge_draft|longge_final|render\.sh|finish\.sh/.test(lc)) return { k: 'film', say: '照剪辑表出预览影片' }
    if (/\bffprobe\b/.test(lc)) return { k: 'eye', say: '看素材的长度、尺寸、声音', f: fn((c.match(/["']([^"']+\.(mp4|mov|m4v|mp3|wav|m4a))["']/i) || [])[1] || '') }
    if (/\bffmpeg\b/.test(lc)) {
      if (/-frames:v|select=|thumbnail|tile=|\.(jpg|png)\b/.test(lc)) return { k: 'check', say: '抽几格画面出来检查' }
      if (/loudnorm|amix|volume=|afade|sidechain/.test(lc)) return { k: 'note', say: '混音：人声、音效、音乐调到刚好' }
      if (/\bass=|subtitles=|drawtext/.test(lc)) return { k: 'text', say: '把字幕放进画面' }
      if (/eq=|curves|lut3d|colorbalance|colortemperature/.test(lc)) return { k: 'palette', say: '调色' }
      if (/silencedetect|astats|volumedetect|ebur128/.test(lc)) return { k: 'wave', say: '听声音，找停顿和音量' }
      if (/-ss\b|trim=|-t\s|concat/.test(lc)) return { k: 'cut', say: '剪出要用的片段、接起来' }
      return { k: 'film', say: '处理影片' }
    }
    if (py) return { k: 'gear', say: '跑小程序帮忙做事', f: fn(py[1]!) }
    if (/\b(pip3?|brew|npm|npx|winget|choco)\b[^|;&]*\b(install|i|add)\b/.test(lc)) return { k: 'box', say: '安装需要的工具' }
    if (/\b(curl|wget)\b/.test(lc)) return { k: 'globe', say: '上网取资料或素材' }
    if (/\b(ls|find|dir|tree|du|stat|wc|grep|rg|head|tail|cat)\b/.test(lc)) return { k: 'search', say: '翻资料夹、找档案' }
    if (/\b(mkdir|cp|mv|copy|move|ln|rename)\b/.test(lc)) return { k: 'folder', say: '整理项目资料夹' }
    return { k: 'gear', say: '执行一个步骤' }
  }
  const f = String(e.file_path || e.path || '')
  if (tool === 'Read') {
    if (/\.(png|jpe?g|webp|gif)$/i.test(f)) return { k: 'check', say: '看画面检查', f: fn(f) }
    if (/\.(mp4|mov|m4v|mp3|wav|m4a)$/i.test(f)) return { k: 'eye', say: '看素材', f: fn(f) }
    if (/timeline|layout|events|captions|sfx/i.test(f) && /\.json$/i.test(f)) return { k: 'doc', say: '读剪辑表', f: fn(f) }
    if (/\.(srt|vtt|ass)$|transcript|转写|逐字/i.test(f)) return { k: 'mic', say: '读逐字稿', f: fn(f) }
    return { k: 'doc', say: '读档案', f: fn(f) }
  }
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') {
    if (/timeline\.json$/i.test(f)) return { k: 'cut', say: '排画面顺序、剪掉空白和重讲', f: fn(f) }
    if (/(layout|captions)\.json$/i.test(f)) return { k: 'text', say: '排字幕、重点字和动效', f: fn(f) }
    if (/(events|sfx)\.json$/i.test(f)) return { k: 'note', say: '放音效', f: fn(f) }
    if (/\.(srt|vtt|ass)$/i.test(f)) return { k: 'text', say: '写字幕', f: fn(f) }
    if (/\.(py|js|mjs|ts|sh)$/i.test(f)) return { k: 'gear', say: '写一个帮忙出片的小程序', f: fn(f) }
    if (/\.html?$/i.test(f)) return { k: 'spark', say: '做动画画面', f: fn(f) }
    return { k: 'pen', say: '写档案', f: fn(f) }
  }
  if (/longge-template__rules/.test(tool)) return { k: 'book', say: '向龙哥授权站取模板规则' }
  if (tool === 'Grep' || tool === 'Glob') return { k: 'search', say: '找档案' }
  if (/^Web(Fetch|Search)$/.test(tool)) return { k: 'globe', say: '上网查资料' }
  if (/^(Task|Agent)$/.test(tool)) return { k: 'team', say: '派一个小帮手去做一部分' }
  if (/Todo|update_plan/i.test(tool)) return { k: 'list', say: '整理接下来要做的事' }
  if (/AskUser/i.test(tool)) return { k: 'ask', say: '等你回答一个问题' }
  return { k: 'spark', say: '思考、准备下一步' }
}

// ---------- 标记（界面存标记时复制到剪贴板，用户在 Claude 讲话时自动带上） ----------
const MARK = '【龙哥剪辑器标记】'
let markQ = ''      // 工作台上写好、还没交给 AI 的标记（工作台直接送来，不用动学员的剪贴板）
let WIN: boolean | null = null
export async function isWin($: any) {
  if (WIN === null) {
    const m = await $.session.machine().catch(() => ({ sysname: '' }))
    WIN = /windows/i.test(m.sysname || '')
  }
  return WIN
}
async function readClipboard($: any): Promise<string> {
  try {
    const r = (await isWin($))
      ? await $.process.run(['powershell', '-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;Get-Clipboard -Raw'])
      : await $.process.run(['pbpaste'], { env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } })
    return String(r.stdout || '')
  } catch { return '' }
}

// ---------- 打开窗口：交给系统去开（不挂在 Claude 底下，所以不会跟着消失），并放一个「龙哥AI剪辑器」图标 ----------
async function openWindow($: any): Promise<string> {
  await ensureBoot($)
  const dir = await home($)
  const root = $.plugin.root
  // 画面档正被占用、换不进去：旧的那份还在就照样开（下次再换新的），只有连旧的都没有才算打不开
  let why: any = null
  try { await syncUi($); uiSynced = true } catch (err) { why = err }
  await flush($, true).catch(() => {})             // 用户在这个对话开面板：工作台换成这个对话的
  if (why && !(await ex($, dir + '/index.html'))) return '打不开窗口：工作台的画面写不进这台电脑（' + String(why).slice(0, 120) + '）。请等半分钟再打一次 /longge-live。'
  // 桌面图标、「应用程序」里的小程式都是方便用的：做不成就跳过，窗口照样开
  try {
    if (await isWin($)) {
      let icon = false
      try {
        await $.fs.write(dir + '/open_windows.ps1', '﻿' + WIN_HEAD + WIN_ICON)
        await $.process.run(['powershell', '-NoProfile', '-Command', `Copy-Item -Force '${(root + '/ui/longge.ico').replace(/'/g, "''")}' '${(dir + '/longge.ico').replace(/'/g, "''")}'`]).catch(() => {})
        const r = await $.process.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', dir + '/open_windows.ps1'])
        icon = r.exitCode === 0
        if (!icon) $.ui.log('longge-live 桌面图标没做成：' + String((r as any).stderr || r.stdout || '').slice(0, 600), { to: 'debug' })
      } catch (err) { $.ui.log('longge-live 桌面图标没做成：' + String(err), { to: 'debug' }) }
      if (icon) return '已打开「龙哥AI剪辑器」。桌面上也放了一个「龙哥AI剪辑器」图标，以后双击它就能打开。'
      const r = await $.process.run(['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', b64utf16(WIN_HEAD + WIN_OPEN)])
      if (r.exitCode !== 0) throw new Error(String((r as any).stderr || r.stdout || 'powershell 失败'))
      return '已打开「龙哥AI剪辑器」。桌面图标这次没放成，不影响使用，以后在 Claude Code 打 /longge-live 就能打开。'
    }
    const h = dir.replace(/\/\.longge-live$/, '')
    const app = h + '/Applications/龙哥AI剪辑器.app'
    const url = 'file://' + encodeURI(dir + '/index.html')
    const sh = MAC_SH.replace('__URL__', url)
    let made = false
    try {
      await $.process.run(['mkdir', '-p', app + '/Contents/MacOS', app + '/Contents/Resources'])
      await $.fs.write(app + '/Contents/Info.plist', MAC_PLIST)
      await $.fs.write(app + '/Contents/MacOS/launcher', sh)
      await $.process.run(['chmod', '+x', app + '/Contents/MacOS/launcher'])
      await $.process.run(['cp', root + '/ui/longge.icns', app + '/Contents/Resources/longge.icns']).catch(() => {})
      await $.process.run(['touch', app]).catch(() => {})
      made = (await $.process.run(['open', app])).exitCode === 0
    } catch (err) { $.ui.log('longge-live 小程式没装成：' + String(err), { to: 'debug' }) }
    if (!made) {
      const r = await $.process.run(['/bin/bash', '-c', sh])
      if (r.exitCode !== 0) throw new Error(String((r as any).stderr || r.stdout || 'open 失败'))
      return '已打开「龙哥AI剪辑器」。「应用程序」里的图标这次没装成，不影响使用，以后在 Claude Code 打 /longge-live 就能打开。'
    }
    return '已打开「龙哥AI剪辑器」。它也装进了「应用程序」资料夹（~/Applications/龙哥AI剪辑器.app），可以拖到 Dock，以后点一下就开。'
  } catch (err) {
    return '打不开窗口：' + String(err) + '\n可以直接用浏览器打开：' + dir + '/index.html'
  }
}

const MAC_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>launcher</string>
<key>CFBundleIdentifier</key><string>com.longge.editor.live</string>
<key>CFBundleName</key><string>龙哥AI剪辑器</string>
<key>CFBundleDisplayName</key><string>龙哥AI剪辑器</string>
<key>CFBundleIconFile</key><string>longge</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
`

const MAC_SH = `#!/bin/bash
# 龙哥AI剪辑器：用电脑里的 Chrome / Edge 以独立窗口打开（没有网址栏）
D="$HOME/.longge-live"
U="__URL__"
FLAGS=(--autoplay-policy=no-user-gesture-required --allow-file-access-from-files --no-first-run --no-default-browser-check --disable-features=Translate "--app=$U")
for pair in "Google Chrome:chrome" "Microsoft Edge:edge" "Brave Browser:brave"; do
  name="\${pair%%:*}"; prof="\${pair##*:}"
  for base in /Applications "$HOME/Applications"; do
    if [ -d "$base/$name.app" ]; then
      exec open -na "$base/$name.app" --args "--user-data-dir=$D/$prof" "\${FLAGS[@]}"
    fi
  done
done
exec open "$D/index.html"
`

// 龙哥AI剪辑器：用电脑里的 Chrome 或 Edge 以独立窗口打开（没有网址栏）。WIN_HEAD 找浏览器；WIN_ICON 放桌面图标、经由它打开；WIN_OPEN 是图标做不成时直接打开
const WIN_HEAD = `$ErrorActionPreference = 'Stop'
$d = Join-Path $env:USERPROFILE '.longge-live'
function AppPath($n) { foreach ($k in @('HKCU:','HKLM:')) { try { $p = (Get-ItemProperty "$k\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$n" -ErrorAction Stop).'(default)'; if ($p -and (Test-Path $p)) { return $p } } catch {} } return $null }
$exe = AppPath 'chrome.exe'; $prof = 'chrome'
if (-not $exe) { $exe = AppPath 'msedge.exe'; $prof = 'edge' }
if (-not $exe) { $e2 = Join-Path \${env:ProgramFiles(x86)} 'Microsoft\\Edge\\Application\\msedge.exe'; if (Test-Path $e2) { $exe = $e2; $prof = 'edge' } }
$url = ([System.Uri](Join-Path $d 'index.html')).AbsoluteUri
if (-not $exe) { Start-Process $url; exit 0 }
$a = "--user-data-dir=\`"$(Join-Path $d $prof)\`" --autoplay-policy=no-user-gesture-required --allow-file-access-from-files --no-first-run --no-default-browser-check --disable-features=Translate --app=\`"$url\`""
`
// 离开 Claude 去开：能经由桌面（explorer）最好；没有图标时直接叫浏览器，再不行就用预设浏览器开网页
const WIN_OPEN = `try { Start-Process -FilePath $exe -ArgumentList $a } catch { Start-Process $url }
`
const WIN_ICON = `$ws = New-Object -ComObject WScript.Shell
$desk = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desk '龙哥AI剪辑器.lnk'
# 暂存的捷径每次用新的名字：做不成时只清掉这次自己刚做的，学员别的捷径不会碰到
$mine = [guid]::NewGuid().ToString('N')
$leaf = 'longge-ai-editor-' + $mine + '.lnk'
$tmpLnk = Join-Path $desk $leaf
$seed = ''
$ico = Join-Path $d 'longge.ico'
try {
  # WScript.Shell 只认系统语言的字：英文 Windows 配中文用户名，路径会变成 ??，存不进去
  $ansi = [Text.Encoding]::Default; $all = $tmpLnk + $exe + $a + $ico
  if ($ansi.GetString($ansi.GetBytes($all)) -ceq $all) {
    # Windows 的捷径程序不认中文档名：先用英文名存，再改成中文名
    $lnk = $ws.CreateShortcut($tmpLnk)
    $lnk.TargetPath = $exe; $lnk.Arguments = $a; $lnk.WorkingDirectory = $d
    if (Test-Path -LiteralPath $ico) { $lnk.IconLocation = $ico }
    $lnk.Description = '龙哥AI剪辑器 · 实时剪辑面板'
    $lnk.Save()
  } else {
    # 先在英文路径的公用资料夹做一个空壳，搬到桌面，再用认得所有文字的 Shell.Application 填内容；填完读回来核对，不对就不要这个图标
    $seed = Join-Path $env:PUBLIC $leaf
    $s = $ws.CreateShortcut($seed); $s.TargetPath = $env:ComSpec; $s.Save()
    Move-Item -LiteralPath $seed -Destination $tmpLnk
    $dir = (New-Object -ComObject Shell.Application).NameSpace("$desk")
    $lnk = $dir.ParseName("$leaf").GetLink
    $lnk.Path = "$exe"; $lnk.Arguments = "$a"; $lnk.WorkingDirectory = "$d"
    if (Test-Path -LiteralPath $ico) { $lnk.SetIconLocation("$ico", 0) }
    $lnk.Save()
    # 参数读回来只有前 259 个字（Windows 自己截短），所以参数直接看捷径档里存的原文
    $back = $dir.ParseName("$leaf").GetLink
    $full = [BitConverter]::ToString([IO.File]::ReadAllBytes($tmpLnk)).Contains([BitConverter]::ToString([Text.Encoding]::Unicode.GetBytes($a)))
    if ($back.Path -ne $exe -or $full -ne $true) { throw 'icon text lost' }
  }
  Move-Item -Force -LiteralPath $tmpLnk -Destination $lnkPath
} catch {
  $why = $_
  foreach ($f in @($seed, $tmpLnk)) { if ($f) { try { Remove-Item -Force -LiteralPath $f -ErrorAction Stop } catch { } } }
  throw $why
}
# 经由 Windows 桌面（explorer）去开，窗口就不会跟着 Claude 一起被关掉
Start-Process explorer.exe -ArgumentList "\`"$lnkPath\`""
`


// ---------- 文件网址：Mac「/Users/…」和 Windows「C:\Users\…」都转成浏览器认得的 file:/// ----------
function fileUrl(p: string) {
  let x = p.replace(/\\/g, '/')
  const drive = /^[A-Za-z]:\//.test(x)
  const enc = x.split('/').map((seg, i) => (drive && i === 0) ? seg : encodeURIComponent(seg)).join('/')
  return drive ? 'file:///' + enc : 'file://' + enc
}
function hashStr(s: string) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36) }

// 真实声音波形：用 ffmpeg 从原素材抽「每 20 毫秒的音量」（原素材只有人声，没有音乐音效，停顿最准）
// 存成 ~/.longge-live/waves/<编号>.js，面板照剪辑表对上时间线；同一个档（路径+修改时间+大小）只算一次
const waveBusy = new Set<string>()
// 同时最多 2 个波形 / 缩图条在算（一支片切成上百段都用同一个素材时，不会一口气开几百个 ffmpeg 把电脑卡死）
let mediaRun = 0
const mediaQ: (() => void)[] = []
async function mediaSlot() { if (mediaRun < 2) { mediaRun++; return } await new Promise<void>(r => mediaQ.push(r)) }
function mediaFree() { const f = mediaQ.shift(); if (f) f(); else mediaRun-- }
const mediaPend = new Set<string>(), mediaAgain = new Set<string>()
// 同一个档正在查 / 算：别的呼叫不再另开，只记「算完再看一次」（档案中途换新版也会重算，没换就直接通知面板）
async function mediaOnce(k: string, job: () => Promise<void>) {
  if (mediaPend.has(k)) { mediaAgain.add(k); return }
  mediaPend.add(k)
  try { do { mediaAgain.delete(k); await job() } while (mediaAgain.has(k)) } finally { mediaPend.delete(k) }
}
async function ensureWave($: any, p: string) {
  if (!/\.(mp4|mov|m4v|mkv|avi|webm|mp3|wav|m4a|aac)$/i.test(p)) return
  return mediaOnce('w|' + p, () => waveJob($, p))
}
async function waveJob($: any, p: string) {
  const st = await $.fs.stat(p).catch(() => null)
  if (!st) return
  const id = hashStr(p + '|' + st.mtimeMs + '|' + st.size)
  const dir = (await home($)) + '/waves', js = dir + '/' + id + '.js'
  const done = () => emit($, { type: 'wave', name: base(p), path: p, url: fileUrl(js) }, 'wave|' + p)
  if (waveBusy.has(id)) return   // 正在算：等它写完自己会通知面板（不然面板会读到写一半的档）
  if (await $.fs.stat(js).catch(() => null)) { done(); return }
  waveBusy.add(id)
  await mediaSlot()
  try {
    const raw = dir + '/' + id + '.raw'
    await $.fs.write(dir + '/.keep', '')
    const r = await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', '-i', p, '-map', '0:a:0', '-af', 'aformat=channel_layouts=mono,aeval=abs(val(0)),aresample=50', '-f', 's16le', '-acodec', 'pcm_s16le', raw], { timeoutMs: 300000 })
    if (r.exitCode !== 0) return
    const b = await $.fs.read(raw, { as: 'bytes' })
    const wtxt = `window.__WAVE&&window.__WAVE(${JSON.stringify(base(p))},{rate:50,b64:${JSON.stringify(b.base64)}});`
    // 先写暂存档再换过去：档案出现时一定是完整的
    try { await $.fs.write(js + '.tmp', wtxt); await $.fs.rename(js + '.tmp', js) } catch { await $.fs.write(js, wtxt) }
    try { await $.fs.remove(raw) } catch {}
    done(); await flush($)
  } catch {} finally { waveBusy.delete(id); mediaFree() }
}

// 音量表：用 ffmpeg 的 ebur128（广播 / 平台用的响度标准）量整支预览的「整体响度 LUFS」和「最高峰」，面板告诉新手声音大小合不合适
const loudDone = new Map<string, number>()
async function ensureLoud($: any, p: string) {
  const st = await $.fs.stat(p).catch(() => null)
  if (!st) return
  const k = p + '|' + st.mtimeMs + '|' + st.size
  if (loudDone.has(k)) { const x = loudDone.get(k)!; if (x > -900) emit($, { type: 'loud', name: base(p), path: p, lufs: x, tp: loudPk.get(k) ?? -99 }, 'loud|' + p); return }
  loudDone.set(k, -999)   // 算的中间不重复算
  const r = await $.process.run([mediaCommand('ffmpeg'), '-hide_banner', '-nostats', '-i', p, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { timeoutMs: 300000 })
  const t = String(r.stderr || '') + String(r.stdout || '')
  const I = [...t.matchAll(/\bI:\s*(-?[\d.]+|-inf)\s*LUFS/g)].pop(), P = [...t.matchAll(/Peak:\s*(-?[\d.]+|-inf)\s*dBFS/g)].pop()
  if (r.exitCode !== 0 || !I) { loudDone.delete(k); return }
  const lufs = I[1] === '-inf' ? -70 : Number(I[1]), tp = !P || P[1] === '-inf' ? -99 : Number(P[1])
  loudDone.set(k, lufs); loudPk.set(k, tp)
  emit($, { type: 'loud', name: base(p), path: p, lufs, tp }, 'loud|' + p); await flush($)
}
const loudPk = new Map<string, number>()

// 时间轴缩图条：像剪映一样，视频轨上看得到每一段的画面。每个素材抽一条横向长图（约每秒一格，最多 300 格），
// 存成 ~/.longge-live/strips/<编号>.jpg + .json，面板照每一段的「源时间」挑格子贴上；同一个档只算一次
const stripBusy = new Set<string>()
async function ensureStrip($: any, p: string) {
  if (!/\.(mp4|mov|m4v|mkv|avi|webm)$/i.test(p)) return
  return mediaOnce('s|' + p, () => stripJob($, p))
}
async function stripJob($: any, p: string) {
  const st = await $.fs.stat(p).catch(() => null)
  if (!st) return
  const id = hashStr('strip|' + p + '|' + st.mtimeMs + '|' + st.size)
  const dir = (await home($)) + '/strips', jpg = dir + '/' + id + '.jpg', meta = dir + '/' + id + '.json'
  const done = (m: any) => emit($, { type: 'strip', name: base(p), path: p, url: fileUrl(jpg), ...m }, 'strip|' + p)
  if (stripBusy.has(id)) return
  try { const m = JSON.parse(await $.fs.read(meta)); if (m && m.n && await $.fs.stat(jpg).catch(() => null)) { done(m); return } } catch {}
  stripBusy.add(id)
  await mediaSlot()
  try {
    await $.fs.write(dir + '/.keep', '')
    const pr = await $.process.run([mediaCommand('ffprobe'), '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p], { timeoutMs: 30000 })
    const d = parseFloat(String(pr.stdout || '').trim())
    if (!(d > 0)) return
    const step = Math.max(1, d / 300), n = Math.ceil(d / step) + 1
    // 长素材只解关键帧（快十几倍）；短的逐帧解，格子更准
    const r = await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', ...(d > 180 ? ['-skip_frame', 'nokey'] : []), '-i', p, '-an', '-vf', `fps=1/${step},scale=-2:80,tile=${n}x1`, '-frames:v', '1', '-q:v', '5', jpg + '.tmp.jpg'], { timeoutMs: 600000 })
    if (r.exitCode !== 0) return
    const wr = await $.process.run([mediaCommand('ffprobe'), '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', jpg + '.tmp.jpg'], { timeoutMs: 30000 })
    const [W = 0, H = 0] = String(wr.stdout || '').trim().split(',').map(Number)
    if (!(W > 0 && H > 0)) return
    const m = { n, step: +step.toFixed(4), fw: W / n, h: H }
    try { await $.fs.rename(jpg + '.tmp.jpg', jpg) } catch { return }
    await $.fs.write(meta, JSON.stringify(m))
    done(m); await flush($)
  } catch {} finally { stripBusy.delete(id); mediaFree() }
}

// 用 ffmpeg 截一张缩图（Windows 浏览器播不了手机的 HEVC，缩图一定看得到）；没有 ffmpeg 就算了
async function thumbOf($: any, p: string): Promise<string> {
  if (!/\.(mp4|mov|m4v|mkv|avi|webm)$/i.test(p)) return ''
  const dir = (await home($)) + '/thumbs'
  const st = await $.fs.stat(p).catch(() => null)   // 档名带改动时间和大小：同名换成新影片会重截缩图
  const out = dir + '/' + hashStr(st ? p + '|' + st.mtimeMs + '|' + st.size : p) + '.jpg'
  if (await $.fs.stat(out).catch(() => null)) return fileUrl(out)
  try {
    await $.fs.write(dir + '/.keep', '')
    const r = await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', '-ss', '1', '-i', p, '-frames:v', '1', '-vf', 'scale=360:-2', out])
    if (r.exitCode === 0 && await $.fs.stat(out).catch(() => null)) return fileUrl(out)
  } catch {}
  return ''
}


// ---------- 一键改：界面按「⚡ 一键改」→ 标记放进剪贴板 → 这里看到 → 直接送进 Claude 开始改 ----------
const GO = '【龙哥剪辑器·一键改】'
let watching = false
export function b64utf16(str: string) {
  const bytes: number[] = []
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); bytes.push(c & 255, c >> 8) }
  const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += T.charAt((n >> 18) & 63) + T.charAt((n >> 12) & 63) + (i + 1 < bytes.length ? T.charAt((n >> 6) & 63) : '=') + (i + 2 < bytes.length ? T.charAt(n & 63) : '=')
  }
  return out
}
const PS_WATCH = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
$go=[string]::new([char[]](0x3010,0x9F99,0x54E5,0x526A,0x8F91,0x5668,0x00B7,0x4E00,0x952E,0x6539,0x3011))
$p=''
while($true){
  try { $c = Get-Clipboard -Raw } catch { $c = '' }
  if ($c -ne $null -and $c -ne $p) { $p = $c; if ($c.Contains($go)) { [Console]::Out.Write($c + [char]3); [Console]::Out.Flush() } }
  Start-Sleep -Milliseconds 700
}`
const SH_WATCH = `p=""; while true; do c="$(pbpaste 2>/dev/null)"; if [ "$c" != "$p" ]; then p="$c"; case "$c" in *"${GO}"*) printf '%s\\003' "$c";; esac; fi; sleep 0.7; done`

function startWatcher($: any) {
  if (watching) return
  watching = true
  void (async () => {
    try {
      const win = await isWin($)
      const argv = win ? ['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', b64utf16(PS_WATCH)] : ['/bin/bash', '-c', SH_WATCH]
      const ch = $.process.spawn({ argv, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } })
      let buf = ''
      for await (const piece of ch as any) {
        if (!piece || typeof piece.text !== 'string' || (piece.stream && piece.stream !== 'stdout')) continue   // 只读 stdout：PowerShell 会往 stderr 写「#< CLIXML」，混进来就读不到 PORT（Windows 连不上）
        buf += piece.text
        let i: number
        while ((i = buf.indexOf('\u0003')) >= 0) { const msg = buf.slice(0, i); buf = buf.slice(i + 1); await onGo($, msg).catch(() => {}) }
      }
    } catch (err) {
      $.ui.log('longge-live 一键改监听停了：' + String(err), { to: 'debug' })
    } finally { watching = false }
  })()
}

async function onGo($: any, clip: string) {
  const at = clip.indexOf(GO)
  if (at < 0) return
  const m = clip.slice(at).match(/编号\s*([A-Za-z0-9]+)\s*·\s*(\d+)/)
  if (!m) return
  const nonce = String(m[1]), ts = Number(m[2])
  if (!ts || Math.abs(Date.now() - ts) > 3 * 60 * 1000) return          // 太旧的不送（例如重开电脑后剪贴板还留着）
  // 开着好几个对话时：只有工作台现在连着的那个对话（live.js 的 bridge）才送，修改不会送进别的对话
  // 那个对话已经关掉（心跳停了）才由这里接手送出；自己的旧端口（连线程序重启中）也算自己
  // 不要马上放弃：最多等 12 秒，每 1.5 秒重判一次（主人刚关掉、或自己刚重启好）
  let waited = false
  for (let w = 0; ; w++) {
    let owner = 0, lsid = ''
    try {
      const lt = String(await $.fs.read((await home($)) + '/live.js'))
      const mo = lt.match(/"bridge":(\d+)/); owner = mo ? Number(mo[1]) : 0
      const ms = lt.match(/"sid":"([^"]*)"/); lsid = ms && ms[1] ? ms[1] : ''
    } catch {}
    // owner=0 不一定是自己在重启：也可能是新对话刚接手、端口还没好就先写了 bridge:0
    // 所以 owner=0 时只有「live.js 最后是自己写的」才算自己（ownLive，且 live.js 里的 sid 是自己的）
    // 不是自己写的：等新主人写好端口再由它送；12 秒还等不到就交给面板 9 秒时的「请自己贴上」提示
    // owner 有端口时照旧：是自己就送；别人的端口要看它心跳还在不在（自己重启中的旧端口 otherOwner 认得是自己）
    const mine0 = ownLive && lsid === sid
    // 注意不能用「hb.js 不是别人的」来判断：旧主人 A 的 hb.js 还是自己的心跳，会以为是自己而送进 A
    // 旧主人真的关掉了：心跳循环会接手、把 live.js 写成自己的端口，下一轮就会 break
    if (owner ? !(owner !== bridgePort && await otherOwner($)) : mine0) break
    if (w >= 8) return                                                  // 等到最后还是别的对话在用：由它送
    waited = true; await $.clock.sleep(1500)
  }
  if (waited && Date.now() - ts > 8000) return   // 等太久：面板 9 秒时已经请学员自己贴上，这里再送会送两次
  const doneFile = (await home($)) + '/go_done.txt'
  const done = String(await $.fs.read(doneFile).catch(() => ''))
  if (done.split('\n').includes(nonce)) return
  await $.fs.write(doneFile, (done.split('\n').slice(-50).join('\n') + '\n' + nonce).trim())
  const mi = clip.indexOf(MARK)
  if (mi < 0) return
  const text = clip.slice(mi).trim()
  const ids = [...text.matchAll(/^#(\d+) /gm)].map(x => Number(x[1]))
  const eids = [...text.matchAll(/^E(\d+) /gm)].map(x => Number(x[1]))
  await $.fs.write((await home($)) + '/marks_sent.txt', text)
  markQ = ''
  emit($, { type: 'marks_sent', ids, eids })
  status($, `一键改：${ids.length + eids.length} 个修改交给 AI`)
  await $.prompt.submit({ text, asUser: true })
}

const RULE = `【龙哥AI剪辑器 · 实时面板】这台电脑开着「龙哥AI剪辑器」面板，它读项目资料夹里的剪辑表来显示剪辑过程。剪片时请一直维护这些文件（秒为单位，时间是成片时间）：
- timeline.json：[{"id":"S1","src":"素材名","src_in":0,"src_out":3.2,"t0":0,"t1":3.2}, …] 成片的每个片段
- layout.json：{"caps":[{"s":0,"e":2.5,"t":"字幕文字","k":"重点字"}], "box":[{"t":1.2,"label":"动效名"}], "dur":成片总长, "grade":{…,"ff":"ffmpeg 滤镜"}}。grade 是用户在面板「调色」拖出来的（由插件写，你不要改、不要删）：出片程序有 grade.ff 时，要在画面拼好之后、上字幕和动效之前加上这串滤镜（只调画面，不动字幕颜色），程序里要用 L.get('grade') 或 layout['grade'] 这类写法读（或在程序里加一行注释 LONGGE_GRADE_OK）；没处理的话插件会在出片后对整支片补套，连字幕也会被调到。字幕位置也是用户在面板画面上拖的（由插件写，你不要改、不要删）：layout.capPos={"x":0.5,"y":0.75,"s":1} 是全部字幕的位置，某一句可以有自己的 caps[i].pos（同样格式，优先用它）；x、y 是字幕中心在画面宽、高的比例，s 是字大小的倍数（1 = 原本大小）。出片程序要照这个位置和大小出字幕（例如 ASS 用 \\an5\\pos(x*宽,y*高) 和字号×s），程序里要出现 capPos 这个字；没有 capPos 也没有 pos 时照模板原本的位置。字体也是用户在面板选的：layout.capFont={"name":"字体名","file":"字体/档名.ttf"} 是全部字幕的字体，某一句可以有 caps[i].font（同样格式，优先用它）；字体档在项目的「字体」资料夹，出片程序要用这个字体名出字幕（ASS 的 Fontname 或 \\fn字体名，ffmpeg 的 ass 滤镜加 fontsdir=字体），程序里要出现 capFont 这个字。layout.capBehind / caps[i].behind 是「字在人后」，由插件在出片后自己做（会暂时拿掉字幕再出一版纯画面、算人像盖回去，存在 .longge_behind），你不要改、不要删，出片程序也不用处理；这几句出字时要把墙压暗，只压字的四周、往外慢慢淡到没有，不要整个画面一起压（压到的地方，人的边差一点点都看得出来）。layout.blur=[{"s":开始,"e":结束,"x":0.1,"y":0.2,"w":0.3,"h":0.1,"mode":"blur 或 mosaic"}] 是用户在面板画面上拉的打码框（x、y、w、h 是画面比例），由插件写、插件在出片后自己套上，你不要改、不要删，出片程序也不用处理。layout.key=[{"s":开始,"e":结束,"bg":"blur / color / media","color":"#色码","media":"素材路径"}] 是用户在面板按的「抠像换背景」（不用绿幕），由插件写、插件在出片前自己把那几段素材抠好换背景，你不要改、不要删，出片程序也不用处理；出片程序读素材时要照 timeline 的 src 找档（src 可能是绝对路径或 ../.longge_key/ 开头的相对路径，用 os.path.join 之类接上「素材」资料夹就好），不要只认得档名
- 画面元素一律做成可以移动的图层（像剪映）：字卡、贴纸、标题、大字、图片、留言框、动画特效……凡是叠在画面上的东西，都在 layout.json 的 els 记一笔 {"id":"E1","kind":"字卡/贴纸/标题/大字/图片/特效","label":"名字","t0":出现,"t1":消失,"x":0.5,"y":0.3,"w":宽,"h":高,"s":1,"r":0,"png":"元素/E1.png","anim":"pop/fade/slide/none"}，x、y 是元素中心在画面宽、高的比例，w、h 是 s=1 时占画面宽、高的比例，s 是大小倍数，r 是旋转角度。出片程序要把每个元素各画成一张透明 PNG 存到 png 那个位置（画面原尺寸比例，只裁元素本身），再照 x、y、w×s、h×s、r 叠到画面上（ffmpeg overlay，用 enable 控制 t0–t1，进场动画照 anim），程序里要出现 els 这个字；hide 是 true 的不要画。用户会在面板画面上直接拖、缩放、转、删、复制这些图层（复制出来的那组 png 跟原本同一张），按「一键修改」后插件改 els 再叫出片程序重出，所以位置、大小、角度一定要照 els 来，不要写死在程序里。元素的动画在 PNG 里只放一张定格样子（面板拖的时候看），真正的动画由出片程序照 anim 做
- 背景音乐和字幕样式也写进 layout.json，工作台的「即时画面」才播得出、画得像：layout.music=[{"file":"音乐/歌名.mp3","s":开始,"e":结束,"vol":0.2,"off":从歌的第几秒开始}]（音量 0–1；出片程序也照这个混音）；layout.capStyle={"fill":"#FFFFFF","stroke":"#000000","strokeW":0.06,"key":"#F5C451","bg":"","font":"字体名","size":1,"weight":800} 照你用的模板字幕样式填（fill 字色、stroke 描边色、strokeW 描边粗细占字高、key 重点字颜色、bg 字幕底色，没有就空字串）。events.json 每个音效可以加 "file":"音效/档名.mp3" 和 "vol"，即时画面会照这个播
- events.json：[{"start":1.2,"name":"音效名","what":"用在哪里"}]
- 用到的素材放在项目的「素材」子资料夹（可用捷径，不要动原档）
- 每出一版预览，存成项目根目录的 .mp4（例如 preview_v1.mp4、preview_v2.mp4），一律用 H.264（libx264）加 -pix_fmt yuv420p（10 位元的影片有的电脑播不出来）。手机拍的高亮度素材（HDR / 10 位元）不能只改成 yuv420p，那样脸会发灰：先照模板规则里「先转成普通颜色」那一步处理好，再出片
- 项目根目录要有一个「照剪辑表出片」的程序：render.py（或 longge.json 写 {"render":["指令","参数"]}），只读上面三个剪辑表就能出预览；读写档案一律指定 UTF-8（Windows 不指定会读坏中文）。环境变量 LONGGE_OUT 有值时，输出到那个档名、不加版本号（Windows 上换档 os.replace 要重试几次，例如 5 次、每次隔 0.3 秒，因为面板可能正在播旧档）；LONGGE_DRAFT=1 时用低画质快速出（草稿）；LONGGE_FINAL=1 时用完整画质出成片（面板的「导出」键会用，原尺寸、高画质）。面板上简单的改动（字幕时间/文字/重点字、删除、剪短、切开、改顺序、音效移动）会由插件照这个程序自动改好出草稿，不经过你；剪辑表里像 S3b_2 这样带 _2 的片段，是用户在面板上把同一段素材切开的后半段，照常处理。项目里的 .longge_history 资料夹是自动改的备份（给撤销用），不要删
收到以【龙哥剪辑器标记】开头的讯息时，那是用户在面板上拉播放头停下来写的修改意见（# 编号），以及他直接在轨道上拖动、拉长短、改字、删除的调整（E 编号）：逐条照改（讯息里只剩需要判断的改动，例如换素材要挑哪一段、新增动效怎么做；简单的改动插件已经自动改好），改完更新上面的剪辑表并出新一版预览，最后用一两句话说明每个编号改了什么。`

// ================= 本机小通道 + 停手自动改：简单的改动不经过 AI，插件自己改剪辑表、出草稿 =================
let bridgePort = 0, bridging = false, bridgeRestarts = 0, bridgeTry = 0
let restartAt = 0  // 连线程序重启开始的时间：之后才被别的对话改成它的 live.js，是趁重启接手的
let prevAt = 0
let prevPort = 0   // 连线程序断掉前的端口：重启后换了端口，hb.js 里还是自己旧端口的心跳，不能当成别人在用
// ---------- 心跳：工作台用的是哪个对话的连线、那个对话还在不在 ----------
// 写进 live.js 的那个对话每 3 秒写一次 hb.js；它被关掉（心跳停了）→ 还开着的对话接手，工作台不会卡在断掉的连线上
let beating = false
async function beat($: any) {
  if (!bridgePort) return
  const busy = autoBusy || jyBusy || busyRef.size > 0   // 正在出草稿 / 导出 / 剪映：别的对话开工时不要抢
  await $.fs.write((await home($)) + '/hb.js', `window.__LGHB&&window.__LGHB(${bridgePort},${Date.now()});${busy ? '/*busy*/' : ''}`).catch(() => {})
}
function startBeat($: any) {
  if (beating) return
  beating = true
  void (async () => {
    try {
      for (;;) {
        await $.clock.sleep(3000)
        // 连线程序重开 5 次都失败就停了（例如对话关掉那段时间）：对话回来后每 20 秒再开一次，工作台才接得回来
        if (booted && !bridgePort && !bridging && Date.now() - bridgeTry > 20000) { bridgeTry = Date.now(); startBridge($) }
        if (!booted || !bridgePort) continue
        const hd = await home($)
        let owner = 0
        try { const m = String(await $.fs.read(hd + '/live.js')).match(/"bridge":(\d+)/); owner = m ? Number(m[1]) : 0 } catch {}
        if (owner === bridgePort) { await beat($); continue }
        ownLive = false                                                  // live.js 现在不是自己的
        let hp = 0, ha = 0
        try { const m = String(await $.fs.read(hd + '/hb.js')).match(/\((\d+),(\d+)\)/); if (m) { hp = Number(m[1]); ha = Number(m[2]) } } catch {}
        if (owner && hp === owner && Date.now() - ha < 10000) continue   // 别的对话的连线还活着：不抢
        if (owner && hp === bridgePort) {                                // live.js 10 秒内刚被别的对话换走、心跳还是自己的：新主人刚接手，等它写心跳
          const st = await $.fs.stat(hd + '/live.js').catch(() => null)
          if (st && Date.now() - st.mtimeMs < 10000) continue
        }
        if (!owner) {                                                    // owner=0 而 live.js 5 秒内刚改过：有新对话正在接手（端口还没好），不抢
          const st = await $.fs.stat(hd + '/live.js').catch(() => null)
          if (st && Date.now() - st.mtimeMs < 5000) continue
        }
        uiSynced = false                                                 // 接手：工作台网页也换成这个对话插件的版本
        await flush($, true)                                             // 那个对话关掉了：换成这个对话的连线
      }
    } catch (err) {
      $.ui.log('longge-live 心跳停了：' + String(err), { to: 'debug' })
    } finally { beating = false }
  })()
}
let autoRender: string[] | null = null      // 目前项目的出片指令（render.py 或 longge.json 的 render）
const BRIDGE_PL = String.raw`use strict; use IO::Socket::INET; use IO::Select; $| = 1;
my $s; my $port = 0;
for my $p (47816 .. 47835) { $s = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $p, Listen => 16, ReuseAddr => 1, Proto => 'tcp'); if ($s) { $port = $p; last } }
die "no port\n" unless $s;
print "PORT $port\x03"; $SIG{CHLD} = 'IGNORE';
# 每 2 秒看一次：开它的程序（Claude）不在了就自己结束，不留着占端口
my $ls = IO::Select->new($s); my $pp = getppid();
while (1) {
  unless ($ls->can_read(2)) { exit 0 if getppid() != $pp; next }
  my $c = $s->accept or next;
  my $pid = fork(); if (!defined $pid || $pid) { close $c if $pid; next if $pid; }
  binmode $c; my $head = ''; my $ch; my $sel = IO::Select->new($c);
  while (index($head, "\r\n\r\n") < 0) { last unless $sel->can_read(2); my $n = sysread($c, $ch, 1); last unless $n; $head .= $ch; last if length($head) > 65536 }
  if ($head eq '') { close $c; exit 0 if defined $pid; next }
  my ($len) = $head =~ /content-length:\s*(\d+)/i; $len ||= 0; my $body = '';
  while (length($body) < $len) { last unless $sel->can_read(2); my $n = sysread($c, my $buf, $len - length($body)); last unless $n; $body .= $buf }
  # GET /f?k=钥匙&p=档案路径：把影片 / 图 / 字体传给面板（Safari 不准网页直接读电脑里的档，会黑屏）；支援 Range，影片才能拖进度
  if ($head =~ /^GET \/f\?(\S*)/) {
    $SIG{PIPE} = 'IGNORE';
    my %q; for my $kv (split /&/, $1) { my ($k, $v) = split /=/, $kv, 2; $v = '' unless defined $v; $v =~ tr/+/ /; $v =~ s/%([0-9A-Fa-f]{2})/chr(hex $1)/ge; $q{$k} = $v }
    my %ty = (mp4 => 'video/mp4', m4v => 'video/mp4', mov => 'video/quicktime', webm => 'video/webm', mkv => 'video/x-matroska', mp3 => 'audio/mpeg', wav => 'audio/wav', m4a => 'audio/mp4', aac => 'audio/aac', jpg => 'image/jpeg', jpeg => 'image/jpeg', png => 'image/png', ttf => 'font/ttf', otf => 'font/otf', woff => 'font/woff', woff2 => 'font/woff2');
    my $f = defined $q{p} ? $q{p} : ''; my ($ext) = $f =~ /\.([A-Za-z0-9]+)$/; $ext = lc(defined $ext ? $ext : '');
    my $key = $ENV{LONGGE_BKEY} || '';
    my $fh;
    unless ($key ne '' && defined $q{k} && $q{k} eq $key && $ty{$ext} && $f =~ m{^/} && $f !~ m{(^|/)\.\.(/|$)} && -f $f && open($fh, '<:raw', $f)) {
      print $c "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"; close $c; exit 0 if defined $pid; next;
    }
    my $size = -s $f; my ($a, $b, $part) = (0, $size - 1, 0);
    if ($head =~ /\nrange:\s*bytes=(\d*)-(\d*)/i) { $part = 1; if ($1 ne '') { $a = $1; $b = $2 ne '' ? $2 : $size - 1 } else { $a = $size - ($2 || 0) } $b = $size - 1 if $b > $size - 1; $a = 0 if $a < 0 }
    if ($a > $b) { print $c "HTTP/1.1 416 Range Not Satisfiable\r\nAccess-Control-Allow-Origin: *\r\nContent-Range: bytes */$size\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"; close $c; exit 0 if defined $pid; next }
    my $n = $b - $a + 1;
    print $c ($part ? "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes $a-$b/$size\r\n" : "HTTP/1.1 200 OK\r\n") . "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nContent-Type: $ty{$ext}\r\nContent-Length: $n\r\nConnection: close\r\n\r\n";
    if ($head !~ /^HEAD/) { seek($fh, $a, 0); while ($n > 0) { my $r = sysread($fh, my $buf, $n > 262144 ? 262144 : $n); last unless $r; my $off = 0; while ($off < $r) { my $w = syswrite($c, $buf, $r - $off, $off); last unless $w; $off += $w } last if $off < $r; $n -= $r } }
    close $fh; close $c; exit 0 if defined $pid; next;
  }
  if ($head =~ /^POST \/edits/) { $body =~ s/\x03//g; print "EDITS $body\x03" }
  my $out = $head =~ /^GET \/ping/ ? 'longge' : 'ok';
  print $c "HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Private-Network: true\r\nContent-Type: text/plain\r\nContent-Length: " . length($out) . "\r\nConnection: close\r\n\r\n$out";
  close $c; exit 0 if defined $pid;
}`
const BRIDGE_PS = String.raw`$ErrorActionPreference='Stop'
$o=[Console]::OpenStandardOutput()
function W($t){ $b=[Text.Encoding]::UTF8.GetBytes($t); $o.Write($b,0,$b.Length); $o.Flush() }
$l=$null; $port=0
foreach($p in 47816..47835){ try{ $t=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,$p); $t.Start(); $l=$t; $port=$p; break }catch{} }
if(-not $l){ exit 1 }
W ("PORT $port"+[char]3)
$TR=[bool]$env:LONGGE_TRACE
function T($m){ if($TR){ [Console]::Error.WriteLine('T '+$m) } }
$CRLF=[Environment]::NewLine   # 注意：PowerShell 变数不分大小写，不能叫 $N（会和读取字数的 $n 撞成同一个）
$lat=[Text.Encoding]::GetEncoding(28591)
$cl=New-Object Collections.ArrayList
# 每 2 秒看一次：开它的程序（Claude）不在了就自己结束，不留着占端口
$pp=0; try{ $pp=(Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId }catch{}
$chk=[DateTime]::Now
while($true){
  if($pp -and ([DateTime]::Now-$chk).TotalSeconds -gt 2){ $chk=[DateTime]::Now; if(-not (Get-Process -Id $pp -ErrorAction SilentlyContinue)){ exit 0 } }
  try{ while($l.Pending()){ $c=$l.AcceptTcpClient(); $c.SendTimeout=3000; $c.ReceiveTimeout=3000; T 'accept'; [void]$cl.Add(@{c=$c; b=(New-Object Collections.Generic.List[byte]); t=[DateTime]::Now}) } }catch{}
  foreach($x in @($cl)){
    $done=$false
    try{
      $c=$x.c; $s=$c.GetStream()
      while($s.DataAvailable){ $buf=New-Object byte[] 65536; $n=$s.Read($buf,0,$buf.Length); if($n -le 0){ break }; $x.b.AddRange([byte[]]($buf[0..($n-1)])) }
      $arr=$x.b.ToArray(); $i=-1; for($k=3; $k -lt $arr.Length; $k++){ if($arr[$k-3] -eq 13 -and $arr[$k-2] -eq 10 -and $arr[$k-1] -eq 13 -and $arr[$k] -eq 10){ $i=$k-3; break } }; if($arr.Length -gt 0 -and -not $x.seen){ $x.seen=$true; T ('got '+$arr.Length+' hdrEnd '+$i+' first '+(($arr[0..([Math]::Min(11,$arr.Length-1))]) -join ',')) }
      if($i -ge 0){
        $hdr=$lat.GetString($arr,0,$i); $len=0; if($hdr -match '(?i)content-length:\s*(\d+)'){ $len=[int]$matches[1] }
        if($arr.Length -ge $i+4+$len -and $hdr -match '^(GET|HEAD) /f\?(\S*)'){
          # GET /f?k=钥匙&p=档案路径：把影片 / 图传给面板（人像预览、示波器要读像素，直接读本机档会被浏览器锁住）；支援 Range。
          # 一次最多回 1MB（影片会自己接着要下一段），小通道才不会被一个大档卡住；
          # 写入 3 秒没送出（浏览器暂停读）会丢例外 → 下面 catch 关掉这条连线，迴圈照常跑
          $fHead=($matches[1] -eq 'HEAD'); $fq=@{}
          foreach($kv in $matches[2].Split('&')){ $kp=$kv.Split('=',2); $kval=''; if($kp.Length -gt 1){ $kval=$kp[1].Replace('+',' ') }; try{ $fq[$kp[0]]=[Uri]::UnescapeDataString($kval) }catch{} }
          $fty=@{mp4='video/mp4';m4v='video/mp4';mov='video/quicktime';webm='video/webm';mkv='video/x-matroska';mp3='audio/mpeg';wav='audio/wav';m4a='audio/mp4';aac='audio/aac';jpg='image/jpeg';jpeg='image/jpeg';png='image/png';ttf='font/ttf';otf='font/otf'}
          $fp=[string]$fq['p']; $fext=''; if($fp -match '\.([A-Za-z0-9]+)$'){ $fext=$matches[1].ToLower() }
          $fkey=[string]$env:LONGGE_BKEY
          $fok=($fkey -ne '' -and $fq['k'] -ceq $fkey -and $fty.ContainsKey($fext) -and $fp -match '^[A-Za-z]:[\\/]' -and $fp -notmatch '(^|[\\/])\.\.([\\/]|$)' -and [IO.File]::Exists($fp))
          if(-not $fok){
            $rb=[Text.Encoding]::ASCII.GetBytes("HTTP/1.1 404 Not Found"+$CRLF+"Access-Control-Allow-Origin: *"+$CRLF+"Content-Length: 0"+$CRLF+"Connection: close"+$CRLF+$CRLF); $s.Write($rb,0,$rb.Length)
          } else {
            $fs2=[IO.File]::Open($fp,'Open','Read',[IO.FileShare]'ReadWrite,Delete')   # 带 Delete：面板开着时出片程序照样能换档
            try{
              [long]$fsz=$fs2.Length; [long]$fa=0; [long]$fb=$fsz-1; $fpart=$false
              if($hdr -match '(?i)\nrange:\s*bytes=(\d*)-(\d*)'){ $fpart=$true; if($matches[1] -ne ''){ $fa=[long]$matches[1]; if($matches[2] -ne ''){ $fb=[long]$matches[2] } } else { $fa=$fsz-[long]('0'+$matches[2]) }; if($fb -gt $fsz-1){ $fb=$fsz-1 }; if($fa -lt 0){ $fa=0 }; if($fb -gt $fa+1048575){ $fb=$fa+1048575 } }
              if($fa -gt $fb){
                $rb=[Text.Encoding]::ASCII.GetBytes("HTTP/1.1 416 Range Not Satisfiable"+$CRLF+"Access-Control-Allow-Origin: *"+$CRLF+"Content-Range: bytes */"+$fsz+$CRLF+"Content-Length: 0"+$CRLF+"Connection: close"+$CRLF+$CRLF); $s.Write($rb,0,$rb.Length)
              } else {
                [long]$fn=$fb-$fa+1
                $fh=$(if($fpart){ "HTTP/1.1 206 Partial Content"+$CRLF+"Content-Range: bytes "+$fa+"-"+$fb+"/"+$fsz+$CRLF } else { "HTTP/1.1 200 OK"+$CRLF })
                $fh+="Access-Control-Allow-Origin: *"+$CRLF+"Access-Control-Allow-Private-Network: true"+$CRLF+"Accept-Ranges: bytes"+$CRLF+"Cache-Control: no-store"+$CRLF+"Content-Type: "+$fty[$fext]+$CRLF+"Content-Length: "+$fn+$CRLF+"Connection: close"+$CRLF+$CRLF
                $rb=[Text.Encoding]::ASCII.GetBytes($fh); $s.Write($rb,0,$rb.Length)
                if(-not $fHead){ [void]$fs2.Seek($fa,'Begin'); $fbuf=New-Object byte[] 262144; while($fn -gt 0){ $fr=$fs2.Read($fbuf,0,[int][Math]::Min([long]$fbuf.Length,$fn)); if($fr -le 0){ break }; $s.Write($fbuf,0,$fr); $fn-=$fr } }
              }
            } finally { $fs2.Close() }
          }
          $s.Flush(); try{ $c.Client.Shutdown([Net.Sockets.SocketShutdown]::Send) }catch{}
          $done=$true; T 'answered file'
        } elseif($arr.Length -ge $i+4+$len){
          if($hdr -match '^POST /edits'){ $txt=[Text.Encoding]::UTF8.GetString($arr,$i+4,$len).Replace([string][char]3,''); W ("EDITS "+$txt+[char]3) }
          $ans='ok'; if($hdr -match '^GET /ping'){ $ans='longge' }
          $resp="HTTP/1.1 200 OK"+$CRLF+"Access-Control-Allow-Origin: *"+$CRLF+"Access-Control-Allow-Private-Network: true"+$CRLF+"Content-Type: text/plain"+$CRLF+"Content-Length: "+$ans.Length+$CRLF+"Connection: close"+$CRLF+$CRLF+$ans
          $rb=[Text.Encoding]::ASCII.GetBytes($resp); $s.Write($rb,0,$rb.Length); $s.Flush(); try{ $c.Client.Shutdown([Net.Sockets.SocketShutdown]::Send) }catch{}
          $done=$true; T ('answered '+$ans)
        }
      }
      if(-not $done -and ([DateTime]::Now-$x.t).TotalSeconds -gt 10){ $done=$true; T 'idle timeout' }
    }catch{ $done=$true; [Console]::Error.WriteLine('bridge: '+$_.Exception.Message) }
    if($done){ try{ $x.c.Close() }catch{}; $cl.Remove($x) }
  }
  Start-Sleep -Milliseconds 15
}`

// ================= 新剪一支：工作台里加素材 → 选模板（日常口播再选主色）→ 按开始，交给 AI 去剪 =================
// 本机钥匙：只写进 live.js（只有这台电脑打开的工作台读得到），网页乱打本机小通道也送不进指令
const BKEY = Array.from({ length: 24 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('')
const MEDIA_RE = /\.(mp4|mov|m4v|mkv|avi|webm|mts|mxf|mp3|wav|m4a|aac)$/i
const COLORS: Record<string, string> = { '深绿': '#1FD65F', '金': '#FFC23A', '冰蓝': '#3FC8FF', '红': '#FF3B3B', '橙': '#FF8A1F', '粉': '#FF5FA8', '紫': '#A66BFF' }
async function pickFiles($: any): Promise<string[]> {
  const win = await isWin($)
  const argv = win
    ? ['powershell', '-NoProfile', '-STA', '-EncodedCommand', b64utf16(String.raw`[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$f=New-Object System.Windows.Forms.Form; $f.TopMost=$true
$d=New-Object System.Windows.Forms.OpenFileDialog; $d.Multiselect=$true; $d.Title='选要剪的素材（可以一次选多个）'
$d.Filter='影片或录音|*.mp4;*.mov;*.m4v;*.mkv;*.avi;*.webm;*.mts;*.mxf;*.mp3;*.wav;*.m4a;*.aac|全部档案|*.*'
if($d.ShowDialog($f) -eq 'OK'){ $d.FileNames -join [char]10 }`)]
    : ['osascript', '-e', 'activate', '-e', 'set fs to choose file with prompt "选要剪的素材（可以一次选多个）" of type {"public.movie", "public.audio"} with multiple selections allowed', '-e', 'set o to ""', '-e', 'repeat with f in fs', '-e', 'set o to o & POSIX path of f & linefeed', '-e', 'end repeat', '-e', 'o']
  const r = await $.process.run(argv, { timeoutMs: 600000, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } }).catch(() => ({ stdout: '' }))
  return String(r.stdout || '').split(/\r?\n/).map(x => x.trim()).filter(x => x && MEDIA_RE.test(x))
}
// 拖进工作台的档案：浏览器不给路径，照「档名 + 大小」在常用资料夹里找出原档（不复制、不搬动）
async function locateFiles($: any, want: { name: string; size: number }[]): Promise<{ name: string; path: string }[]> {
  const h = (await home($)).replace(/[\\/]\.longge-live$/, '')
  const left = new Map(want.filter(w => w && MEDIA_RE.test(String(w.name)) && !/[\\/]/.test(String(w.name))).map(w => [String(w.name) + '|' + Number(w.size), String(w.name)]))
  const found: { name: string; path: string }[] = []
  const hit = async (p: string) => {
    const nm = base(p); const st = await $.fs.stat(p).catch(() => null); const k = nm + '|' + (st ? st.size : -1)
    if (st && left.has(k)) { found.push({ name: nm, path: p }); left.delete(k) }
  }
  // Mac：先用 Spotlight 按档名找（快，整台电脑含外接硬碟）
  if (!(await isWin($))) {
    for (const nm of [...new Set(left.values())]) {
      const r = await $.process.run(['mdfind', '-name', nm], { timeoutMs: 15000 }).catch(() => ({ stdout: '' }))
      for (const p of String(r.stdout || '').split('\n').map(x => x.trim()).filter(x => base(x) === nm)) { if (!left.size) break; await hit(p) }
    }
  }
  // 再一层一层找常用资料夹（先浅后深，Windows 也适用）
  const SKIP = /^(\.|node_modules$|Library$|AppData$|\$)/
  let q = ['Desktop', 'Downloads', 'Movies', 'Videos', 'Documents', 'Pictures', '剪辑', 'OneDrive'].map(x => h + '/' + x)
  let budget = 30000
  for (let depth = 0; depth <= 5 && q.length && left.size && budget > 0; depth++) {
    const nextQ: string[] = []
    for (const d of q) {
      if (!left.size || budget <= 0) break
      let ls: any[] = []
      try { ls = await $.fs.list(d) } catch { continue }
      for (const f of ls) {
        if (--budget <= 0 || !left.size) break
        const nm = String(f.name); if (SKIP.test(nm)) continue
        const p = d + '/' + nm
        if (MEDIA_RE.test(nm)) { if ([...left.values()].includes(nm)) await hit(p) }
        else if (!/\.[a-z0-9]{1,5}$/i.test(nm)) nextQ.push(p)
      }
    }
    q = nextQ
  }
  return found
}
async function newJob($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const seq = Number(P.seq) || 0
  try {
    if (P.pick) { emit($, { type: 'picked', seq, files: (await pickFiles($)).map(p => ({ name: base(p), path: p })) }); return }
    if (P.locate) {
      const want = Array.isArray(P.files) ? P.files.slice(0, 30) : []
      const got = await locateFiles($, want)
      emit($, { type: 'picked', seq, files: got, miss: want.length - got.length }); return
    }
    // start：再检查一次档案真的在、模板真的有开通，才交给 AI
    const files: string[] = []
    for (const f of (Array.isArray(P.files) ? P.files : []).slice(0, 30)) {
      const p = String(f || '')
      if (MEDIA_RE.test(p) && await $.fs.stat(p).then(() => true).catch(() => false)) files.push(p)
    }
    const open = gate().templates, auto = P.template === 'auto' && open.length > 1   // 「让 AI 看片决定」：不指定模板，看完再定
    const tpl = auto ? { id: 'auto', name: '让 AI 看片决定' } : open.find(t => t.id === String(P.template || ''))
    if (!files.length) { emit($, { type: 'started', seq, ok: false, msg: '找不到素材档案（被移走了？）' }); return }
    if (!tpl) { emit($, { type: 'started', seq, ok: false, msg: '这个模板没有开通' }); return }
    const color = tpl.id === 'daily-talk' && COLORS[String(P.color || '')] ? String(P.color) : ''
    const LANGS = ['中文', '马来文', '英文', '混着讲']
    const lang = tpl.id === 'malay-qa' && LANGS.includes(String(P.lang || '')) ? String(P.lang) : ''
    const level = tpl.id === 'longge-shortvideo' && ['简单', '标准', '精修'].includes(String(P.level || '')) ? String(P.level) : ''
    const clean = (x: any, n: number) => String(x || '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, n).trim()
    const fx = (Array.isArray(P.fx) ? P.fx : []).slice(0, 15).map((x: any) => clean(x, 20)).filter(Boolean)
    const fxNote = clean(P.fxNote, 300)
    const note = String(P.note || '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, 300).trim()
    const text = `【龙哥AI剪辑器 · 新剪一支】${auto ? '剪这支片。用户没有选剪法，请你先看片再决定。' : `请用「${tpl.name}」模板（代号 ${tpl.id}）剪这支片。`}\n素材（原档只读，不要改动）：\n${files.map(p => '- ' + p).join('\n')}\n` +
      (color ? `主色：${color}（${COLORS[color]}）——用户已经在工作台选好，不用再问。\n` : '') +
      (lang ? `讲话语言：${lang}——用户已经在工作台选好。\n` : '') +
      (level ? `做到哪一档：${level}——用户已经在工作台选好，照模板里这一档的做法剪。\n` : '') +
      (fx.length ? `用户指定要用的特效：${fx.join('、')}（其他地方照模板帮他配）。\n` : '') +
      (fxNote ? `用户想自己加的特效：${fxNote}（照他的描述做；做不到或会违反模板的硬规则时，先跟他讲清楚再改做法）。\n` : '') +
      (note ? `用户补充：${note}\n` : '') +
      (auto
        ? `先用 mcp__longge-template__workbench 看片：open → import → look，照它说的填看片卡、定剪法。上面的补充里有说到风格、关键词或参考片，就照他的（look 加 --want）。只能从已开通的里面挑：${open.map(t => `${t.name}（${t.id}）`).join('、')}。定好以后用一句话告诉用户打算怎样剪，不用等他回答，再用 mcp__longge-template__rules 取那个模板的规则，在素材旁边建一个项目资料夹开始剪，工作台会跟着显示。看不了片就说明原因，请用户自己选一个模板。`
        : `先用 mcp__longge-template__rules 取这个模板的规则，在素材旁边建一个项目资料夹开始剪，工作台会跟着显示。`)
    emit($, { type: 'started', seq, ok: true, msg: '已交给 AI，开始剪', tpl: tpl.name, n: files.length })
    jobFiles = files; jobAt = Date.now()
    { const v0 = files.find(f => VID_RE.test(f)); if (v0) { lastSrc = v0; emit($, { type: 'srcpreview', path: v0, url: fileUrl(v0), name: base(v0) }) } }   // 一按开始剪就先看到原素材
    status($, `新剪一支：${tpl.name} · ${files.length} 个素材`)
    await flush($)
    await $.prompt.submit({ text, asUser: true })
  } finally { await flush($) }
}

// ================= 用 ChatGPT（桌面版 Codex）生成图：封面、证明卡背景、补画面、小图标 =================
// 用的是这台电脑 ChatGPT App 里已登录的 Codex（算在用户自己的 ChatGPT 订阅额度里）。
// 界面先给用户看「会送给 ChatGPT 的话」，用户按确认才会送到这里。
const GEN_KINDS: Record<string, { name: string; spec: string }> = {
  cover: { name: '封面', spec: '竖版 9:16（1080×1920）短视频封面。上方三分之一留干净的位置给标题，画面里不要出现任何文字、字母或水印。' },
  card: { name: '证明卡背景', spec: '竖版 9:16（1080×1920）背景图，暗色、干净、有一点质感，中间留大片空位放截图或数字。不要出现文字。' },
  broll: { name: '补画面', spec: '竖版 9:16（1080×1920）写实照片风格的画面，像真的拍出来的，不要出现文字。' },
  icon: { name: '小图标', spec: '1:1 正方形的简单图示，纯色背景、线条清楚、一眼看得懂，不要出现文字。' },
}
let genBusy = false
async function findCodex($: any): Promise<string[] | null> {
  const win = await isWin($)
  const h = (await home($)).replace(/[\\/]\.longge-live$/, '')
  const cands = win
    ? [h + '/AppData/Local/Programs/ChatGPT/resources/codex-cli/bin/codex.exe', h + '/AppData/Local/OpenAI/Codex/bin/codex.exe']
    : ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', h + '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex']
  for (const c of cands) if (await $.fs.stat(c).then(() => true).catch(() => false)) return [c]
  const r = await $.process.run(win ? ['where', 'codex'] : ['/bin/sh', '-lc', 'command -v codex'], { timeoutMs: 8000 }).catch(() => ({ exitCode: 1, stdout: '' }))
  const ls = String(r.stdout || '').split(/\r?\n/).map((x: string) => x.trim()).filter(Boolean)
  if (r.exitCode !== 0 || !ls.length) return null
  if (!win) return [ls[0]!]
  // where 会列出好几个（codex、codex.cmd、codex.ps1…）：先挑 .exe，再挑 .cmd/.bat（npm 装的要经过 cmd 才能跑），都没有就当没装
  const exe = ls.find((x: string) => /\.exe$/i.test(x)); if (exe) return [exe]
  const cb = ls.find((x: string) => /\.(cmd|bat)$/i.test(x))
  return cb ? ['cmd', '/c', cb] : null
}
function genPrompt(kind: string, desc: string) {
  const k = (GEN_KINDS[kind] || GEN_KINDS.broll)!
  return `请用你的图片生成功能画一张图。不要写程序、不要改任何档案，画好一张就结束，最后只回答「好了」。 用途：短视频的${k.name}。 规格：${k.spec} 内容：${desc}`   // 一行，Windows 经过 cmd 也不会断
}
async function genImage($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const seq = Number(P.seq) || 0
  const fail = async (msg: string) => { emit($, { type: 'gen', state: 'fail', seq, msg }); await flush($) }
  const desc = String(P.desc || '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, 500).trim()
  const kind = GEN_KINDS[String(P.kind)] ? String(P.kind) : 'broll'
  if (!desc) return fail('先写要画什么')
  if (genBusy) return fail('上一张还在画，等它好了再按')
  const codex = await findCodex($)
  if (!codex) return fail('这台电脑找不到 ChatGPT 的 Codex：先装 ChatGPT 桌面 App 并登录，再按一次')
  genBusy = true
  try {
    emit($, { type: 'gen', state: 'run', seq, msg: 'ChatGPT 画图中（大约 30 秒到 2 分钟）' }); await flush($)
    const h = (await home($)).replace(/[\\/]\.longge-live$/, '')
    const imgRoot = h + '/.codex/generated_images'
    const t0 = Date.now()
    const work = (await home($)) + '/gen'
    await $.fs.write(work + '/.keep', '')
    const r = await $.process.run([...codex, 'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-C', work, genPrompt(kind, desc)], { timeoutMs: 300000 })
      .catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) }))
    // 找这次新画出来的图（Codex 存在 ~/.codex/generated_images/<对话>/exec-*.png）
    let best = '', bestT = 0
    // 先照 Codex 自己的输出找这次那张图的位置（同时在用 Codex 做别的事也不会拿错）
    const said = [...String(r.stdout || '').replace(/\\\\/g, '/').matchAll(/[^"\s]*generated_images\/[^"\s\\]+\.(?:png|jpe?g|webp)/gi)].map(m => m[0])
    for (const p of said.reverse()) { const st = await $.fs.stat(p).catch(() => null); if (st && st.mtimeMs > t0) { best = p; bestT = Infinity; break } }
    let dirs: any[] = []
    try { dirs = await $.fs.list(imgRoot) } catch {}
    for (const d of (best || r.exitCode !== 0 ? [] : dirs)) {
      let fs: any[] = []
      try { fs = await $.fs.list(imgRoot + '/' + d.name) } catch { continue }
      for (const f of fs) {
        if (!/\.(png|jpe?g|webp)$/i.test(String(f.name))) continue
        const p = imgRoot + '/' + d.name + '/' + f.name
        const st = await $.fs.stat(p).catch(() => null)
        if (st && st.mtimeMs > t0 && st.mtimeMs > bestT) { best = p; bestT = st.mtimeMs }
      }
    }
    if (!best) {
      const why = String(r.stderr || r.stdout || '').trim().split('\n').slice(-2).join(' ').slice(0, 160)
      return fail(r.exitCode !== 0 ? 'ChatGPT 没画成功：' + (why || '可能还没登录 ChatGPT 或额度用完') : 'ChatGPT 这次没有画出图，换个说法再试一次')
    }
    // 放进项目的「素材」资料夹（没有项目就放工作台资料夹），档名带日期，不盖旧的
    const proj = [...projects][0]
    const dest0 = proj ? proj + '/素材' : (await home($)) + '/AI图'
    const d = new Date(), pad = (n: number) => String(n).padStart(2, '0')
    const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const ext = '.png'
    let name = '', k = 1
    for (; k < 200; k++) { name = `AI${GEN_KINDS[kind]!.name}_${day}_${k}${ext}`; if (!(await $.fs.stat(dest0 + '/' + name).then(() => true).catch(() => false))) break }
    const cp = await isWin($)
      ? await $.process.run(['powershell', '-NoProfile', '-Command', `New-Item -ItemType Directory -Force -Path $env:D | Out-Null; Copy-Item -LiteralPath $env:S -Destination (Join-Path $env:D $env:N)`], { env: { S: best, D: dest0, N: name }, timeoutMs: 20000 }).catch(() => ({ exitCode: 1 }))
      : await $.process.run(['/bin/sh', '-c', 'mkdir -p "$D" && cp "$S" "$D/$N"'], { env: { S: best, D: dest0, N: name }, timeoutMs: 20000 }).catch(() => ({ exitCode: 1 }))
    if (cp.exitCode !== 0) return fail('图画好了，但放不进素材资料夹：' + best)
    const path = dest0 + '/' + name
    // 放大成影片用的尺寸：竖版 1080×1920、小图标 1024×1024（比例不对就从中间裁），放大失败就留原图
    const [W, H] = kind === 'icon' ? [1024, 1024] : [1080, 1920]
    let size = ''
    const up = await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', '-i', best, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H}`, '-frames:v', '1', path], { timeoutMs: 60000 }).catch(() => ({ exitCode: 1 }))
    if (up.exitCode === 0) size = `${W}×${H}`
    emit($, { type: 'gen', state: 'done', seq, path, url: fileUrl(path), name, size, kind: GEN_KINDS[kind]!.name, msg: '图画好了，放进素材' })
    status($, `ChatGPT 画好一张${GEN_KINDS[kind]!.name}：${name}`)
    await rescan($).catch(() => {})
  } catch (err) {
    await fail('画图出错：' + String(err).slice(0, 160))
  } finally { genBusy = false; await flush($) }
}

function startBridge($: any) {
  if (bridging) return
  bridging = true
  void (async () => {
    try {
      const win = await isWin($)
      const argv = win ? ['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', b64utf16(BRIDGE_PS)] : ['/usr/bin/perl', '-e', BRIDGE_PL]
      const ch = $.process.spawn({ argv, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LONGGE_BKEY: BKEY } })
      let buf = ''
      for await (const piece of ch as any) {
        if (!piece || typeof piece.text !== 'string' || (piece.stream && piece.stream !== 'stdout')) continue   // 只读 stdout：PowerShell 会往 stderr 写「#< CLIXML」，混进来就读不到 PORT（Windows 连不上）
        buf += piece.text
        let i: number
        while ((i = buf.indexOf('\u0003')) >= 0) {
          const msg = buf.slice(0, i); buf = buf.slice(i + 1)
          if (msg.startsWith('PORT ')) {
            bridgePort = Number(msg.slice(5)) || 0
            if (bridgePort) bridgeRestarts = 0                           // 连上了：之后再断还能自动重开
            // 重启后端口变了：hb.js 是自己旧端口的心跳 → 直接接手写出去（不然 live.js 卡在已断的端口约 10 秒）
            let mine = false
            if (prevPort && prevPort !== bridgePort) { try { const m = String(await $.fs.read((await home($)) + '/hb.js')).match(/\((\d+),(\d+)\)/); mine = !!m && Number(m[1]) === prevPort && Number(m[2]) <= prevAt && Date.now() - prevAt < 60000 } catch {} }
            // 重启期间别的对话看到 bridge:0 接手了：live.js 是重启开始之后才改成它的 → 拿回来
            // 只看 1 分钟内的重启（finally 只在重启前是主人时才记 restartAt）
            if (!mine && restartAt && Date.now() - restartAt < 60000) {
              try {
                const hd = await home($), mo = String(await $.fs.read(hd + '/live.js')).match(/"bridge":(\d+)/), o = mo ? Number(mo[1]) : 0
                const st = await $.fs.stat(hd + '/live.js').catch(() => null)
                mine = !!o && o !== bridgePort && !!st && st.mtimeMs >= restartAt
              } catch {}
            }
            prevPort = 0; restartAt = 0
            await flush($, mine)
          }
          else if (msg.startsWith('EDITS ')) void onEdits($, msg.slice(6))
        }
      }
    } catch (err) {
      $.ui.log('longge-live 本机小通道停了：' + String(err), { to: 'debug' })
    } finally { bridging = false; if (bridgePort) { prevPort = bridgePort; prevAt = Date.now(); restartAt = ownLive ? Date.now() : 0 } bridgePort = 0 }
    // 小通道意外停了：等一下自动重开（最多 5 次）
    if (bridgeRestarts < 5) { bridgeRestarts++; try { await $.clock.sleep(1500); await flush($); startBridge($) } catch {} }
  })()
}

// Claude Code 的 process.run 最多只能等 10 分钟（超过会直接拒绝、程序根本没跑）。
// 出成片、字在人后、抠像、打码可能更久 → 超过 10 分钟的改用 spawn 自己等，自己计时。
// Windows 上「python」叫不起来（没装、或只有商店的假 python）才值得改用 py 再试：一下子就失败、也没有 Python 的错误讯息。
// 跑了很久（超时）或 Python 真的跑起来出错，用 py 重跑只会再等一次、再错一次
// 改用 py 重跑后：py 本身叫不起来（没有 py 启动器）就保留第一次 python 的结果，免得「缺套件」被说成「没装 Python」
function pyKeep(r1: any, r2: any) { const t = String((r2 && r2.stderr) || '') + String((r2 && r2.stdout) || ''); return r2 && r2.exitCode !== 0 && (r2.exitCode === 9009 || /ENOENT|is not recognized|不是内部或外部命令|Python was not found/i.test(t)) ? r1 : r2 }
function noPython(r: any, ms: number) { const t = String(r.stderr || '') + String(r.stdout || ''); return ms < 30000 && (!/Traceback \(most recent call last\)/.test(t) || /ModuleNotFoundError|ImportError|No module named/.test(t)) }   // 找不到 python，或这个 python 缺套件（另一个 py 可能装了）才改用 py
// 出片 / 导出 / 草稿失败的讯息改成学员看得懂的话；原文写进 debug log 给 AI 查
function friendly(msg: any, $: any) {
  const raw = String(msg ?? '').trim()
  try { if (raw) $.ui.log('longge-live 出片失败原文：' + raw.slice(-3000), { to: 'debug' }) } catch {}
  const t = raw.replace(/^(\s*Error:\s*)+/i, '').trim()
  if (/LONGGE_OUT/.test(t)) return '出片程序没有出档：回到 Claude 对话请 AI 检查 render.py'
  if (/超过 \d+ 分钟还没出完/.test(t) && !/Traceback/.test(t)) return t.replace(/^.*?(超过 \d+ 分钟还没出完[^\n]*).*$/s, '$1')
  if (/ModuleNotFoundError|No module named/.test(t)) { const m = (t.match(/No module named '?([\w.]+)/) || [])[1] || ''; return '出片程序少了 Python 套件' + (m ? ' ' + m : '') + '：回到 Claude 对话说『帮我装好出片程序要的 Python 套件』' }
  if (!/Traceback/.test(t) && /spawn \S+ ENOENT|ENOENT|is not recognized as|不是内部或外部命令|Python was not found|exit(?: code)? 9009/i.test(t)) return '这台电脑找不到 Python（或 ffmpeg）：回到 Claude 对话说『帮我装好 Python 和 ffmpeg』'
  const last = (t.split(/\r?\n/).map(x => x.trim()).filter(Boolean).pop() || '').replace(/^(\w*(Error|Exception):\s*)+/i, '').slice(0, 120)
  return '出片程序出错了：在左边「龙哥的指令」打『出片失败，帮我看看』' + (/[\u4e00-\u9fff]/.test(last) ? '（' + last + '）' : '')   // 程序的英文错误（KeyError…）学员看不懂：只写进纪录给 AI 查
}
// 两个 Claude 对话开同一个项目：出片时在项目里放 .longge_busy（谁 + 时间，每 15 秒更新，出完删掉），另一个对话套用 / 出片前看到就先等
const ME = 'P' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
const busyRef = new Map<string, { n: number, g: number }>()
let busyG = 0
function busyMark($: any, proj: string): () => void {
  if (!proj) return () => {}
  const f = proj + '/.longge_busy'
  let o = busyRef.get(proj)
  if (!o) {
    const g = ++busyG, on = () => busyRef.get(proj)?.g === g
    o = { n: 0, g }; busyRef.set(proj, o)
    void (async () => {
      try { while (on()) { await $.fs.write(f, JSON.stringify({ sid: ME, at: Date.now() })).catch(() => {}); for (let k = 0; k < 15 && on(); k++) await $.clock.sleep(1000) } } catch {}
      if (!busyRef.has(proj)) await $.fs.remove(f).catch(() => {})   // 中途又有人开始出片（新的一轮）就留着给它更新
    })()
  }
  o.n++
  let done = false
  return () => { if (done) return; done = true; const x = busyRef.get(proj); if (x && --x.n <= 0) busyRef.delete(proj) }
}
// 别的对话（不是自己）15 秒内更新过 .longge_busy：等它出完；它 40 秒没更新（被关掉了）就不等
async function waitOther($: any, proj: string, say: (m: string) => void) {
  if (!proj || busyRef.has(proj)) return   // 自己已经在出这个项目（外层套用时标过）：不等，免得两边互等
  const f = proj + '/.longge_busy', t0 = Date.now()
  let told = false, lastSay = 0, bad = 0
  for (;;) {
    let j: any = null, txt: any = null
    try { txt = await $.fs.read(f) } catch { return }   // 没有档：没人在出片
    try { j = JSON.parse(String(txt)) } catch { if (++bad > 5) return; await $.clock.sleep(300); continue }   // 刚好读到对方写到一半：再读一次
    bad = 0
    if (!j || j.sid === ME) return
    if (Date.now() - Number(j.at || 0) > 40000 || Date.now() - t0 > 7200000) return   // 对方每 15 秒更新一次；40 秒没更新＝它被关掉了
    if (!told || Date.now() - lastSay > 15000) { told = true; lastSay = Date.now(); say('另一个 Claude 对话正在出片，等它好了再接着做…') }   // 每 15 秒报一次，面板才不会当成中断
    await $.clock.sleep(1000)
  }
}
async function runLong($: any, argv: string[], init: any = {}): Promise<any> {
  if (argv.length) argv = [mediaCommand(argv[0]!), ...argv.slice(1)]
  init = await rendererEnv($, init).catch(() => init)
  const { tell, ...plain } = init; init = plain   // tell：程序一边做一边说的话，一段一段交出去
  const ms = Math.round(Number(init.timeoutMs) || 30000)
  if (ms <= 600000) return $.process.run(argv, { ...init, timeoutMs: Math.max(1, Math.min(600000, ms)) })
  const { timeoutMs, stdin, ...rest } = init
  const it = $.process.spawn({ argv, ...rest, ...(stdin != null ? { input: stdin } : {}) })[Symbol.asyncIterator]()
  let out = '', err = '', code = -1, done = false, late = false
  void (async () => { await $.clock.sleep(ms); if (!done) { late = true; try { await it.return() } catch {} } })()
  try {
    for (;;) {
      const r = await it.next()
      if (r.done) { code = r.value && r.value.code != null ? Number(r.value.code) : -1; break }
      const t = String((r.value && r.value.text) || '')
      if (r.value && r.value.stream === 'stderr') { if (err.length < 4e6) err += t } else { if (out.length < 4e6) out += t; if (tell) tell(t) }
    }
  } catch (e) { if (!late) throw e } finally { done = true }
  if (late) throw new Error('超过 ' + Math.round(ms / 60000) + ' 分钟还没出完，停掉了')
  return { exitCode: code, stdout: out, stderr: err }
}

async function findRenderer($: any, proj: string): Promise<string[] | null> {
  try {
    const cfg = JSON.parse(String(await $.fs.read(proj + '/longge.json')))
    if (Array.isArray(cfg.render) && cfg.render.length) return cfg.render.map(String)
  } catch {}
  const has = await $.fs.stat(proj + '/render.py').then(() => true).catch(() => false)
  if (has) return (await isWin($)) ? ['python', 'render.py'] : ['python3', 'render.py']
  return null
}

let autoBusy = false, autoNext: string | null = null, autoNextSeq = 0, autoNextTick = false
async function onEdits($: any, raw: string) {
  if (/^\s*\{\s*"(start|say|go|marks)"/.test(raw) && raw.includes(BKEY)) fromPanel = true
  if (/^\s*\{\s*"(pick|locate|start)"/.test(raw)) return newJob($, raw)
  if (/^\s*\{\s*"gen"/.test(raw)) return genImage($, raw)
  if (/^\s*\{\s*"(say|stop)"/.test(raw)) return aiControl($, raw)
  if (/^\s*\{\s*"(go|marks)"/.test(raw)) {   // 「交给 AI 改」和写好的标记：工作台直接送来，不经过剪贴板
    let P: any = {}
    try { P = JSON.parse(raw) } catch { return }
    if (P.key !== BKEY || !gate().ok) return
    if (P.go) return onGo($, String(P.go).slice(0, 60000))
    markQ = String(P.marks || '').slice(0, 60000); return
  }
  if (/^\s*\{\s*"lib"/.test(raw)) return library($, raw)
  if (/^\s*\{\s*"(motion|card)"/.test(raw)) return makeClip($, raw)
  if (/^\s*\{\s*"vision"/.test(raw)) return visionOp($, raw)
  if (/^\s*\{\s*"proxy"/.test(raw)) return makeProxy($, raw)
  if (/^\s*\{\s*"projop"/.test(raw)) return projOp($, raw)
  // 打开导出档、剪映、导出、撤销、自动改：一定要带面板的钥匙（bk），免得别的网页偷偷改学员的项目或叫它出片
  let bk = '', sq0 = 0
  try { const q = JSON.parse(raw); bk = String(q.bk || ''); sq0 = Number(q.seq) || 0 } catch {}
  if (bk !== BKEY) {
    if (!bk && sq0) { emit($, { type: 'auto', state: 'fail', final: true, seq: sq0, msg: '工作台是旧版画面：请关掉工作台重新打开，再改一次' }); await flush($) }
    return
  }
  if (/^\s*\{\s*"open"/.test(raw)) return openExported($, raw)
  if (/^\s*\{\s*"jianying"/.test(raw)) {
    let jo = ''; try { jo = String(JSON.parse(raw).jianying) } catch {}
    if (jo === 'open') return jianyingExport($, raw)
    // 剪映草稿也读剪辑表：跟草稿 / 导出用同一把锁，排在正在出的后面，免得读到出片中途暂改的剪辑表
    for (let k = 0; autoBusy; k++) { if (k % 50 === 0) { emit($, { type: 'jianying', seq: sq0, state: 'run', msg: '等草稿/成片出完再做剪映草稿…' }); await flush($) } await $.clock.sleep(300) }
    autoBusy = true
    let unb = () => {}
    try {
      const pj = [...projects][0] || ''
      await waitOther($, pj, m => { emit($, { type: 'jianying', seq: sq0, state: 'run', msg: m }); void flush($) })
      unb = busyMark($, pj)
      await jianyingExport($, raw)
    } catch (err) {
      emit($, { type: 'jianying', seq: sq0, state: 'fail', msg: friendly(err, $) }); await flush($)
    } finally { unb(); autoBusy = false }
    if (autoNext) { const n = autoNext; autoNext = null; await onEdits($, n) }
    return
  }
  if (/^\s*\{\s*"export"/.test(raw)) {
    // 导出跟自动改用同一个出片程序：排在正在出的草稿后面，导出时新的改动先排队（每 15 秒报一次，面板才不会当成中断）
    for (let k = 0; autoBusy; k++) { if (k % 50 === 0) { emit($, { type: 'export', state: 'run', seq: sq0, msg: '等草稿出完再导出…' }); await flush($) } await $.clock.sleep(300) }
    autoBusy = true
    let unb = () => {}
    try {
      const pj = [...projects][0] || ''
      await waitOther($, pj, m => { emit($, { type: 'export', state: 'run', seq: sq0, msg: m }); void flush($) })
      unb = busyMark($, pj)
      await exportFinal($, raw)
    } catch (err) {
      emit($, { type: 'export', state: 'fail', seq: sq0, msg: friendly(err, $) }); await flush($)
    } finally { unb(); autoBusy = false }
    if (autoNext) { const n = autoNext; autoNext = null; await onEdits($, n) }
    return
  }
  if (autoBusy) {
    // 排队：前一批被新的一批盖掉时告诉面板「那批没套用」（打码、调色这些会设回没套用，跟下一批一起再送）
    if (autoNext && autoNextSeq && autoNextSeq !== sq0) { emit($, { type: 'auto', state: 'fail', final: true, seq: autoNextSeq, msg: '跟后面的改动合在一起再套用' }) }
    autoNext = raw; autoNextSeq = sq0
    if (sq0) { emit($, { type: 'auto', state: 'render', seq: sq0, msg: '等草稿/成片/剪映草稿做完再套用…' }); await flush($) }   // 回一声：面板才不会一直挡着按键
    if (!autoNextTick) {   // 排队期间每 15 秒再报一次：面板才不会以为卡住、把这批丢掉另送一批
      autoNextTick = true
      void (async () => { try { while (autoNext) { await $.clock.sleep(15000); if (autoNext && autoNextSeq) { emit($, { type: 'auto', state: 'render', seq: autoNextSeq, msg: '等草稿/成片/剪映草稿做完再套用…' }); await flush($) } } } catch {} finally { autoNextTick = false } })()
    }
    return
  }
  autoBusy = true
  let unb = () => {}
  try {
    const pj = [...projects][0] || ''
    await waitOther($, pj, m => { emit($, { type: 'auto', state: 'render', seq: sq0, msg: m }); void flush($) })
    unb = busyMark($, pj)
    await (/^\s*\{\s*"(undo|redo)"/.test(raw) ? undoAuto($, raw) : /^\s*\{\s*"redraft"/.test(raw) ? redraft($, raw) : applyAuto($, raw))
  } catch (err) {
    let sq = 0; try { sq = Number(JSON.parse(raw).seq) || 0 } catch {}   // 带上这批的编号：面板才认得是自己那批、马上解锁
    emit($, { type: 'auto', state: 'fail', final: true, seq: sq, msg: '自动改出错：' + String(err).slice(0, 160) }); await flush($)
  } finally { unb(); autoBusy = false }
  if (autoNext) { const n = autoNext; autoNext = null; await onEdits($, n) }
}


/* 撤销 / 重做「自动改」的一步或几步（几步只出一次草稿）：剪辑表还是那一步改完的样子就整份换回去；
   AI 之后改过，就只把学员这一步倒回去，AI 改的留着 */
async function undoAuto($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch {}
  const seq = Number(P.seq) || 0, redo = !!P.redo, w = redo ? '重做' : '撤销'
  const want = Math.max(1, Math.min(60, Math.round(Number(redo ? P.redo : P.undo)) || 1))
  const proj = [...projects][0]
  const fail = async (msg: string) => { emit($, { type: 'auto', state: 'fail', final: true, seq, msg, undo: true }); await flush($) }
  if (!proj) return fail('还没有项目')
  if (P.pj && String(P.pj).replace(/\\/g, '/').toLowerCase() !== proj.replace(/\\/g, '/').toLowerCase()) return fail('项目已经换了：请在工作台确认是哪个项目，再按一次')   // 面板在旧项目按的，不要套到新项目
  const rend = await findRenderer($, proj)
  const H = proj + '/.longge_history', L = await stepList($, proj, true)
  // 撤销：从最新、还没撤的开始往回。重做：从最后撤掉的那一步开始往前。
  // 撤掉以后又改了新的，那一步就作废（它撤掉的时间比后面那一步还早）：跳过它，更早的照样做得回来
  let run = L.filter(s => !s.un).reverse()
  if (redo) { run = []; let at = ''; for (let i = L.length - 1; i >= 0; i--) { const s = L[i]; if (!s.un) break; if (at && s.un < at) continue; at = s.un; run.unshift(s) } }
  const todo = run.slice(0, want)
  if (!todo.length) { emit($, { type: 'steps', steps: await stepList($, proj) }); return fail(redo ? '没有可以重做的了' : '没有可以撤销的了') }
  const cur: Record<string, string> = {}, org: Record<string, string> = {}
  for (const f of TABLES) { try { cur[f] = org[f] = String(await $.fs.read(proj + '/' + f)) } catch {} }
  const ok: any[] = []
  let mixed = 0, kept = 0
  for (const s of todo) {
    const D = H + '/' + s.id
    let after: any = null
    try { after = JSON.parse(String(await $.fs.read(D + '/after.json'))) } catch {}
    if (!after) break
    for (const f of TABLES) {
      if (after[f] == null || cur[f] == null) continue
      let before = ''
      try { before = String(await $.fs.read(D + '/' + f)) } catch { continue }
      const from = redo ? before : String(after[f]), to = redo ? String(after[f]) : before
      if (from === to) continue
      if (cur[f] === from) { cur[f] = to; continue }
      // AI 之后改过这个档：只把这一步倒回去，AI 改的留着（跟「护住你的改动」同一套三方合并）
      try {
        const c = JSON.parse(cur[f]!), n: any = { k: 0, un: true }, m = merge3(JSON.parse(from), JSON.parse(to), c, n)
        kept += (n.lost || 0) + (n.cf || 0)
        if (!jeq(m, c)) { cur[f] = JSON.stringify(m, null, 1); mixed++ }
      } catch { return fail('剪辑表读不出来，没有' + w) }
    }
    ok.push(s)
  }
  if (!ok.length) return fail('这一步没有留下纪录，不能' + w)
  const ch = TABLES.filter(f => cur[f] != null && cur[f] !== org[f])
  if (ch.length) { emit($, { type: 'auto', state: 'apply', seq, msg: w + '中', undo: true }); await flush($) }
  for (const f of ch) {
    // 还没撤掉的那几步照旧护着：AI 拿更旧的内容整份重写时不会跟着不见；重做跟学员自己改一样，也护着
    const p = proj + '/' + f, g = GUARD.get(p)
    let a: any = null, b: any = null
    try { b = JSON.parse(org[f]!); a = JSON.parse(cur[f]!) } catch {}
    if (a && b && (redo || (g && !jeq(g.base, a)))) setGuard(p, b, a); else GUARD.delete(p)
    HUMAN.set(p, cur[f]!); await $.fs.write(p, cur[f]!)
  }
  for (const s of ok) { const u = H + '/' + s.id + '/undone'; if (redo) await $.fs.remove(u).catch(() => {}); else await $.fs.write(u, new Date().toISOString()) }
  emit($, { type: 'steps', steps: await stepList($, proj) })
  emit($, { type: 'undone', seq, redo, cnt: ok.length, lb: ok.map(s => s.lb || '').filter(Boolean).slice(0, 3).join('、'), mixed, kept, none: !ch.length })
  if (!ch.length) return fail(kept ? '这一步改的地方，AI 后来又改过，所以没有动；再按一次' + (redo ? '重做下一步' : '退更早的一步') : '这一步' + (redo ? '已经在剪辑表里了' : '已经不在剪辑表里了') + '；再按一次' + (redo ? '重做下一步' : '退更早的一步'))
  const msg = (redo ? '已重做' : '已撤销') + (ok.length > 1 ? ' ' + ok.length + ' 步' : '') + (mixed ? '（AI 改的都留着' + (kept ? '，有 ' + kept + ' 处 AI 也改过，没动' : '') + '）' : '')
  if (rend) await draftAndReload($, proj, rend, seq, [], [], msg + ' · 草稿好了')
  else { emit($, { type: 'auto', state: 'done', final: true, seq, msg }); await rescan($); await flush($) }
}
/* 草稿没出成（出片程序出错、中途被关掉）：剪辑表不动，再出一次 */
async function redraft($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch {}
  const seq = Number(P.seq) || 0, proj = [...projects][0] || ''
  const rend = proj ? await findRenderer($, proj) : null
  if (!proj || !rend) { emit($, { type: 'auto', state: 'fail', final: true, seq, msg: '这个项目还没有出片程序：在左边「龙哥的指令」打「先出一版草稿」' }); await flush($); return }
  await draftAndReload($, proj, rend, seq, [], [], '草稿好了')
}

const r3 = (x: number) => Math.round(x * 1000) / 1000
/* ================= 调色：面板拖出来的数值 → layout.json 的 grade（含 ffmpeg 滤镜 ff）=================
   色轮 lift/gamma/gain 是 {x,y}（-1~1，往上=红，顺时针=黄、绿、青、蓝、品红）；temp/bri/con/sat 是 -50~50。
   换算跟面板预览同一套，出片程序在画面拼好后、上字幕前加 grade.ff */
const cl1 = (x: number) => Math.max(-1, Math.min(1, x))
function normGrade(g: any): any {
  if (g === undefined) return undefined
  if (!g || typeof g !== 'object') return null
  const n = (x: any) => Math.max(-50, Math.min(50, Math.round(Number(x) || 0)))
  const w = (o: any) => { let x = Number(o && o.x) || 0, y = Number(o && o.y) || 0; const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m } return { x: r3(x), y: r3(y) } }
  const o = { lift: w(g.lift), gamma: w(g.gamma), gain: w(g.gain), temp: n(g.temp), bri: n(g.bri), con: n(g.con), sat: n(g.sat) }
  const zero = ['lift', 'gamma', 'gain'].every(k => Math.hypot((o as any)[k].x, (o as any)[k].y) < 0.02) && !o.temp && !o.bri && !o.con && !o.sat
  return zero ? null : o
}
function gradeFF(g: any): string {
  const tint = (w: any) => { const a = Math.hypot(w.x, w.y); if (a < 0.001) return [0, 0, 0]; const th = Math.atan2(w.x, -w.y); return [a * Math.cos(th), a * Math.cos(th - 2 * Math.PI / 3), a * Math.cos(th - 4 * Math.PI / 3)] }
  const L = tint(g.lift), M = tint(g.gamma), H = tint(g.gain), t = g.temp / 50
  const f2 = (x: number) => String(Math.round(x * 100) / 100)
  const zones: [string, number[]][] = [['s', L.map(x => x * 0.25)], ['m', M.map((x, i) => x * 0.25 + [t * 0.08, t * 0.015, -t * 0.08][i]!)], ['h', H.map((x, i) => x * 0.2 + [t * 0.14, t * 0.02, -t * 0.14][i]!)]]
  const cb: string[] = []
  for (const [z, a] of zones) a.forEach((x, i) => { x = cl1(x); if (Math.abs(x) >= 0.01) cb.push('rgb'[i] + z + '=' + f2(x)) })
  const eq: string[] = []
  if (g.bri) eq.push('brightness=' + f2(g.bri / 250))
  if (g.con) eq.push('contrast=' + f2(1 + g.con / 100))
  if (g.sat) eq.push('saturation=' + f2(1 + g.sat / 50))
  return [cb.length ? 'colorbalance=' + cb.join(':') : '', eq.length ? 'eq=' + eq.join(':') : ''].filter(Boolean).join(',')
}
/* ================= 字在人后：再出一版「不含这些字幕」的画面，用 Mac 人像分割把人那一块盖回去 ================= */
/* ================= 抠像换背景（不用绿幕）=================
   layout.key = [{s,e,bg:'blur'|'color'|'media',color,media}]，s、e 是成片时间。
   做法：出片前把要抠的那几段原素材另存一份「已换背景」的版本到项目的 .longge_key（原档不动），
   出片时暂时把剪辑表指过去，出完马上放回原样 → 字幕、动效都照常盖在上面，不会被背景吃掉 */
function normKey(list: any): any[] {
  if (!Array.isArray(list)) return []
  const out: any[] = []
  for (const k of list.slice(0, 60)) {   // 一段可能跨片段被拆成好几块：上限放宽，不要悄悄丢掉
    if (!k || typeof k !== 'object') continue
    const s = Math.max(0, r3(Number(k.s) || 0)), e = r3(Number(k.e) || 0)
    if (!(e > s + 0.1)) continue
    const o: any = { s, e, bg: ['blur', 'color', 'media'].includes(k.bg) ? k.bg : 'blur' }
    if (o.bg === 'color') o.color = /^#[0-9a-fA-F]{6}$/.test(String(k.color)) ? String(k.color).toLowerCase() : '#00b140'
    if (o.bg === 'media') { const m = String(k.media || ''); if (/\.(mp4|mov|m4v|webm|jpe?g|png|webp)$/i.test(m)) o.media = m.slice(0, 600); else o.bg = 'blur' }
    out.push(o)
  }
  return out.sort((a, b) => a.s - b.s)
}
async function keyPrepare($: any, proj: string, final: boolean, say: (m: string) => void): Promise<{ restore: () => Promise<void>; note: string } | null> {
  let ly: any = null
  try { ly = JSON.parse(String(await $.fs.read(proj + '/layout.json'))) } catch { return null }
  const keys = normKey(ly && !Array.isArray(ly) ? ly.key : null)
  if (!keys.length) return null
  if (await isWin($)) return { restore: async () => {}, note: ' · 抠像目前只支援 Mac' }
  const tp = proj + '/timeline.json'
  let raw = '', tl: any = null
  try { raw = String(await $.fs.read(tp)); tl = JSON.parse(raw) } catch { return { restore: async () => {}, note: ' · 抠像没做：读不到剪辑表' } }
  const segs: any[] = Array.isArray(tl) ? tl : tl && (tl.segs || tl.segments)
  if (!Array.isArray(segs) || !segs.some(x => x && x.src != null && x.src_in != null && x.src_out != null)) return { restore: async () => {}, note: ' · 抠像没做：这个项目的剪辑表格式不支援' }
  let bin = ''
  try { bin = await visionBin($) } catch (e) { return { restore: async () => {}, note: ' · 抠像没做：' + String((e as any)?.message || e).slice(0, 80) } }
  const kd = proj + '/.longge_key'
  await $.fs.write(kd + '/.keep', '')
  const used = new Set<string>(), tag = final ? 'F' : 'D'
  const run = (argv: string[], ms = 3600000, more = {}) => runLong($, argv, { cwd: proj, timeoutMs: ms, ...more }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
  const absOf = (m: string) => /^([a-zA-Z]:|\/)/.test(m) ? m : proj + '/' + m
  // 每一段：成片时间 t0–t1 跟抠像范围重叠的部分（换成这一段自己的时间）
  let cum = 0, n = 0, bad = ''
  const jobs: any[] = []
  for (const sg of segs) {
    if (!sg || sg.src == null || sg.src_in == null || sg.src_out == null) continue
    const si = Number(sg.src_in), so = Number(sg.src_out), d = so - si
    if (!(d > 0.05)) continue
    const t0 = sg.t0 != null ? Number(sg.t0) : cum, t1 = t0 + d; cum = t1
    const win = keys.map(k => ({ ...k, a: Math.max(0, r3(k.s - t0)), b: Math.min(d, r3(k.e - t0)) })).filter(w => w.b > w.a + 0.04)
    if (win.length) jobs.push({ sg, si, so, d, win })
  }
  if (!jobs.length) return null
  const swapped = new Map<any, any>()
  for (const j of jobs) {
    n++
    const sp = String(j.sg.src)
    const cands: [string, string][] = /^([a-zA-Z]:|\/)/.test(sp) ? [[sp, 'abs']] : [[proj + '/素材/' + sp, 'sub'], [proj + '/' + sp, 'root']]
    let src = '', mode = ''
    for (const [c, m] of cands) if (await $.fs.stat(c).then(() => true).catch(() => false)) { src = c; mode = m; break }
    if (!src) { bad = '找不到素材 ' + sp; continue }
    const st = await $.fs.stat(src)
    const id = hashStr(['k3', src, st.mtimeMs, st.size, j.si, j.so, JSON.stringify(j.win), tag].join('|')) + '-' + tag   // k3：人像算法改了，旧的版本要重做
    const out = kd + '/' + id + '.mp4'
    used.add(id + '.mp4')
    if (!(await $.fs.stat(out).then((x: any) => x.size > 4096).catch(() => false))) {
      say(`抠像中（第 ${n} / ${jobs.length} 段）`)
      const ext = kd + '/' + id + '.src.mp4', msk = kd + '/' + id + '.mask.mp4'
      const maxH = final ? 1920 : 960
      let r = await run(['ffmpeg', '-v', 'error', '-y', '-ss', String(j.si), '-to', String(j.so), '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `scale=-2:'min(${maxH},ih)',setsar=1`, '-c:v', 'libx264', '-preset', final ? 'fast' : 'ultrafast', '-crf', final ? '12' : '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', ext])
      if (r.exitCode !== 0) { bad = '切不出素材片段'; continue }
      r = await run([bin, 'mask', ext, msk, ...(final ? ['accurate'] : [])], 3600000, { tell: maskTold(p => say(`抠像中（第 ${n} / ${jobs.length} 段，${p}%）`)) })
      if (r.exitCode !== 0) { bad = '算不出人像'; try { await $.fs.remove(ext) } catch {} continue }
      let W = 0, H = 0
      try { const q = await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', ext], 30000); const a = String(q.stdout || '').trim().split(','); W = Number(a[0]); H = Number(a[1]) } catch {}
      if (!W || !H) { bad = '读不到影片大小'; continue }
      const ins: string[] = ['-i', ext, '-i', msk], fc: string[] = []
      const K = j.win.length
      fc.push(`[0:v]format=yuv420p,setsar=1,split=${1 + 2 * K}[base]${j.win.map((_: any, i: number) => `[f${i}][g${i}]`).join('')}`)
      fc.push(`[1:v]format=gray,lut=y='clip((val-28)*255/190,0,255)',scale=${W}:${H},gblur=sigma=1.4,format=gbrp,split=${K}${j.win.map((_: any, i: number) => `[m${i}]`).join('')}`)
      let nIn = 2
      j.win.forEach((w: any, i: number) => {
        if (w.bg === 'color') fc.push(`color=c=0x${w.color.slice(1)}:s=${W}x${H}:r=30:d=${r3(j.d + 1)},format=yuv420p,setsar=1[b${i}];[g${i}]nullsink`)
        else if (w.bg === 'media') {
          const mp = absOf(w.media), img = /\.(jpe?g|png|webp)$/i.test(mp)
          ins.push(...(img ? ['-loop', '1', '-t', String(r3(j.d + 1))] : ['-stream_loop', '-1', '-t', String(r3(j.d + 1))]), '-i', mp)
          fc.push(`[${nIn}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=yuv420p[b${i}];[g${i}]nullsink`); nIn++
        } else fc.push(`[g${i}]scale=trunc(iw/8/2)*2:-2,gblur=sigma=10,scale=${W}:${H},setsar=1,format=yuv420p[b${i}]`)
        fc.push(`[b${i}]format=gbrp[bb${i}];[f${i}]format=gbrp[ff${i}];[bb${i}][ff${i}][m${i}]maskedmerge,format=yuv420p[k${i}]`)
      })
      let last = 'base'
      j.win.forEach((w: any, i: number) => { fc.push(`[${last}][k${i}]overlay=0:0:enable='between(t,${w.a},${w.b})'[o${i}]`); last = 'o' + i })
      const tmp = kd + '/' + id + '.tmp.mp4'
      r = await run(['ffmpeg', '-v', 'error', '-y', ...ins, '-filter_complex', fc.join(';'), '-map', `[${last}]`, '-map', '0:a?', '-t', String(r3(j.d)), '-c:v', 'libx264', '-preset', final ? 'medium' : 'veryfast', '-crf', final ? '15' : '20', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', tmp])
      for (const x of [ext, msk]) { try { await $.fs.remove(x) } catch {} }
      if (r.exitCode !== 0) { bad = String(r.stderr || '').trim().split('\n').pop()?.slice(0, 80) || '合成出错'; try { await $.fs.remove(tmp) } catch {} continue }
      await $.fs.rename(tmp, out)
    }
    // 剪辑表暂时指到抠好的版本（相对路径照原本的写法：素材资料夹里 → ../.longge_key/…）
    const rel = mode === 'abs' ? out : mode === 'sub' ? '../.longge_key/' + id + '.mp4' : '.longge_key/' + id + '.mp4'
    swapped.set(j.sg, { src: rel, src_in: 0, src_out: r3(j.d) })
  }
  // 清掉这次没用到的旧版本（同一种：草稿 / 成片）
  for (const it of await $.fs.list(kd).catch(() => [])) { const nm = String(it.name); if (nm.endsWith('-' + tag + '.mp4') && !used.has(nm)) { try { await $.fs.remove(kd + '/' + nm) } catch {} } }
  if (!swapped.size) return { restore: async () => {}, note: ' · 抠像没做：' + (bad || '出错') }
  const nl = segs.map(x => swapped.has(x) ? { ...x, ...swapped.get(x) } : x)
  await swapBegin($, tp, raw)
  HOLD.add(tp)
  const tmpTxt = JSON.stringify(Array.isArray(tl) ? nl : { ...tl, [tl.segs ? 'segs' : 'segments']: nl }, null, 1)
  try { await $.fs.write(tp, tmpTxt) } catch (e) { HOLD.delete(tp); await swapEnd($, tp); throw e }
  // 抠像版 → 原素材（放回时用；出片中途有人改过剪辑表，就只把指着抠像版的段落换回原素材，其他修改保留）
  const back = new Map<string, any>([...swapped].map(([o, v]) => [String(v.src), o]))
  const putBack = async () => {
    const cur = String(await $.fs.read(tp).catch(() => ''))
    if (!cur.trim() || cur === tmpTxt) { await $.fs.write(tp, raw); return true }
    try { await $.fs.write(proj + '/.longge_restore/timeline.json.出片前备份', raw) } catch {}   // 先备份：下面解析失败时 swapEnd 会删掉 .longge_restore 的原档
    try {
      const c = JSON.parse(cur), cs: any[] = Array.isArray(c) ? c : c && (c.segs || c.segments)
      if (!Array.isArray(cs)) return false
      const fx = cs.map(x => { const o = x && back.get(String(x.src)); if (!o) return x; const b0 = Number(o.src_in); return { ...x, src: o.src, src_in: r3(b0 + Number(x.src_in || 0)), src_out: r3(b0 + Number(x.src_out ?? (Number(o.src_out) - b0))) } })
      await $.fs.write(tp, JSON.stringify(Array.isArray(c) ? fx : { ...c, [c.segs ? 'segs' : 'segments']: fx }, null, 1))
      $.ui.log('longge-live：出片中途剪辑表被改过，已保留新修改（出片前的版本存在 .longge_restore/timeline.json.出片前备份）', { to: 'debug' })
    } catch {}   // 现在的档坏了：不动它，原档在 .longge_restore/timeline.json.出片前备份
    return false   // 被改过：不记 mtime，面板会重读新内容
  }
  return {
    note: bad ? ' · 有的段落抠像没做：' + bad : '',
    restore: async () => { try { const same = await putBack(); const st = same ? await $.fs.stat(tp).catch(() => null) : null; if (st) mtimes.set(tp, st.mtimeMs); await swapEnd($, tp) } finally { HOLD.delete(tp) } },
  }
}

/* 人像最外圈几个像素混着原本墙的颜色，盖在发亮的大字上会多一条脏边：那一圈改用往里一点、人自己的颜色，遮罩不动。
   [b] 没字的画面、[m] 遮罩 → [c] 修好颜色的画面、[k] 遮罩。不用 premultiply：有些版本的 ffmpeg 会原样放过，等于没做 */
function rimClean(W: number, H: number): string[] {
  const S = Math.min(W, H), r = Math.max(1, Math.round(S / 540)), q = Math.max(2, Math.round(S / 216))
  const soft = `boxblur=lr=${q}:lp=2:cr=${q}:cp=2`
  const three = (a: string) => `[${a}]split=3[${a}x][${a}y][${a}z];[${a}x][${a}y][${a}z]mergeplanes=0x001020:yuv444p[${a}3]`
  const back = (i: number, z: number) => `c${i}='clip(${z}+(x-${z})*255/max(y,1),0,255)'`
  return [
    `[m]split=2[k][ma]`, `[ma]boxblur=lr=${r}:lp=2,split=2[mb][edge]`,
    `[mb]lut=y='clip((val-236)*16,0,255)',split=2[in][ia]`, three('in'), `[ia]${soft},split=2[near][nb]`, three('nb'),
    `[b]format=yuv444p,split=3[p0][p1][p2]`, `[p1]lut=c0=16:c1=128:c2=128[flat]`, `[flat][p2][in3]maskedmerge,${soft}[sum]`,
    `[sum][nb3]lut2=${back(0, 16)}:${back(1, 128)}:${back(2, 128)}[own]`,
    `[edge][near]lut2=c0='min(clip((200-x)*4,0,255),clip((y-10)*17,0,255))'[ring]`, three('ring'),
    `[p0][own][ring3]maskedmerge,format=yuv420p[c]`,
  ]
}
/* 出过的没字版和人像遮罩存在 .longge_behind。每个档旁边放一张认条（.txt）：当初照什么做的（整段文字，一个字不同就不认）＋整个档的校验。
   同一段画面的人像另外存在里面的「人像」：小工具照画面本身认，重出没字版但画面没变（例如只换音乐），也不用再算。
   一个项目最多存这么多，太多就先丢最久没用的；面板正在播的那份草稿不丢。一小时内用过的不当成旧的，两边同时出片才不会互相丢 */
const BEHIND_MAX = 600e6
// 整组人像最多算这么久（秒）。慢的电脑超过了，这一次字就放在前面；算好的已经存着，再出一次会接着算
const BEHIND_LONG = 480
const tooLong = new Set<string>()   // 整支算不来的工程（电脑慢，或片子很长），各记各的：草稿也只算「人后」那几句
function maskTold(say: (p: number) => void) {   // 小工具报的进度 → 百分比，变了才说
  let old = -1
  return (t: string) => { const m = [...t.matchAll(/"(at|of)":(\d+)/g)].slice(-2), v = (k: string) => Number((m.find(x => x[1] === k) || [])[2]); const p = Math.min(99, Math.floor(100 * v('at') / v('of'))); if (p > old) { old = p; say(p) } }
}
async function behindTidy($: any, bd: string) {
  const rm = (p: string) => $.fs.remove(p).catch(() => {}), all: { p: string; size: number; at: number; kind: string }[] = []
  for (const d of [bd, bd + '/人像']) {
    const names = (await $.fs.list(d).catch(() => [])).map((x: any) => String(x.name)).filter((n: string) => !n.startsWith('._'))
    for (const n of names) {
      const p = d + '/' + n, st = await $.fs.stat(p).catch(() => null), film = n.endsWith('.mp4')
      if (!st || !/\.(mp4|txt|matte|part)$/.test(n)) continue
      const old = Date.now() - st.mtimeMs > 3600e3, card = film ? await $.fs.stat(p + '.txt').catch(() => null) : null
      if (/\.part$|\.tmp\.mp4$/.test(n) || (film && !card) || (n.endsWith('.txt') && !names.includes(n.slice(0, -4)))) { if (old) await rm(p) }   // 做到一半断掉的、旧版留下没有认条的
      else if (!n.endsWith('.txt')) all.push({ p, size: st.size, at: (card || st).mtimeMs, kind: film ? n.slice(-8) : '' })
    }
  }
  all.sort((a, b) => a.at - b.at)
  let sum = all.reduce((a, b) => a + b.size, 0)
  for (const f of all) {
    const last = !all.some(x => x.kind === f.kind && x.at > f.at)   // 同一种（草稿 / 成片）只留最新那一份
    if (f.kind.startsWith('D') && last) continue
    if (sum <= BEHIND_MAX && (!f.kind || last || Date.now() - f.at < 3600e3)) continue
    await rm(f.p); if (f.kind) await rm(f.p + '.txt'); sum -= f.size
  }
}
/* 字在人后：出一版「完全没有字幕」的画面 + 逐格人像遮罩（画面没变就一直沿用，
   改字、移位置都不用再算，只要几秒合成；成片只算「人后」那几句的人像，换了哪几句才再算那几句）。只在「人后」那几句的时间里，把人像那块换回没有字的画面。
   要在抠像的剪辑表还没放回之前做（画面才对得上），也要在调色补套之前做（人像那块才会一起被调色） */
async function behindApply($: any, proj: string, rend: string[], file: string, final: boolean, say: (m: string) => void = () => {}): Promise<string> {
  const lp = proj + '/layout.json'
  let raw = '', ly: any = null
  try { raw = String(await $.fs.read(lp)); ly = JSON.parse(raw) } catch { return '' }
  if (!ly || Array.isArray(ly)) return ''
  const key = ly.caps ? 'caps' : ly.captions ? 'captions' : 'caps'
  const caps: any[] = ly[key] || []
  const isB = (c: any) => c && !Array.isArray(c) && (c.behind === true || (ly.capBehind === true && c.behind !== false))
  const rng: [number, number][] = [], names: string[] = []
  for (const c of caps) if (isB(c)) { const s = Number(c.s), e = Number(c.e ?? c.s); if (e > s) { rng.push([Math.max(0, s - 0.04), e + 0.04]); names.push(String(c.t ?? '').replace(/\s+/g, '').slice(0, 10)) } }
  if (!rng.length) return ''
  if (await isWin($)) return ' · 字在人后目前只支援 Mac'
  let bin = ''
  try { bin = await visionBin($) } catch (e) { return ' · 字在人后没做：' + String((e as any)?.message || e).slice(0, 80) }
  // 画面的「指纹」：剪辑表、动效表、拿掉字幕的 layout、项目里的程序、用到的素材和图片；这些没变，没字版和人像就能沿用
  const pic: any = { ...ly }; for (const k of ['caps', 'captions', 'capPos', 'capFont', 'capBehind']) delete pic[k]
  // 出片程序自己不读的 grade / blur 是出完才由插件补上的，不影响没字版：不算进指纹（调色、打码改了不必重算人像）
  if (!(await scriptKnows($, proj, rend, readsLy('grade')))) delete pic.grade
  if (!(await scriptKnows($, proj, rend, readsLy('blur')))) delete pic.blur
  const rd = async (p: string) => String(await $.fs.read(p).catch(() => ''))
  const script = rend.find(a => /\.(py|js|mjs|sh|ps1)$/i.test(a)) || '', abs = (p: string) => /^([a-zA-Z]:|\/)/.test(p) ? p : proj + '/' + p
  const tag = final ? 'F' : 'D', bd = proj + '/.longge_behind', tl = await rd(proj + '/timeline.json')
  const hash = async (how: string, list: string[]): Promise<string[]> => { if (!list.length) return []; try { return JSON.parse(String((await $.process.run([bin, 'hash', how, ...list], { timeoutMs: 600000 })).stdout).trim()).h } catch { return [] } }
  const used: string[] = []
  for (const x of (tl + JSON.stringify(pic)).match(/"(?:[^"\\]|\\.)+\.(?:mp4|mov|m4v|webm|mkv|avi|png|jpe?g|webp|gif|heic)"/gi) || []) try { const p = JSON.parse(x); if (!used.includes(p) && used.length < 400) used.push(p) } catch {}
  const code = (await $.fs.list(proj).catch(() => [])).map((x: any) => String(x.name)).filter((n: string) => !n.startsWith('.') && /\.(py|js|mjs|sh|ps1)$/i.test(n)).sort()
  const same = [tl, await rd(proj + '/events.json'), script ? await rd(abs(script)) : rend.join(' '), code, await hash('full', code.map(abs)), used, await hash('ends', used.flatMap(p => [abs('素材/' + p), abs(p)]))]
  // 成片只算用得到的那几句；草稿整支都算，面板上开关「人后」才能马上看到。只调颜色，人的位置不会变：人像照用
  const some = rng.map(([s, e]) => Math.max(0, s - 0.1).toFixed(2) + '-' + (e + 0.1).toFixed(2)).join(',')
  const geo = { ...pic }; delete geo.grade
  const kN = JSON.stringify(['b4', tag, same, pic]), id = hashStr(kN) + '-' + tag, nc = bd + '/' + id + '-nc.mp4'
  const card = (at: string) => { const k = JSON.stringify(['b4', tag, same, geo, at, LGVISION_VER]); return { at, k, mk: bd + '/' + hashStr(k) + '-' + tag + '-mk.mp4' } }
  let M = card(final || tooLong.has(proj) ? some : '')
  const okF = async (p: string) => { const st = await $.fs.stat(p).catch(() => null); return !!(st && st.size > 0) }
  const drop = (p: string) => $.fs.remove(p).catch(() => {})
  const good = async (p: string, k: string) => { try { const x = await rd(p + '.txt'), c = JSON.parse(x); if (c.k !== k || !c.sum || (await hash('full', [p]))[0] !== c.sum) return false; await $.fs.write(p + '.txt', x); return true } catch { return false } }   // 重写一次认条：记下刚用过
  const keep = async (tmp: string, p: string, k: string, more: any = {}) => { const sum = (await hash('full', [tmp]))[0]; await drop(p + '.txt'); try { await $.fs.rename(tmp, p) } catch { await drop(tmp); return false } if (sum) await $.fs.write(p + '.txt', JSON.stringify({ k, sum, ...more })).catch(() => {}); return true }
  const half = () => '.longge_behind/' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.tmp.mp4'   // 写完才换成正式名字：出到一半被关掉、两边同时出，都不会拿到半个档
  if (!(await good(nc, kN))) {
    const nw = half()
    await $.process.run(['mkdir', '-p', bd], { timeoutMs: 10000 }).catch(() => {})
    const env = { ...(final ? { LONGGE_FINAL: '1' } : { LONGGE_DRAFT: '1' }), LONGGE_OUT: nw, PYTHONIOENCODING: 'utf-8' }
    let r: any
    const tmpTxt = JSON.stringify({ ...ly, [key]: [] }, null, 1)
    try {
      await swapBegin($, lp, raw)
      HOLD.add(lp)
      await $.fs.write(lp, tmpTxt)   // 暂时拿掉全部字幕，出一版纯画面
      const tB = Date.now()
      r = await runLong($, rend, { cwd: proj, env, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
      if (r.exitCode !== 0 && rend[0] === 'python' && noPython(r, Date.now() - tB)) r = pyKeep(r, await runLong($, ['py', ...rend.slice(1)], { cwd: proj, env, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) })))
    } finally {
      try {   // 放回原样，面板不重读；出片中途有人改过字幕表，就保留新修改，只把被暂时拿掉的字幕补回去
        const cur = String(await $.fs.read(lp).catch(() => '')), same = !cur.trim() || cur === tmpTxt
        if (same) await $.fs.write(lp, raw)
        else { try { await $.fs.write(proj + '/.longge_restore/layout.json.出片前备份', raw) } catch {} try { const c = JSON.parse(cur); if (c && !Array.isArray(c) && Array.isArray(c[key]) && !c[key].length) await $.fs.write(lp, JSON.stringify({ ...c, [key]: caps }, null, 1)) } catch {} }
      const st = same ? await $.fs.stat(lp).catch(() => null) : null; if (st) mtimes.set(lp, st.mtimeMs); if (HOLD.has(lp)) await swapEnd($, lp) } finally { HOLD.delete(lp) }   // 被改过就不记 mtime，面板会重读
    }
    if (r.exitCode !== 0) await drop(abs(nw))
    if (r.exitCode !== 0 || !(await okF(abs(nw))) || !(await keep(abs(nw), nc, kN))) return ' · 字在人后没做，' + (r.exitCode !== 0 ? friendly(r.stderr || r.stdout, $) : '出片程序没有出档：回到 Claude 对话请 AI 检查 render.py')
  }
  while (!(await good(M.mk, M.k))) {
    const nw = abs(half()), env = { LGVISION_LIMIT: String(BEHIND_LONG) }, tell = maskTold(p => say(`算人像中 ${p}%`))
    const mask = (dir: string[]) => runLong($, [bin, 'mask', nc, nw, final ? 'accurate' : 'balanced', M.at || '-', ...dir], { env, tell, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
    let m = await mask([bd + '/人像']); if (m.exitCode !== 0 && m.exitCode !== 3) m = await mask([])   // 存着的有问题：不用它，整段重算
    if (m.exitCode === 3 && !M.at) { tooLong.add(proj); await drop(nw); M = card(some); continue }
    if (m.exitCode !== 0) { await drop(nw); return m.exitCode === 3 ? ' · 字在人后这次没做：这台电脑算人像比较慢，算好的先存着，再出一次会接着算' : ' · 字在人后没做：算不出人像' }
    let looks: any[] = []; try { looks = JSON.parse(String(m.stdout).trim().split('\n').pop() || '{}').looks || [] } catch {}
    if (!(await keep(nw, M.mk, M.k, { looks }))) return ' · 字在人后没做'
    break
  }
  const mk = M.mk; say(final ? '出成片中' : '出草稿中')
  // 最后一道保险（跟工作台同一套）：字和它的影子在的地方，人像还在闪、或人旁边一大块说不清是不是他的，那一句就不硬盖，字留在人前面，老实说
  let odd: boolean[] = []
  try { odd = JSON.parse(String((await $.process.run([bin, 'check', nc, abs(file), mk + '.txt', rng.map(([s, e]) => s.toFixed(3) + '-' + e.toFixed(3)).join(',')], { timeoutMs: 180000 })).stdout).trim().split('\n').pop() || '{}').bad || [] } catch {}
  const clean = rng.filter((_, i) => !odd[i]), left = names.filter((_, i) => odd[i]).map(t => `「${t}」`).join('')
  const told = left ? ` · ${left}没有放到人后面：这一段的人抠不干净，硬放边会闪。字先留在人前面，请把它拖到不挡脸的地方` : ''
  if (!final) emit($, { type: 'bmask', nc: fileUrl(nc), mk: fileUrl(mk), id, bad: rng.filter((_, i) => odd[i]) })   // 面板拿去即时预览：拖字幕时马上看到字躲到人后面
  if (!clean.length) { await behindTidy($, bd); return told }
  let W = 0, H = 0, fps = 0
  try { const q = await $.process.run([mediaCommand('ffprobe'), '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'csv=p=0', file], { cwd: proj, timeoutMs: 30000 }); const a = String(q.stdout || '').trim().split(','); W = Number(a[0]); H = Number(a[1]); const [n, d] = String(a[2] || '').split('/').map(Number); fps = (n || 0) / (d || 1) } catch {}
  if (!W || !H) return ' · 字在人后没做：读不到影片大小'
  const en = clean.map(([s, e]) => `between(t,${s.toFixed(3)},${e.toFixed(3)})`).join('+')
  const tmp = half()
  // 第 n 格只能配第 n 格的人像：三路的时间就算差一点点四舍五入，也不会拿到前一格（手一快就看得到重影），所以没字版提早 ¼ 格、遮罩提早 ½ 格
  const early = (k: number) => fps > 0 ? `,setpts=PTS-${(k / fps).toFixed(6)}/TB` : ''
  const fc = [
    `[2:v]select='${en}',extractplanes=y,lut=y='clip((val-16)*255/219,0,255)',scale=${W}:${H}${early(0.5)}[m]`, `[1:v]select='${en}',scale=${W}:${H},format=yuv420p${early(0.25)}[b]`,   // 只拿「人后」那几句的格子来算
    ...(final ? rimClean(W, H) : ['[m]null[k]', '[b]null[c]']),
    `[c][k]alphamerge[fg];[0:v]format=yuv420p[a];[a][fg]overlay=0:0:format=yuv420:enable='${en}'[v]`,   // 人像那块（带透明度）只在「人后」那几句的时间盖上去，比整格 RGB 合成快约 5 倍
  ].join(';')
  const f = await runLong($, ['ffmpeg', '-v', 'error', '-y', '-i', file, '-i', nc, '-i', mk, '-filter_complex', fc, '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', final ? 'medium' : 'ultrafast', '-crf', final ? '17' : '24', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', '-shortest', tmp], { cwd: proj, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
  if (f.exitCode === 0) try { await $.fs.rename(proj + '/' + tmp, proj + '/' + file) } catch { f.exitCode = 1 }
  if (f.exitCode !== 0) await drop(abs(tmp))
  await behindTidy($, bd)
  if (f.exitCode !== 0) return ' · 字在人后没做：' + String(f.stderr || '').trim().split('\n').pop()?.slice(0, 80)
  return told
}
/* 打码 / 模糊：x、y、w、h 是框在画面的比例（左上角 + 宽高），s、e 是成片时间，mode = blur（模糊）或 mosaic（马赛克） */
function normBlur(list: any): any[] {
  if (!Array.isArray(list)) return []
  const c = (v: any, a: number, b: number) => Math.round(Math.max(a, Math.min(b, Number(v) || 0)) * 1000) / 1000
  const out: any[] = []
  for (const b of list.slice(0, 120)) {   // 一个框可能跨片段被拆成好几块：上限放宽，不要悄悄丢掉
    if (!b || typeof b !== 'object') continue
    const x = c(b.x, 0, 0.98), y = c(b.y, 0, 0.98), w = c(b.w, 0.02, 1 - x), h = c(b.h, 0.02, 1 - y)
    const s = Math.max(0, r3(Number(b.s) || 0)), e = r3(Number(b.e) || 0)
    if (!(e > s + 0.05)) continue
    const o: any = { s, e, x, y, w, h, mode: b.mode === 'mosaic' ? 'mosaic' : 'blur' }
    if (Array.isArray(b.track) && b.track.length > 1) {   // 跟踪：[[秒, x, y, w, h], …]（每秒约 10 格）
      const tk = b.track.slice(0, 6000).map((k: any) => Array.isArray(k) ? [r3(Number(k[0]) || 0), c(k[1], 0, 1), c(k[2], 0, 1), c(k[3], 0.01, 1), c(k[4], 0.01, 1)] : null).filter((k: any) => k && k[0] >= s - 0.05 && k[0] <= e + 0.05)
      if (tk.length > 1) o.track = tk.sort((a: any, b: any) => a[0] - b[0])
    }
    out.push(o)
  }
  return out.sort((a, b) => a.s - b.s)
}
/* 出完片后插件自己把打码套上（出片程序真的读 layout 的 blur 栏位，才当它自己做了） */
async function blurApply($: any, proj: string, rend: string[], file: string, final: boolean): Promise<string> {
  let list: any[] = []
  try { const ly = JSON.parse(String(await $.fs.read(proj + '/layout.json'))); list = normBlur(ly && ly.blur) } catch {}
  if (!list.length) return ''
  if (await scriptKnows($, proj, rend, readsLy('blur'))) return ''   // 出片程序真的读 layout 的 blur 才跳过；只是出现 blur 这个字不算
  let W = 0, H = 0
  try { const q = await $.process.run([mediaCommand('ffprobe'), '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { cwd: proj, timeoutMs: 30000 }); const m = String(q.stdout || '').trim().split(','); W = Number(m[0]); H = Number(m[1]) } catch {}
  if (!W || !H) return '（打码没套上：读不到影片大小）'
  const ev2 = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  const fc: string[] = [`[0:v]split=${list.length + 1}[base]` + list.map((_, i) => `[c${i}]`).join('')]
  let last = 'base'
  // 每一块要遮的：没跟踪 = 一个固定框；有跟踪 = 切成每 1 秒一段，框的位置照跟踪结果随时间移动
  type Piece = { s: number, e: number, w: number, h: number, x: string, y: string, mode: string }
  const pieces: Piece[] = []
  const fx2 = (b: any) => b.mode
  for (const b of list) {
    if (!b.track) {
      const x = Math.min(W - 2, ev2(b.x * W)), y = Math.min(H - 2, ev2(b.y * H))
      pieces.push({ s: b.s, e: b.e, w: Math.min(W - x, ev2(b.w * W)), h: Math.min(H - y, ev2(b.h * H)), x: String(x), y: String(y), mode: fx2(b) })
      continue
    }
    const tk: any[] = b.track
    const first = tk[0], lastK = tk[tk.length - 1]
    const cut: number[] = [b.s]
    for (let t = Math.floor(b.s) + 1; t < b.e; t++) cut.push(t)
    cut.push(b.e)
    for (let j = 0; j + 1 < cut.length; j++) {
      const a = cut[j]!, z = cut[j + 1]!
      if (z - a < 0.02) continue
      // 这一段用到的关键格（含前后各一格，接得顺）
      let ks = tk.filter(k => k[0] >= a && k[0] <= z)
      const before = [...tk].reverse().find(k => k[0] < a), after = tk.find(k => k[0] > z)
      if (before) ks = [before, ...ks]; if (after) ks = [...ks, after]
      if (!ks.length) ks = [a < first[0] ? first : lastK]
      const cw = Math.min(W, ev2(Math.max(...ks.map(k => k[3])) * W * 1.08)), ch = Math.min(H, ev2(Math.max(...ks.map(k => k[4])) * H * 1.15))
      const pts: any[] = ks.map((k: any) => [k[0], (k[1] + k[3] / 2) * W - cw / 2, (k[2] + k[4] / 2) * H - ch / 2])
      const lerp = (ix: number) => {
        if (pts.length === 1) return String(Math.round(pts[0][ix]))
        let expr = String(Math.round(pts[pts.length - 1][ix]))
        for (let q = pts.length - 2; q >= 0; q--) {
          const t0 = pts[q]![0]!, t1 = pts[q + 1]![0]!, v0 = pts[q]![ix]!, v1 = pts[q + 1]![ix]!
          const seg = t1 - t0 > 1e-3 ? `${v0.toFixed(1)}+(t-${t0})*${((v1 - v0) / (t1 - t0)).toFixed(3)}` : v0.toFixed(1)
          expr = `if(lt(t,${t1}),${seg},${expr})`
        }
        if (pts[0]![0]! > a) expr = `if(lt(t,${pts[0]![0]}),${pts[0]![ix]!.toFixed(1)},${expr})`
        return expr
      }
      pieces.push({ s: a, e: z, w: cw, h: ch, x: `clip(${lerp(1)},0,${W - cw})`, y: `clip(${lerp(2)},0,${H - ch})`, mode: fx2(b) })
    }
  }
  if (!pieces.length) return ''
  fc[0] = `[0:v]split=${pieces.length + 1}[base]` + pieces.map((_, i) => `[c${i}]`).join('')
  pieces.forEach((p, i) => {
    const fx = p.mode === 'mosaic'
      ? `scale=${Math.max(1, Math.round(p.w / Math.max(8, W / 45)))}:${Math.max(1, Math.round(p.h / Math.max(8, W / 45)))},scale=${p.w}:${p.h}:flags=neighbor`
      : (() => { const r = Math.max(0, Math.min(Math.floor(Math.min(p.w, p.h) / 2) - 1, Math.round(W / 40))), cr = Math.max(0, Math.min(Math.ceil(r / 2), Math.floor(Math.min(p.w, p.h) / 4) - 1)); return `boxblur=luma_radius=${r}:luma_power=3:chroma_radius=${cr}:chroma_power=3` })()   // 色度平面只有一半大，半径要另外算，不然小框会让 ffmpeg 报错
    fc.push(`[c${i}]crop=w=${p.w}:h=${p.h}:x='${p.x}':y='${p.y}',${fx}[b${i}]`)
    fc.push(`[${last}][b${i}]overlay=x='${p.x}':y='${p.y}':enable='between(t,${p.s},${p.e})'[o${i}]`); last = 'o' + i
  })
  const tmp = '.blur_tmp.mp4'
  const r = await runLong($, ['ffmpeg', '-v', 'error', '-y', '-i', file, '-filter_complex', fc.join(';'), '-map', `[${last}]`, '-map', '0:a?', '-c:v', 'libx264', '-preset', final ? 'medium' : 'ultrafast', '-crf', final ? '17' : '24', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', tmp], { cwd: proj, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
  if (r.exitCode !== 0) return '（打码没套上：' + String(r.stderr || '').trim().split('\n').pop()?.slice(0, 80) + '）'
  try { await $.fs.rename(proj + '/' + tmp, proj + '/' + file) } catch { return '（打码没套上）' }
  return ''
}
/* ================= Mac 视觉小工具：智能选物件、跟踪（苹果系统内建 Vision，免费、不上网；第一次用时在这台电脑编译） ================= */
const LGVISION_VER = '8'
const LGVISION_SRC = String.raw`// 龙哥AI剪辑器 · Mac 视觉小工具（用苹果系统内建的 Vision，免费、不上网）
// lgvision detect <影片> <秒> <x> <y> <w> <h>        找出框附近有哪些东西：文字（车牌、贴纸、招牌）、人脸、显眼物件
// lgvision track  <影片> <开始秒> <结束秒> <x> <y> <w> <h>   从开始那一格框住的东西一路跟到结束
// lgvision mask   <影片> <输出.mp4> [accurate|balanced] [开始-结束,…] [存档夹]   每一格算出人像遮罩（字在人后、抠像用）；有给时间就只算那几段；有给存档夹，同一段画面算过就直接用
// lgvision check  <没字版> <成片> <认条> <开始-结束,…>   「字在人后」那几句，字看得到的地方人像干不干净
// lgvision hash   <ends|full> <档>…                    档案的指纹：ends 看大小、修改时间和头中尾，full 看整个档；读不到的是空的
// lgvision people <图片或影片>                         数画面里有几个人（抠像的背景里有人会变两个人，要提醒）
// 座标一律是画面比例，左上角为 0,0（跟面板一样）
import Foundation
import AVFoundation
import Vision
import CoreImage
import CoreML
import Accelerate
import CryptoKit

func out(_ o: Any) {
  let d = try! JSONSerialization.data(withJSONObject: o, options: [])
  FileHandle.standardOutput.write(d); FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}
func fail(_ m: String) -> Never { out(["ok": false, "msg": m]); exit(1) }
// Vision 的座标左下角为 0,0 → 转成左上角
func toTL(_ r: CGRect) -> [Double] { [Double(r.minX), Double(1 - r.maxY), Double(r.width), Double(r.height)] }
func toVis(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> CGRect { CGRect(x: x, y: 1 - y - h, width: w, height: h) }
func r4(_ v: Double) -> Double { (v * 10000).rounded() / 10000 }

let A = CommandLine.arguments
if A.count < 2 { fail("用法：detect / track") }
func hex<D: Sequence>(_ d: D) -> String where D.Element == UInt8 { d.map { String(format: "%02x", $0) }.joined() }
if A[1] == "hash" {
  let M = 1 << 20
  out(["ok": true, "h": A.dropFirst(3).map { p -> String in
    do {
      let f = try FileHandle(forReadingFrom: URL(fileURLWithPath: p))
      var s = stat(), h = SHA256()
      guard fstat(f.fileDescriptor, &s) == 0, s.st_mode & S_IFMT == S_IFREG else { return "" }   // 看打开的那个档本身：素材常常是捷径
      let size = Int(s.st_size)
      if A[2] == "ends" { h.update(data: Data("\(size) \(s.st_mtimespec.tv_sec).\(s.st_mtimespec.tv_nsec)".utf8)) }
      for o in A[2] == "ends" ? [0, max(0, size - M) / 2, max(0, size - M)] : Array(stride(from: 0, to: size, by: M)) {
        try autoreleasepool { try f.seek(toOffset: UInt64(o)); h.update(data: try f.read(upToCount: M) ?? Data()) }
      }
      return hex(h.finalize())
    } catch { return "" }
  }])
  exit(0)
}
let url = URL(fileURLWithPath: A[2])
let asset = AVURLAsset(url: url)

if A[1] == "people" {
  // 图片直接读；影片抽开头、中间、结尾三格，取人最多的那格
  var imgs: [CGImage] = []
  if ["png", "jpg", "jpeg", "heic", "webp", "bmp", "gif", "tif", "tiff"].contains(url.pathExtension.lowercased()) {
    if let ci = CIImage(contentsOf: url), let cg = CIContext().createCGImage(ci, from: ci.extent) { imgs.append(cg) }
  } else {
    let gen = AVAssetImageGenerator(asset: asset)
    gen.appliesPreferredTrackTransform = true
    gen.maximumSize = CGSize(width: 720, height: 720)
    let d = CMTimeGetSeconds(asset.duration)
    for f in [0.1, 0.5, 0.9] { if let cg = try? gen.copyCGImage(at: CMTime(seconds: max(0, d * f), preferredTimescale: 600), actualTime: nil) { imgs.append(cg) } }
  }
  if imgs.isEmpty { fail("读不了这个档") }
  var best = 0, area = 0.0
  for cg in imgs {
    let rq = VNDetectHumanRectanglesRequest()
    rq.upperBodyOnly = false
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([rq])
    let rs = (rq.results ?? []).filter { $0.confidence > 0.5 && $0.boundingBox.width * $0.boundingBox.height > 0.01 }
    if rs.count > best { best = rs.count }
    for r in rs { area = max(area, Double(r.boundingBox.width * r.boundingBox.height)) }
  }
  out(["ok": true, "n": best, "area": r4(area)])
  exit(0)
}
if A[1] == "detect" {
  guard A.count >= 8, let t = Double(A[3]), let x = Double(A[4]), let y = Double(A[5]), let w = Double(A[6]), let h = Double(A[7]) else { fail("参数不对") }
  let gen = AVAssetImageGenerator(asset: asset)
  gen.appliesPreferredTrackTransform = true
  gen.requestedTimeToleranceBefore = .zero; gen.requestedTimeToleranceAfter = .zero
  var cg: CGImage?
  let sem = DispatchSemaphore(value: 0)
  gen.generateCGImageAsynchronously(for: CMTime(seconds: t, preferredTimescale: 600)) { img, _, _ in cg = img; sem.signal() }
  sem.wait()
  guard let img = cg else { fail("读不到这一格画面") }
  // 只看使用者拉的框往外放大一点的范围
  let px = max(0, x - w * 0.35), py = max(0, y - h * 0.35), pw = min(1 - px, w * 1.7), ph = min(1 - py, h * 1.7)
  let roi = toVis(px, py, pw, ph)
  var cands: [[String: Any]] = []
  func add(_ kind: String, _ r: CGRect, _ conf: Float, _ text: String = "") {
    let b = toTL(r)   // 结果已经是整张画面的比例
    cands.append(["kind": kind, "x": r4(b[0]), "y": r4(b[1]), "w": r4(b[2]), "h": r4(b[3]), "conf": Double(conf), "text": text])
  }
  let txt = VNRecognizeTextRequest()
  txt.recognitionLevel = .accurate; txt.usesLanguageCorrection = false
  txt.recognitionLanguages = ["zh-Hans", "en-US"]; txt.regionOfInterest = roi
  let face = VNDetectFaceRectanglesRequest(); face.regionOfInterest = roi
  let obj = VNGenerateObjectnessBasedSaliencyImageRequest(); obj.regionOfInterest = roi
  do { try VNImageRequestHandler(cgImage: img, options: [:]).perform([txt, face, obj]) } catch { fail("Vision 出错：\(error.localizedDescription)") }
  // regionOfInterest 的结果座标是相对 roi 的 → 换回整张画面
  func full(_ r: CGRect) -> CGRect { CGRect(x: roi.minX + r.minX * roi.width, y: roi.minY + r.minY * roi.height, width: r.width * roi.width, height: r.height * roi.height) }
  for o in txt.results ?? [] { if let c = o.topCandidates(1).first { add("text", full(o.boundingBox), c.confidence, c.string) } }
  for o in face.results ?? [] { add("face", full(o.boundingBox), o.confidence) }
  for o in obj.results ?? [] { for s in o.salientObjects ?? [] { add("object", full(s.boundingBox), s.confidence) } }
  out(["ok": true, "cands": cands])
  exit(0)
}

if A[1] == "track" {
  guard A.count >= 9, let t0 = Double(A[3]), let t1 = Double(A[4]), let x = Double(A[5]), let y = Double(A[6]), let w = Double(A[7]), let h = Double(A[8]) else { fail("参数不对") }
  guard let vt = asset.tracks(withMediaType: .video).first else { fail("影片没有画面") }
  let reader: AVAssetReader
  do { reader = try AVAssetReader(asset: asset) } catch { fail("读不了影片") }
  reader.timeRange = CMTimeRange(start: CMTime(seconds: t0, preferredTimescale: 600), end: CMTime(seconds: t1, preferredTimescale: 600))
  let ro = AVAssetReaderTrackOutput(track: vt, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
  reader.add(ro); reader.startReading()
  let seq = VNSequenceRequestHandler()
  var last = VNDetectedObjectObservation(boundingBox: toVis(x, y, w, h))
  var kf: [[Double]] = []
  var bad = 0, lost: Double? = nil, first = true
  while let sb = ro.copyNextSampleBuffer() {
    guard let pb = CMSampleBufferGetImageBuffer(sb) else { continue }
    let t = CMSampleBufferGetPresentationTimeStamp(sb).seconds
    if t < t0 - 0.02 { continue }
    if t > t1 + 0.02 { break }
    if first { first = false; kf.append([r4(t), r4(x), r4(y), r4(w), r4(h), 1]); continue }
    let req = VNTrackObjectRequest(detectedObjectObservation: last)
    req.trackingLevel = .accurate
    do { try seq.perform([req], on: pb) } catch { lost = t; break }
    guard let o = req.results?.first as? VNDetectedObjectObservation else { lost = t; break }
    if o.confidence < 0.3 { bad += 1; if bad >= 4 { lost = t; break } } else { bad = 0 }
    last = o
    let b = toTL(o.boundingBox)
    kf.append([r4(t), r4(b[0]), r4(b[1]), r4(b[2]), r4(b[3]), r4(Double(o.confidence))])
  }
  var res: [String: Any] = ["ok": true, "kf": kf]
  if let l = lost { res["lost"] = r4(l) }
  out(res)
  exit(0)
}
/* ---------- 人像遮罩用的小工具 ----------
   苹果有两种算法，各有毛病：「人」的边最细，但白袖子、半个肩膀会整块不见；「主体」整块是实的，但会把头发旁边的暗墙、椅子也吃进去。
   所以两个合起来：里面用主体填实，边用「人」画；「人」说不准的地方才让主体接手。头再切大一次来看，头发才准 */
let FL = vImage_Flags(kvImageDoNotTile)   // 单线程：出片时电脑还能做别的事
enum T {   // 查表：0–255 → 0–255
  static func ramp(_ a: Double, _ b: Double) -> [UInt8] { (0..<256).map { UInt8(max(0, min(255, ((Double($0) / 255 - a) / (b - a) * 255).rounded(.toNearestOrEven)))) } }   // 刚好 .5 的收到偶数，跟工作台一样
  static func on(_ a: Int, _ b: Int = 255) -> [UInt8] { (0..<256).map { $0 >= a && $0 <= b ? 255 : 0 } }   // 只收数字，不收闭包：几张表写在同一行时，Swift 6.4 会把每个闭包都当成第一个，五张表变成同一张
  static let not: [UInt8] = (0..<256).map { UInt8(255 - $0) }
  static let half = on(128), sure = on(205), vague = on(28, 227), faint = on(77), much = on(97), wholly = on(243)
  static let clean = ramp(0.06, 0.95), clear = ramp(0.12, 0.3)
  static let seen: [UInt8] = (0..<256).map { UInt8(min(255, 16 * $0)) }
  static let video: [UInt8] = (0..<256).map { UInt8((16 + Double($0) * 219 / 255).rounded()) }
  static let steep = ramp(0.955, 1), alike = on(0, 4), equal = on(0, 2), other = on(5), bare = on(0, 19), still = on(0, 6), jumped = on(71)
  static let cut = ramp(0.4, 0.65).map { 255 - $0 }, own = ramp(0.1, 0.4), rim = ramp(0.25, 0.55)   // 拿掉以后旁边留多少、「人」自己画的边
  static func vote(_ a: Int, _ b: Int = 255) -> [UInt8] { (0..<256).map { $0 >= a && $0 <= b ? 23 : 0 } }   // 前后五格加自己，十一票里的一票
  static let certain = on(250), firm = on(231), waver = on(77, 230), alone = on(0, 23), few = on(0, 45), voice = vote(0), once = vote(128), doubt = vote(0, 249)
  static func least(_ k: Double) -> [UInt8] { (0..<256).map { Double($0) >= 255 * k ? 255 : 0 } }
  static func under(_ k: Double) -> [UInt8] { (0..<256).map { Double($0) >= 255 * k ? 0 : 255 } }
}
final class Plane {   // 一格、一个通道；deep 是 4 的是小彩图（蓝绿红，最后一个通道空着用）
  let w: Int, h: Int, n: Int, p: UnsafeMutablePointer<UInt8>
  init(_ w: Int, _ h: Int, _ deep: Int = 1) { self.w = max(1, w); self.h = max(1, h); n = self.w * self.h * deep; p = .allocate(capacity: n); p.initialize(repeating: 0, count: n) }
  deinit { p.deallocate() }
  var b: vImage_Buffer { vImage_Buffer(data: p, height: vImagePixelCount(h), width: vImagePixelCount(w), rowBytes: n / h) }
  var white: Int { var n = 0; for i in 0..<(w * h) { n += p[i] == 255 ? 1 : 0 }; return n }
  var any: Bool { for i in stride(from: 0, to: w * h, by: 7) where p[i] > 127 { return true }; return false }
}
func made(_ w: Int, _ h: Int, _ deep: Int = 1, _ f: (inout vImage_Buffer) -> vImage_Error) -> Plane { let o = Plane(w, h, deep); var b = o.b; if f(&b) != kvImageNoError { fail("遮罩算不出来") }; return o }
func size(_ a: vImage_Buffer, _ w: Int, _ h: Int) -> Plane { var x = a; return made(w, h) { vImageScale_Planar8(&x, &$0, nil, FL) } }
func size(_ a: Plane, _ w: Int, _ h: Int) -> Plane { size(a.b, w, h) }
func grow(_ a: Plane, _ r: Int) -> Plane { var x = a.b; let k = vImagePixelCount(2 * r + 1); return made(a.w, a.h) { vImageMax_Planar8(&x, &$0, nil, 0, 0, k, k, FL) } }
func shrink(_ a: Plane, _ r: Int) -> Plane { var x = a.b; let k = vImagePixelCount(2 * r + 1); return made(a.w, a.h) { vImageMin_Planar8(&x, &$0, nil, 0, 0, k, k, FL) } }
func soft(_ a: Plane, _ r: Int) -> Plane { var x = a.b; let k = UInt32(2 * r + 1); return made(a.w, a.h) { vImageTentConvolve_Planar8(&x, &$0, nil, 0, 0, k, k, 0, FL | vImage_Flags(kvImageEdgeExtend)) } }
func curve(_ a: Plane, _ t: [UInt8]) -> Plane { var x = a.b; return made(a.w, a.h) { vImageTableLookUp_Planar8(&x, &$0, t, FL) } }
func times(_ a: Plane, _ c: Plane) -> Plane { var x = a.b, y = c.b; return made(a.w, a.h) { vImagePremultiplyData_Planar8(&x, &y, &$0, FL) } }
func least(_ a: Plane, _ c: Plane) -> Plane { var x = a.b, y = c.b; return made(a.w, a.h) { vImageClipToAlpha_Planar8(&x, &y, &$0, FL) } }
func share(_ a: Plane, _ c: Plane) -> Plane { var x = a.b, y = c.b; return made(a.w, a.h) { vImageUnpremultiplyData_Planar8(&x, &y, &$0, FL) } }
func over(_ a: Plane, _ c: Plane, _ t: Plane? = nil) -> Plane { var x = a.b, y = c.b, z = (t ?? a).b; return made(a.w, a.h) { vImagePremultipliedAlphaBlend_Planar8(&x, &z, &y, &$0, FL) } }
func mix(_ a: Plane, _ c: Plane, _ t: Plane) -> Plane { over(times(a, t), c, t) }   // t 白的地方用 a，黑的地方用 c
func less(_ a: Plane, _ c: Plane) -> Plane { curve(over(curve(a, T.not), c, Plane(c.w, c.h)), T.not) }   // a 减掉 c
func pack(_ a: Plane) -> Data {   // 遮罩放着等的时候只占二十分之一
  let d = Data(bytesNoCopy: a.p, count: a.n, deallocator: .none)
  guard let z = try? (d as NSData).compressed(using: .lz4) else { fail("遮罩存不下") }
  return Data(referencing: z)
}
func plain(_ z: Data, _ w: Int, _ h: Int) -> Plane? {
  guard let d = try? (z as NSData).decompressed(using: .lz4), d.length == w * h else { return nil }
  let m = Plane(w, h); memcpy(m.p, d.bytes, w * h); return m
}
func seal(_ a: Plane, _ r: Int) -> Plane { curve(soft(curve(soft(a, r), T.ramp(0.12, 0.13)), r), T.ramp(0.87, 0.88)) }   // 补缺口，角是圆的
func paste(_ a: Plane, _ onto: Plane, _ x: Int, _ y: Int, _ t: Plane) {
  let top = times(a, t); defer { withExtendedLifetime(top) {} }; var u = top.b, z = t.b
  var there = vImage_Buffer(data: onto.p + y * onto.w + x, height: vImagePixelCount(a.h), width: vImagePixelCount(a.w), rowBytes: onto.w), same = there
  vImagePremultipliedAlphaBlend_Planar8(&u, &z, &there, &same, FL)
}
func small(_ w: Int, _ h: Int) -> (Int, Int) { let k = 270 / Double(min(w, h)), up = { (n: Int) in Int((Double(n) * k - 1e-6).rounded(.up)) }; return (up(w), up(h)) }   // 往上收：切头那一块的高是去掉小数的，四舍五入会少一行，跟工作台不一样
func small(_ a: Plane) -> (Int, Int) { small(a.w, a.h) }
/* 小彩图：看画面本身长什么样 */
func photo(_ a: vImage_Buffer, _ w: Int, _ h: Int) -> Plane { var x = a; return made(w, h, 4) { vImageScale_ARGB8888(&x, &$0, nil, FL) } }
func wide(_ a: Plane, _ f: (inout vImage_Buffer, inout vImage_Buffer) -> vImage_Error) -> Plane { var x = a.b; return made(a.w, a.h, 4) { f(&x, &$0) } }
func mark(_ a: Plane, _ m: Plane) -> Plane { var x = m.b, y = a.b; return made(a.w, a.h, 4) { vImageOverwriteChannels_ARGB8888(&x, &y, &$0, 1, FL) } }
func last(_ a: Plane) -> Plane { var x = a.b; return made(a.w, a.h) { vImageExtractChannel_ARGB8888(&x, &$0, 3, FL) } }
func lay(_ a: Plane, _ c: Plane) -> Plane { var x = a.b, y = c.b; return made(a.w, a.h, 4) { vImagePremultipliedAlphaBlend_BGRA8888(&x, &y, &$0, FL) } }
func upon(_ a: Plane, _ c: Plane, _ t: Plane) -> Plane { lay(wide(mark(a, t)) { vImagePremultiplyData_RGBA8888(&$0, &$1, FL) }, c) }   // t 白的地方是 a，黑的地方是 c
func around(_ a: Plane, _ m: Plane) -> (Plane, Plane) {   // m 白的地方的颜色往旁边带开，和带到了哪里
  var c = a, q = m
  for r in [12, 18] {
    let k = UInt32(2 * r + 1)
    c = wide(mark(c, q)) { vImagePremultiplyData_RGBA8888(&$0, &$1, FL) }
    c = wide(c) { vImageTentConvolve_ARGB8888(&$0, &$1, nil, 0, 0, k, k, nil, FL | vImage_Flags(kvImageEdgeExtend)) }
    q = curve(last(c), T.seen)
    c = wide(c) { vImageUnpremultiplyData_RGBA8888(&$0, &$1, FL) }
  }
  return (c, q)
}
func apart(_ a: Plane, _ c: Plane) -> Plane {   // 两张差多少：三个颜色加起来，510 是白
  let o = Plane(a.w, a.h)
  for i in 0..<(a.w * a.h) { var s = 0; for k in 4 * i..<4 * i + 3 { s += abs(Int(a.p[k]) - Int(c.p[k])) }; o.p[i] = UInt8(min(255, (s + 1) / 2)) }
  return o
}
func reach(_ c: Plane) -> (Plane, Plane) { (wide(c) { vImageMax_ARGB8888(&$0, &$1, nil, 0, 0, 3, 3, FL) }, wide(c) { vImageMin_ARGB8888(&$0, &$1, nil, 0, 0, 3, 3, FL) }) }   // 旁边一点里有的颜色，最亮到最暗
func moved(_ a: Plane, _ r: (Plane, Plane)) -> Plane {   // 同上，手震一点点不算：旁边一点里有这个颜色就当没变
  let (hi, lo) = r, o = Plane(a.w, a.h)
  for i in 0..<(a.w * a.h) { var s = 0; for k in 4 * i..<4 * i + 3 { let x = Int(a.p[k]); s += max(0, x - Int(hi.p[k]), Int(lo.p[k]) - x) }; o.p[i] = UInt8(min(255, (s + 1) / 2)) }
  return o
}
func moved(_ a: Plane, _ c: Plane) -> Plane { moved(a, reach(c)) }
func floats(_ a: Plane) -> [Float] { var o = [Float](repeating: 0, count: a.n); vDSP_vfltu8(a.p, 1, &o, 1, vDSP_Length(a.n)); return o }
func bareWall(_ all: [Plane], _ where_: [Plane]) -> [Float] {   // 人后面那面空的墙：每一格只取没有人的地方，平均起来
  let n = where_[0].n; var total = [Float](repeating: 0, count: 4 * n)
  total.withUnsafeMutableBufferPointer { q in
    let t = q.baseAddress!
    for (a, m) in zip(all, where_) { vDSP_vadd(floats(wide(mark(a, m)) { vImagePremultiplyData_RGBA8888(&$0, &$1, FL) }), 1, t, 1, t, 1, vDSP_Length(4 * n)) }
    var few: Float = 0.01, white: Float = 255
    vDSP_vsadd(t + 3, 4, &few, t + 3, 4, vDSP_Length(n))
    for k in 0..<3 { vDSP_vdiv(t + 3, 4, t + k, 4, t + k, 4, vDSP_Length(n)) }
    vDSP_vsmul(t, 1, &white, t, 1, vDSP_Length(4 * n))
  }
  return total
}
func apart(_ a: Plane, _ c: [Float]) -> Plane {   // 跟那面墙差多少
  let n = a.w * a.h; var x = floats(a), d = [Float](repeating: 0, count: n)
  x.withUnsafeMutableBufferPointer { q in
    let x = q.baseAddress!
    vDSP_vsub(c, 1, x, 1, x, 1, vDSP_Length(4 * n)); vDSP_vabs(x, 1, x, 1, vDSP_Length(4 * n))
    d.withUnsafeMutableBufferPointer { vDSP_vadd(x, 4, x + 1, 4, $0.baseAddress!, 1, vDSP_Length(n)); vDSP_vadd(x + 2, 4, $0.baseAddress!, 1, $0.baseAddress!, 1, vDSP_Length(n)) }
  }
  return d.withUnsafeMutableBytes { q in
    var u = vImage_Buffer(data: q.baseAddress!, height: vImagePixelCount(a.h), width: vImagePixelCount(a.w), rowBytes: 4 * a.w)
    return made(a.w, a.h) { vImageConvert_PlanarFtoPlanar8(&u, &$0, 510, 0, FL) }
  }
}
/* 两份说法不同的地方，画面自己看得出谁对：旁边肯定是人的颜色叠在旁边肯定是墙的颜色上，照两份各叠一次，像原画面的那一份才对。
   三份答案都是「主体把墙也吃进去了」：看得出来的、很像的、完全没有疑问的 */
func proven(_ c: Plane, _ person: Plane, _ subject: Plane) -> [Plane] {
  let p = size(person, c.w, c.h), s = size(subject, c.w, c.h), q = curve(p, T.not), r = curve(s, T.not)
  let (front, near) = around(c, shrink(curve(least(p, s), T.wholly), 1)), (behind, far) = around(c, shrink(curve(least(q, r), T.wholly), 1))
  let split = times(q, s), much = soft(split, 3), off = { (m: Plane) in share(soft(times(apart(c, upon(front, behind, m)), split), 3), much) }
  let mine = off(p), other = off(s), known = times(least(near, far), curve(much, T.ramp(0.02, 0.08))), less = share(mine, other), (w, h) = small(person)
  let one = { (a: Double, b: Double, u: Double, v: Double) in size(times(times(curve(less, T.ramp(a, b)), curve(other, T.ramp(u / 510, v / 510))), known), w, h) }
  return [one(0.6, 0.47, 90, 115), one(0.42, 0.3, 150, 200), one(0.32, 0.22, 150, 200)]
}
/* 每张脸的上面和两旁：一份到嘴为止，一份只到眼睛。脸的中心和宽，用小图的点数 */
func beside(_ faces: [(Double, Double, Double)], _ w: Int, _ h: Int) -> [Plane] {
  let cut = { (v: Double, n: Int) in max(0, min(n, Int(v.rounded()))) }
  return [0.3, -0.15].map { low in
    let o = Plane(w, h)
    for (x, y, f) in faces {
      let l = cut(x - 1.6 * f, w), r = cut(x + 1.6 * f, w), top = cut(y - 2.4 * f, h)
      if r > l { for j in top..<max(top, cut(y + low * f, h)) { memset(o.p + j * w + l, 255, r - l) } }
    }
    return soft(o, 10)
  }
}

func join(_ person: Plane, _ subject: Plane, _ people: Plane?, _ shown: [Plane]? = nil, _ hair: [Plane]? = nil, _ gap: Plane? = nil) -> Plane {
  let (w, h) = small(person), p = size(person, w, h)
  let whole = curve(size(subject, w, h), T.half), deep = shrink(whole, 7), seen = soft(deep, 20)
  var sound = curve(share(soft(times(p, deep), 20), seen), T.ramp(0.74, 0.92))
  sound = over(sound, curve(seen, T.ramp(0.1, 0.03)))
  let patchy = curve(soft(curve(p, T.vague), 5), T.ramp(0.45, 0.7))
  var trust = times(times(sound, curve(patchy, T.not)), grow(whole, 8))
  if let q = people, case var lone = times(times(shrink(curve(p, T.sure), 4), curve(grow(whole, 3), T.not)), q), lone.white > 0 {   // 主体漏掉的另一个人。要真的认到有人才算：「人」会把红沙发当成皮肤
    let shape = curve(p, T.faint)
    for _ in 0..<8 { lone = times(grow(lone, 6), shape) }
    trust = over(trust, grow(lone, 4))
  }
  trust = times(trust, curve(soft(deep, 2), T.not))
  if let z = shown, let at = hair.map({ q in gap.map { over(q[0], $0) } ?? q[0] }) ?? gap {
    // 手肘和身体中间的空隙，多深都照「人」画，但旁边大半要认得出是人，而且要在那里一阵子；发丝会动、又细，一格一格看，旁边认得出一点就够
    let full = share(soft(times(p, whole), 20), soft(whole, 20))
    var wall = times(times(z[0], at), times(curve(full, T.ramp(0.6, 0.75)), curve(sound, T.ramp(0.15, 0.35))))
    if let q = hair { for (a, b, c) in [(z[1], q[1], T.ramp(0.12, 0.26)), (z[2], q[0], T.ramp(0.3, 0.42))] { wall = over(times(times(a, b), curve(full, c)), wall) } }   // 眼睛以上几乎不会有手：离得远的单根头发在那里也看
    trust = over(wall, trust)
  }
  return shrink(curve(mix(person, subject, size(soft(trust, 2), person.w, person.h)), T.clean), 1)   // 两种边都多吃墙约一点，往里收一点
}
struct Answer { var masks: [Plane]; let person: Int, subject: Int }
func mattes(_ person: Plane, _ subject: Plane?, _ heads: [Head], _ people: Plane?, _ shown: [Plane]? = nil, _ hair: [Plane]? = nil, _ gap: Plane? = nil, _ wide: Bool = true) -> Answer {
  let (w, h) = small(person), body = curve(size(person, w, h), T.half)
  let full = { (a: Plane) in size(soft(a, 2), person.w, person.h) }
  let n = body.white, m = subject.map { curve(size($0, w, h), T.half).white } ?? 0
  let o: Plane
  if let s = subject, m * 5 >= n * 2 { o = join(person, wide ? s : times(s, full(seal(body, 30))), people, shown, hair, gap) }   // 宽：连椅子、电脑；紧：只到人身边
  else { o = join(person, full(seal(body, 6)), people) }                                                                // 旧系统没有「主体」，或这一格漏了
  for x in heads {
    let (p, q) = x.only(person, subject), top = x.above
    var closer = mattes(p, q, [], nil, q.map { proven(x.picture!, p, $0) }, top).masks[0]
    if let s = subject {   // 嘴以下，近看只补不拿：整张画面两份都肯定是人的（手指）不准切掉
      let firm = least(curve(x.crop(person), T.sure), curve(x.crop(s), T.sure))
      closer = over(size(times(soft(shrink(firm, 2), 1), curve(top[0], T.not)), closer.w, closer.h), closer)
    }
    if let (there, lost) = x.odd {   // 「人」有、近看主体没有：不准多过近看主体，漏掉的耳朵、手指除外
      let full = { (a: Plane) in size(soft(a, 1), closer.w, closer.h) }; var most = q!
      if let a = lost { let b = times(p, full(a)); closer = over(b, closer); most = over(b, most) }
      closer = least(closer, over(curve(full(there), T.not), most))
    }
    if x.inside(o) { paste(closer, o, x.x, x.y, x.mask) }
  }
  return Answer(masks: [o], person: n, subject: m)
}
/* 把头那一块切出来再看一次：整张画面进算法时头很小，头发上面的暗墙会被当成帽子 */
struct Head {
  let x: Int, y: Int, w: Int, h: Int, cx: Double, cy: Double, face: Double, mask: Plane
  var person: Plane! = nil, subject: Plane? = nil, picture: Plane? = nil, little: Plane? = nil, odd: (Plane, Plane?)? = nil
  init(_ cx: Double, _ cy: Double, _ f: Double, _ W: Int, _ H: Int) {
    self.cx = cx; self.cy = cy; face = f
    w = min(W, Int((2.8 * f).rounded()) / 2 * 2); h = min(H, w * 16 / 9)
    x = max(0, min(W - w, Int((cx - Double(w) / 2).rounded()))); y = max(0, min(H - h, Int((cy + 0.1 * f - Double(h) / 2).rounded())))
    let q = Plane(max(1, w / 4), max(1, h / 4)), px = (cx - Double(x)) / 4, py = (cy - Double(y)) / 4, g = f / 4
    let cut = { (v: Double, n: Int) in max(0, min(n, Int(v.rounded()))) }
    let l = cut(px - 1.15 * g, q.w), r = cut(px + 1.15 * g, q.w), t = cut(py - 1.7 * g, q.h), b = cut(py + 1.05 * g, q.h)   // 头发、耳朵、脖子；到肩膀和这一块的边以前淡掉
    if r > l && b > t { for j in t..<b { memset(q.p + j * q.w + l, 255, r - l) } }
    mask = size(soft(q, max(1, Int((0.12 * g).rounded()))), w, h)
  }
  var above: [Plane] { let (a, b) = small(w, h), k = Double(a) / Double(w); return beside([((cx - Double(x)) * k, (cy - Double(y)) * k, face * k)], a, b) }
  func crop(_ a: Plane) -> Plane { let (u, v) = small(w, h); defer { withExtendedLifetime(a) {} }; return size(vImage_Buffer(data: a.p + y * a.w + x, height: vImagePixelCount(h), width: vImagePixelCount(w), rowBytes: a.w), u, v) }
  func crop8(_ a: Plane, _ W: Int, _ H: Int) -> Plane {   // 八分之一大的那种，也切同一块
    let (g, k) = small(W, H), (u, v) = small(w, h), q = size(a, g, k); defer { withExtendedLifetime(q) {} }
    return curve(size(vImage_Buffer(data: q.p + y * g / W * g + x * g / W, height: vImagePixelCount(max(1, h * g / W)), width: vImagePixelCount(max(1, w * g / W)), rowBytes: g), u / 2, v / 2), T.half)
  }
  func along(_ a: Plane, _ W: Int, _ H: Int, _ faces: [(Double, Double, Double)], _ others: [(Double, Double, Double)]) -> Plane? {   // 另一格的四分之一大那种，这张脸移到哪里就切哪里
    let far = { (x: Double, y: Double, b: (Double, Double, Double)) in max(abs(b.0 - x), abs(b.1 - y)) }
    guard let me = faces.min(by: { far(cx, cy, $0) < far(cx, cy, $1) }), let it = others.min(by: { far(me.0, me.1, $0) < far(me.0, me.1, $1) }), far(me.0, me.1, it) <= me.2 else { return nil }
    let at = { (v: Int, a: Double, b: Double, room: Int) in max(0, min(room, Int((Double(v) + b - a).rounded(.toNearestOrEven)))) }
    let g = a.w, i = at(x, me.0, it.0, W - w) * g / W, j = at(y, me.1, it.1, H - h) * g / W, (u, v) = small(w, h); defer { withExtendedLifetime(a) {} }
    return size(vImage_Buffer(data: a.p + j * g + i, height: vImagePixelCount(max(1, h * g / W)), width: vImagePixelCount(max(1, w * g / W)), rowBytes: g), u, v)
  }
  func only(_ person: Plane, _ subject: Plane?) -> (Plane, Plane?) {   // 近看的两份，不要旁边另一个人：整张画面完全不认识的实心东西拿掉
    let (a, b) = small(w, h); var known = curve(crop(person), T.faint)
    if let s = subject { known = over(curve(crop(s), T.faint), known) }
    let cut = { (v: Plane) -> Plane in
      let new = shrink(times(curve(size(v, a, b), T.half), curve(grow(known, 3), T.not)), 6)
      if new.white == 0 { return v }
      return times(v, size(curve(soft(times(grow(new, 16), curve(grow(known, 1), T.not)), 2), T.not), v.w, v.h))
    }
    return (cut(self.person), self.subject.map(cut))
  }
  func near(_ a: Double, _ b: Double, _ f: Double) -> Bool { max(abs(a - cx), abs(b - cy)) < 0.15 * face && f / face > 0.85 && f / face < 1.18 }   // 脸真的移开才换位置，不然边会抖
  func inside(_ a: Plane) -> Bool {   // 整张画面里不算进来的路人，不能只剩一个头
    var n = 0
    for i in [-0.25, 0, 0.25] { for j in [-0.25, 0, 0.25] { let u = Int(cx + i * face), v = Int(cy + j * face); if u >= 0 && u < a.w && v >= 0 && v < a.h && a.p[v * a.w + u] > 127 { n += 1 } } }
    return n >= 6
  }
}
/* 看前后几格：抱枕只出现几格、电脑只不见几格这种闪，拿掉或补回。不做前后平均，手一快会拖影 */
struct Cells {   // 画面分成 60x108 小格，一格一位，一行从新的一个数开始
  let w: Int, h: Int, k: Int; var v: [UInt64]
  init(_ w: Int, _ h: Int) { self.w = w; self.h = h; k = (w + 63) / 64; v = [UInt64](repeating: 0, count: k * h) }
  init(_ a: Plane, _ w: Int, _ h: Int, _ ok: (UInt8) -> Bool = { $0 > 110 }) {
    self.init(w, h); let q = size(a, w, h)
    for y in 0..<h { for x in 0..<w where ok(q.p[y * w + x]) { v[y * k + x >> 6] |= 1 << UInt64(x & 63) } }
  }
  var n: Int { from(0) }
  var any: Bool { v.contains { $0 != 0 } }
  func from(_ row: Int) -> Int { var s = 0; for i in min(h, row) * k..<v.count { s += v[i].nonzeroBitCount }; return s }
  private func with(_ o: Cells, _ f: (UInt64, UInt64) -> UInt64) -> Cells { var r = self; for i in 0..<v.count { r.v[i] = f(v[i], o.v[i]) }; return r }
  static func & (a: Cells, b: Cells) -> Cells { a.with(b) { $0 & $1 } }
  static func | (a: Cells, b: Cells) -> Cells { a.with(b) { $0 | $1 } }
  static func - (a: Cells, b: Cells) -> Cells { a.with(b) { $0 & ~$1 } }
  var spread: Cells {   // 连旁边一格
    var a = self, r = self; let end: UInt64 = w % 64 == 0 ? ~0 : 1 << UInt64(w % 64) - 1
    for i in 0..<v.count {
      let j = i % k; a.v[i] = v[i] | v[i] << 1 | v[i] >> 1 | (j > 0 ? v[i - 1] >> 63 : 0) | (j < k - 1 ? v[i + 1] << 63 : 0)
      if j == k - 1 { a.v[i] &= end }
    }
    for i in 0..<v.count { r.v[i] = a.v[i] | (i >= k ? a.v[i - k] : 0) | (i + k < v.count ? a.v[i + k] : 0) }
    return r
  }
  func pieces(_ few: Int = 6) -> [Cells] {   // 连在一起的一块一块，碎屑不要
    var left = self, r: [Cells] = []
    while let i = left.v.firstIndex(where: { $0 != 0 }) {
      var one = Cells(w, h), was = one; one.v[i] = left.v[i] & (0 &- left.v[i])
      while one.v != was.v { was = one; one = was.spread & left }
      left = left - one; if one.n >= few { r.append(one) }
    }
    return r
  }
  var inner: Cells {   // 不算贴着画面边的
    var o = self; for y in 0..<h { for x in 0..<w where x < 2 || x > w - 3 || y < 2 || y > h - 3 { o.v[y * k + x >> 6] &= ~(1 << UInt64(x & 63)) } }
    return o
  }
  var each: [(Int, Int)] { var o: [(Int, Int)] = []; for y in 0..<h { for x in 0..<w where v[y * k + x >> 6] >> UInt64(x & 63) & 1 == 1 { o.append((x, y)) } }; return o }
  func plane(_ a: Int, _ b: Int) -> Plane { let q = Plane(w, h); for y in 0..<h { for x in 0..<w where v[y * k + x >> 6] >> UInt64(x & 63) & 1 == 1 { q.p[y * w + x] = 255 } }; return size(q, a, b) }
}
func grid(_ W: Int, _ H: Int) -> (Int, Int) { let k = min(W, H), row = { (n: Int) in (n * 60 / k + 3) / 4 * 4 }; return (row(W), row(H)) }   // 1080x1920 是 60x108 格，跟工作台一样
final class Still {   // 镜头还没完的一格：遮罩压着放，另外留小小一份给整个镜头投票
  let t: CMTime, W: Int, H: Int, gw: Int, gh: Int, picture: Plane, small_: [Plane], faces: [(Double, Double, Double)]
  let person: Data, subject: Data?, people: (Data, Int, Int)?, heads: [(Head, Data, Data?)]
  var wall: Plane?, near: Plane?, rim: Plane?, firm: Plane?, back: Plane?            // 拿掉的、它旁边、贴着人的一圈、一直是人的、主体漏掉一下的
  var said: (Plane, Plane, Plane)! = nil, new: Plane! = nil, there: Plane! = nil, things: [(Cells, Bool)] = []
  init(_ pb: CVPixelBuffer, _ f: Seen, _ t: CMTime) {
    self.t = t; W = f.person.w; H = f.person.h; faces = f.faces; (gw, gh) = grid(W, H)
    CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    let s = CVPixelBufferGetBytesPerRow(pb), base = CVPixelBufferGetBaseAddress(pb)!
    let look = { (x: Int, y: Int, u: Int, v: Int) -> Plane in let (m, n) = small(u, v); return photo(vImage_Buffer(data: base + y * s + x * 4, height: vImagePixelCount(v), width: vImagePixelCount(u), rowBytes: s), m / 2, n / 2) }
    let c = look(0, 0, W, H); picture = c
    small_ = [f.person, f.subject].compactMap { $0.map { size($0, c.w, c.h) } }
    person = pack(f.person); subject = f.subject.map(pack); people = f.people.map { (pack($0), $0.w, $0.h) }
    heads = f.heads.map { var x = $0; x.picture = look(x.x, x.y, x.w, x.h); let a = pack(x.person), b = x.subject.map(pack); x.person = nil; x.subject = nil; return (x, a, b) }
  }
  /* 照决定好的打开：不是他的拿掉，漏掉的补回 */
  func open() -> Frame {
    let read = { (z: Data, w: Int, h: Int) -> Plane in guard let a = plain(z, w, h) else { fail("遮罩读不回来") }; return a }
    var p = read(person, W, H), s = subject.map { read($0, W, H) }
    var hs = heads.map { (x, a, b) -> Head in var x = x; x.person = read(a, x.w, x.h); x.subject = b.map { read($0, x.w, x.h) }; return x }
    if let q = wall, let n = near, let m = rim {
      (p, s) = without(p, s, q, n, m)
      for i in hs.indices { let part = hs[i].crop8(q, W, H); if part.white > 0 { (hs[i].person, hs[i].subject) = without(hs[i].person, hs[i].subject, part, hs[i].crop8(n, W, H), hs[i].crop8(m, W, H)) } }
    }
    let full = { (a: Plane) in size(soft(a, 1), self.W, self.H) }
    if let q = firm { s = s.map { over(times(curve(p, T.clear), full(grow(q, 1))), $0) } }
    if let q = back { s = s.map { over(full(q), $0) } }
    return Frame(picture, p, s, hs, people.map { read($0.0, $0.1, $0.2) }, faces, t)
  }
  private func without(_ person: Plane, _ subject: Plane?, _ wall: Plane, _ near: Plane, _ rim: Plane) -> (Plane, Plane?) {   // 「人」也被骗的东西旁边，只留它完全没有疑问的
    var p = person, s = subject; let full = { (a: Plane) in size(soft(a, 1), person.w, person.h) }
    let fooled = shrink(least(curve(size(p, wall.w, wall.h), T.faint), wall), 1)
    if fooled.white > 0 {
      let beside = full(least(near, grow(fooled, 5))), sure = curve(p, T.steep)
      p = mix(sure, p, beside); s = s.map { mix(least(sure, $0), $0, beside) }
    }
    let own = times(curve(p, T.own), curve(size(rim, person.w, person.h), T.rim)), left = over(own, curve(full(wall), T.cut))
    return (times(p, left), s.map { times($0, left) })
  }
}
final class Frame {
  var person: Plane, subject: Plane?, heads: [Head], people: Plane?, hair: [Plane]?, shown: [Plane]?, picture: Plane?, little: Plane?, done: Answer? = nil, low: [Plane?] = []
  let t: CMTime, gw: Int, gh: Int, chin: Int, faces: [(Double, Double, Double)]
  var on: Cells, solid: Cells, extra: Cells, only: Cells, sure: Cells, both: Cells, gap: Cells, kept: Cells   // 有人的、很实的、只有主体说有的、只有人说有的、其中很肯定的、两份都肯定的、画面证实的空隙、决定照人补的
  init(_ c: Plane, _ person: Plane, _ subject: Plane?, _ heads: [Head], _ people: Plane?, _ faces: [(Double, Double, Double)], _ t: CMTime) {
    self.t = t; self.person = person; self.subject = subject; self.people = people; self.faces = faces; picture = c
    self.heads = heads.map { var x = $0; let (u, v) = small(x.w, x.h); x.little = size(x.person, u, v); return x }
    let W = person.w, H = person.h, k = min(W, H), (w, h) = small(W, H), (a, b) = grid(W, H)
    gw = a; gh = b
    let g = Double(w) / Double(W)
    hair = faces.isEmpty ? nil : beside(faces.map { ($0.0 * g, $0.1 * g, $0.2 * g) }, w, h)
    chin = faces.first.map { max(0, min(b, Int(($0.1 + 0.5 * $0.2) * 60 / Double(k)))) } ?? 0
    let p = size(person, w, h), none = Cells(a, b); little = p; var some = curve(p, T.half), full = curve(p, T.sure)
    extra = none; only = none; sure = none; both = none; gap = none; kept = none; shown = nil
    if let q = subject {
      let s = size(q, w, h), whole = curve(s, T.half), beyond = curve(grow(whole, 2), T.not), z = proven(c, person, q)
      extra = Cells(times(whole, curve(grow(some, 4), T.not)), a, b)
      only = Cells(times(curve(p, T.faint), beyond), a, b); sure = Cells(times(full, beyond), a, b)
      both = Cells(least(full, curve(s, T.sure)), a, b)
      gap = Cells(curve(times(times(z[0], whole), curve(p, T.not)), T.half), a, b); shown = z
      some = over(some, whole); full = over(full, whole)
    }
    on = Cells(some, a, b); solid = Cells(full, a, b)
  }
  func below(_ c: Cells) -> Bool { 2 * c.from(chin) >= c.n }   // 在下巴以下。头旁边站着的可能是另一个人
  func same(_ o: Frame, _ by: UInt8 = 6) -> Cells { Cells(moved(picture!, o.picture!), gw, gh) { $0 < by } }   // 画面跟那一格一样的地方
}
/* 最后多看一眼，照看片的人那样看。记两样，连同是第几格、盖到哪些小格：眼睛那么大的一块忽然不见或冒出来、而画面那里根本没变；
   镜头在动、没得投票的时候，人旁边一大块东西忽然不见或冒出来。碍不碍事要看字在哪里，这里还不知道 */
final class Doubt {
  var rows: [(Int, Int, Cells)] = [], at = 0, times: [Double] = []; private var last: (Plane, Plane, Cells, Cells)? = nil
  func see(_ fresh: Bool, _ picture: Plane, _ answer: Plane, _ beside: Cells?, _ t: Double = 0) {
    let now = size(answer, picture.w, picture.h), (gw, gh) = grid(answer.w, answer.h), none = Cells(gw, gh), here = beside == nil ? none : Cells(now, gw, gh)
    if let (old, before, there, other) = last, !fresh {
      let still = curve(soft(apart(old, picture), 1), T.still)
      for (a, b) in [(before, now), (now, before)] { for p in Cells(curve(least(less(a, b), still), T.jumped), gw, gh).pieces(12) { rows.append((at, 0, p)) } }
      if let q = beside { for (a, b) in [(q & here, there), (other & there, here)] { for p in (a - b.spread.spread.spread).pieces(30) { rows.append((at, 1, p)) } } }   // 手上的东西会跟着移一点
    }
    last = (picture, now, here, beside ?? none); at += 1; times.append(t)
  }
  /* 字和它的影子在的地方，人像一定要对；别的地方底下就是同一个画面，看不出来 */
  static func bad(_ rows: [(Int, Int, Cells)], _ area: Cells, _ frames: Int) -> Bool {
    var flashes = 0, near: [(Int, Int, Int)] = []
    for (n, kind, cells) in rows {
      let c = (cells & area).each
      if c.count < (kind == 1 ? 30 : 12) { continue }
      let x = c.reduce(0) { $0 + $1.0 } / c.count, y = c.reduce(0) { $0 + $1.1 } / c.count
      if near.contains(where: { n - $0.0 <= 6 && max(abs(x - $0.1), abs(y - $0.2)) <= 14 }) { continue }   // 变回来的那一下算同一次；一直闪个不停的，过了六格再算一次
      flashes += 1; near.append((n, x, y))
    }
    return flashes > 1 + frames / 90
  }
}
/* 人旁边的东西算不算他的，整个镜头只决定一次。椅子、扶手、灯，两份遮罩都会有几格算进来、有几格不算；可是它们不会动：
   从整个镜头平均挑十六格，每个地方只让画面一样的那几格投票。大部分时间是人的就一直是；不是的就一直不是，除非主体一直都有、
   而且人就围在它旁边（腿上的电脑）。手和手上的东西会动，那里每一格自己说了算。镜头自己在动就不投票：画面里没有一个地方是不动的 */
final class Shot {
  let most = 240, votes = 16, few = 10
  var f: [Still] = [], said: [(Cells, Bool)] = [], open = 0; let near = Near()
  var doubt: Doubt? { get { near.doubt } set { near.doubt = newValue } }
  func add(_ s: Still) { f.append(s) }
  /* 一格一格来：上一格拿走了才合下一格，记忆体不会堆着 */
  func ready(_ last: Bool) -> AnyIterator<(Answer, CMTime)> { AnyIterator { autoreleasepool { self.one(last) } } }
  private func one(_ last: Bool) -> (Answer, CMTime)? {
    while true {
      if let x = near.one(last && f.isEmpty) { return x }
      if open == 0 {
        guard !f.isEmpty && (last || f.count >= most) else { return nil }
        let rows = Array(f.prefix(most)), moving = !(rows.count >= few && rows.allSatisfy { $0.small_.count > 1 } && vote(rows))
        if near.wide == nil { near.wide = wide(rows); near.moving = moving }
        open = last && rows.count == f.count ? rows.count : most / 2
      }
      near.add(f.removeFirst().open()); open -= 1
    }
  }
  /* 宽还是紧，整个镜头只用一种，椅子才不会忽有忽无。看投完票剩下的 */
  func wide(_ rows: [Still]) -> Bool {
    let left = { (s: Still, a: Plane) in curve(s.wall.map { least(a, curve($0, T.not)) } ?? a, T.half).white }
    let people = rows.map { left($0, $0.small_[0]) }, subjects = rows.map { $0.small_.count > 1 ? left($0, $0.small_[1]) : 0 }
    let mid = { (v: [Int]) in Double(v.sorted()[v.count / 2]) }, body = max(1, mid(people)), jump = zip(subjects, subjects.dropFirst()).map { abs($0 - $1) }.max() ?? 0
    return mid(zip(people, subjects).map { $1 - $0 }) <= 0.9 * body && Double(jump) <= 0.15 * body && Double(subjects.max()!) <= 0.8 * Double(rows[0].picture.w * rows[0].picture.h)
  }
  private func bare(_ s: Still) -> Plane { shrink(curve(over(s.small_[0], s.small_[1]), T.bare), 1) }   // 两份都说没有人的地方
  func still(_ rows: [Still], _ at: [Int]) -> Bool {   // 镜头有没有动：两格都是墙的地方一不一样
    let first = rows[at[at.count / 2]], here = bare(first); var good = 0
    for k in at {
      let both = least(here, bare(rows[k])), same = least(both, curve(moved(first.picture, rows[k].picture), T.alike))
      if Double(same.white) >= 0.9 * Double(max(400, both.white)) { good += 1 }
    }
    return Double(good) >= 0.9 * Double(at.count)
  }
  func vote(_ rows: [Still]) -> Bool {
    let n = rows.count, count = min(n, votes), at = (0..<count).map { $0 * (n - 1) / (count - 1) }
    if !still(rows, at) { return false }
    let voice = 255 / count, once = (0..<256).map { UInt8($0 > 0 ? voice : 0) }, part = (0..<256).map { UInt8(($0 * voice + 127) / 255) }
    let none = Plane(rows[0].picture.w, rows[0].picture.h)
    let jury = at.map { (reach(rows[$0].picture), curve(rows[$0].small_[0], part), curve(rows[$0].small_[1], part)) }, empty = at.map { bare(rows[$0]) }
    let behind = bareWall(at.map { rows[$0].picture }, empty); var known = none
    for a in empty { known = over(known, curve(a, once), none) }
    let twice = T.least(1.5 * Double(voice) / 255), many = T.least(0.35 * Double(voice) * Double(count) / 255); known = curve(known, twice)
    for s in rows {
      var seen = none, person = none, subject = none
      for (r, a, b) in jury {
        let same = curve(shrink(curve(moved(s.picture, r), T.alike), 1), once)
        seen = over(seen, same, none); person = over(person, least(same, a), none); subject = over(subject, least(same, b), none)
      }
      person = share(person, seen); subject = share(subject, seen)
      let far = apart(s.picture, behind), off = soft(far, 1)
      // 会动的手旁边，画面一样的没有几格。那里也认：画面就是那面空的墙
      let wall = least(least(known, curve(off, T.equal)), least(curve(person, T.under(0.25)), curve(seen, twice)))
      s.said = (person, subject, over(curve(seen, many), wall)); s.new = curve(off, T.other); s.there = curve(far, T.other); s.things = things(s)
    }
    for k in at { said += rows[k].things }
    for s in rows { settle(s); s.said = nil; s.new = nil; s.there = nil }
    for s in rows { s.things = [] }
    return true
  }
  /* 大部分时间是人的，和不是人的。只看有足够几格能说话的地方 */
  func parts(_ s: Still) -> (Plane, Plane) {
    let (person, subject, seen) = s.said, half = least(curve(person, T.least(0.3)), curve(subject, T.least(0.9)))
    let body = least(seen, over(curve(person, T.least(0.5)), grow(shrink(half, 1), 1)))
    return (body, least(seen, curve(body, T.not)))
  }
  /* 主体多出来的一块一块，和它是不是他的：主体一直都有，而且人围住它三分之二，或「人」自己也看到一点 */
  func things(_ s: Still) -> [(Cells, Bool)] {
    let (person, subject, _) = s.said, (body, rest) = parts(s), cells = { (a: Plane) in Cells(a, s.gw, s.gh) }
    let now = curve(over(s.small_[0], s.small_[1]), T.faint), always = cells(least(rest, curve(subject, T.least(0.8)))), some = cells(least(rest, curve(person, T.least(0.15))))
    let about = cells(over(least(now, curve(rest, T.not)), body)).spread
    return cells(least(rest, curve(subject, T.least(0.3)))).pieces().map { p in
      let ring = (p.spread - p).inner
      return (p, (3 * (ring & about).n >= 2 * ring.n || 2 * (p & some).n >= p.n) && 2 * (p & always).n >= p.n)
    }
  }
  /* 这一格拿掉什么、补回什么 */
  func settle(_ s: Still) {
    let (person, subject, seen) = s.said, p = s.small_[0], q = s.small_[1]; var (body, rest) = parts(s)
    let no = { (a: Plane) in curve(a, T.not) }, cells = { (a: Plane) in Cells(a, s.gw, s.gh) }, plane = { (a: Cells) in curve(a.spread.plane(p.w, p.h), T.half) }
    var keep = Cells(s.gw, s.gh), drop = keep
    for (piece, _) in s.things {
      let votes = said.filter { 2 * (piece & $0.0).n >= piece.n }, yes = votes.filter { $0.1 }.count
      if 2 * yes > votes.count { keep = keep | piece } else { drop = drop | piece }
    }
    if keep.any { let k = plane(keep); body = over(body, k); rest = least(rest, no(k)) }
    // 不是他的，每一格都拿掉。只有几格才多出来的，拿掉那几格；头发的毛边每一格都是半个人，不碰
    let odd = over(least(curve(p, T.faint), curve(less(p, person), T.least(0.25))), curve(less(q, subject), T.least(0.3)))
    var out = least(rest, drop.any ? over(plane(drop), odd) : odd)
    // 自己一个、那里从来没有过、两份都肯定：外面伸进来的手
    let lone = cells(least(least(curve(p, T.sure), curve(q, T.sure)), least(out, curve(subject, T.under(0.2)))))
    if lone.any {
      let about = cells(over(least(curve(over(p, q), T.faint), no(rest)), s.said.0.n > 0 ? parts(s).0 : body)); var apart = Cells(s.gw, s.gh)
      for piece in cells(out).pieces(1) where 2 * (piece & lone).n >= piece.n && !(piece.spread.spread & about).any { apart = apart | piece }
      if apart.any { out = least(out, no(plane(apart))) }
    }
    // 两份都肯定、几乎从来没有过、画面又不是墙：伸到前面的手
    var hand = least(least(curve(p, T.sure), curve(q, T.sure)), s.new)
    hand = least(hand, no(least(seen, curve(over(person, subject), T.least(0.2))))); hand = no(grow(shrink(hand, 1), 1))
    out = least(out, hand)
    // 比三点还细的是边。一样东西旁边和里面剩下的，也是它的
    out = grow(shrink(out, 1), 1)
    out = over(least(grow(out, 2), rest), least(shrink(grow(out, 3), 3), no(body)))
    // 只有「人」看到、又一直不怎么相信的小东西：地板的反光
    let none = least(curve(subject, T.under(0.2)), hand), few = least(least(seen, none), least(curve(p, T.faint), curve(person, T.under(0.9))))
    let always = cells(curve(person, T.least(0.9))), there = cells(s.there)   // 沿着人的边、画面又不是墙的，是腿的边，不是反光
    let bits = cells(few).pieces(2).filter { b in let ring = (b.spread - b).inner; return b.n < 20 && !(4 * (ring & always).n >= ring.n && 2 * (b & there).n >= b.n) }
    let glint = bits.isEmpty ? nil : least(plane(bits.reduce(Cells(s.gw, s.gh)) { $0 | $1 }), none)
    if let g = glint { out = over(g, out) }
    // 一直是人的，这一格也是，形状照细的那份；主体忽然漏掉一下的，补满
    let firm = least(least(seen, grow(shrink(curve(person, T.least(0.8)), 1), 1)), curve(q, T.under(0.9)))
    let back = least(least(seen, least(curve(less(subject, q), T.least(0.3)), curve(subject, T.least(0.8)))), body)
    let any = out.white > 0
    s.wall = any ? out : nil; s.near = any ? least(grow(out, 3), no(body)) : nil; s.rim = nil
    if any {   // 小图一格八点，照它切会啃到人的边。贴着人的那一圈由「人」那份来画；它自己也被那样东西骗了、或画面根本就是墙的地方不算
      let here = curve(p, T.faint), fooled = grow(shrink(least(here, out), 1), 2), ring = least(grow(least(here, no(out)), 1), grow(out, 1))
      s.rim = least(least(ring, no(glint.map { over(fooled, $0) } ?? fooled)), s.there)
    }
    s.firm = firm.white > 0 ? firm : nil; s.back = back.white > 0 ? back : nil
  }
}
final class Near {   // 一个镜头里连续的格子
  static let none = Plane(1, 1)
  let ahead = 5, later = 3
  var f: [Frame] = [], next = 0, wide: Bool? = nil, moving = false, doubt: Doubt? = nil
  func add(_ s: Frame) { f.append(s) }
  func one(_ last: Bool) -> (Answer, CMTime)? {   // 后面几格都看到了，才答这一格
    guard next + (last ? 0 : ahead + later) < f.count else { return nil }
    let i = next
    answer(i)
    if i > 0 && i < f.count - 1 { flash(i) }
    if i > 0 { for k in f[i - 1].low.indices { _ = low(i - 1, k) }; f[i - 1].done = nil }
    if i > 1 { f[i - 2].low = [] }
    if i > ahead { f[i - ahead].picture = nil; f[i - ahead].heads = []; f[i - ahead].little = nil }
    next += 1
    doubt?.see(i == 0, f[i].picture!, f[i].done!.masks[0], moving ? f[i].extra : nil, f[i].t.seconds)
    return (f[i].done!, f[i].t)
  }
  func low(_ i: Int, _ k: Int) -> Plane {   // 答案缩小成四分之一，只缩一次
    let s = f[i], q = min(k, s.low.count - 1)
    if let a = s.low[q] { return a }
    let a = s.done!.masks[q], (w, h) = small(a), o = size(a, w, h)
    s.low[q] = o; return o
  }
  func answer(_ i: Int) {
    let s = f[i]
    if s.done != nil { return }
    steady(i)
    for k in s.heads.indices { s.heads[k].odd = odd(i, s.heads[k]) }
    let a = mattes(s.person, s.subject, s.heads, s.people, s.shown, s.hair, gap(i), wide ?? true)
    s.done = a; s.low = [Plane?](repeating: nil, count: a.masks.count)
    if i > 0 { held(i); f[i - 1].person = Near.none; f[i - 1].subject = nil }
    for k in s.heads.indices { s.heads[k].person = nil; s.heads[k].subject = nil; s.heads[k].odd = nil }   // 后面几格还要看小的那份
    s.people = nil; s.hair = nil; s.shown = nil
  }
  /* 近看的「人」有、近看的主体没有的地方，和其中哪些其实是他的。耳朵后面墙上的字、头发上面的暗墙：近看的「人」自己拿不定，就是这一格，或画面没变的旁边几格。
     路过的人：整张的「人」前后有几格拿不定。漏掉的耳朵、手指，它们一直都肯定 */
  func odd(_ i: Int, _ x: Head) -> (Plane, Plane?)? {
    guard let q = x.subject, let mine = x.little else { return nil }
    let s = f[i], W = s.person.w, H = s.person.h, w = mine.w, h = mine.h, none = Plane(w, h), whole = x.crop(s.person), subject = s.subject.map { curve(x.crop($0), T.certain) } ?? none
    var odd = least(curve(mine, T.faint), curve(curve(size(q, w, h), T.faint), T.not))
    odd = grow(shrink(least(odd, grow(over(curve(whole, T.faint), subject), 3)), 1), 1)
    if odd.white == 0 { return nil }
    var lost = least(least(curve(whole, T.firm), over(curve(mine, T.certain), subject)), grow(odd, 3))
    if lost.white > 0 {
      var seen = curve(none, T.voice), doubts = curve(mine, T.doubt), vague = none
      for j in max(0, i - ahead)..<min(f.count, i + ahead + 1) where j != i {
        if let there = x.along(f[j].little!, W, H, s.faces, f[j].faces) { vague = over(vague, curve(grow(shrink(curve(there, T.waver), 3), 3), T.once), none) }   // 边不算拿不定
        for o in f[j].heads where o.x == x.x && o.y == x.y && o.w == x.w {
          let still = curve(size(curve(soft(apart(x.picture!, o.picture!), 1), T.still), w, h), T.once)
          seen = over(seen, still, none); doubts = over(doubts, least(still, curve(o.little!, T.doubt)), none)
        }
      }
      lost = least(lost, over(curve(share(doubts, seen), T.under(0.3)), curve(seen, T.alone)))
      lost = least(lost, curve(vague, T.few))
      let most = share(soft(least(lost, odd), 9), soft(odd, 9))   // 碎屑不算
      lost = grow(shrink(least(lost, curve(most, T.least(0.6))), 1), 6)
    }
    return (grow(odd, 2), lost.white > 0 ? shrink(lost, 4) : nil)
  }
  /* 从这块往前后走，一格一格还连得上几格 */
  func run(_ i: Int, _ p: Cells, _ step: (Int, Cells) -> Cells?) -> Int {
    var n = 1
    for d in [1, -1] {
      var now = p
      for k in 1...ahead {
        let j = i + d * k
        guard j >= 0, j < f.count, let q = step(j, now) else { break }
        now = q; n += 1
      }
    }
    return n
  }
  var long: Int { min(ahead, f.count - 1) }
  func stays(_ i: Int, _ p: Cells) -> Int {   // 这块东西前后连续在几格里
    let most = 0.4 * Double(p.n)
    return run(i, p) { j, now in let q = self.f[j].on & now.spread; return Double(q.n) < most ? nil : q }
  }
  func gap(_ i: Int) -> Plane? {   // 画面证实的空隙，要在那里一阵子才算。两份自己都看到空隙的那一格也算，只要画面没变
    let s = f[i]; var there = Cells(s.gw, s.gh), same: [Int: Cells] = [:]
    for p in s.gap.pieces(1) {
      let few = 0.4 * Double(p.n); var most = p.n
      let n = run(i, p) { j, now in
        let g = self.f[j]; var q = g.gap & now.spread; most = max(most, q.n)
        if Double(q.n) < few {
          let c = same[j] ?? s.same(g); same[j] = c
          q = q | ((p - g.on) & c)
        }
        return Double(q.n) < few ? nil : q
      }
      if n > long && most > 2 { there = there | p }
    }
    if !there.any { return nil }
    let (w, h) = small(s.person); return there.spread.plane(w, h)
  }
  /* 前臂后面的大腿，主体会一直漏掉，「人」看得到形状但只有一半把握：有一格很肯定就够，之后一直算到它不在为止 */
  func beyond(_ i: Int, _ p: Cells) -> Bool {
    let n = Double(p.n)
    if !f[i].below(p) { return false }
    if i > 0 && Double((f[i - 1].kept.spread & p).n) >= 0.4 * n { return true }
    var sure = (f[i].sure & p).n
    let m = run(i, p) { j, now in
      let g = self.f[j], wide = now.spread, q = (g.on & wide) | (g.only & wide)
      if Double(q.n) < 0.4 * n { return nil }
      sure = max(sure, (g.sure & q.spread).n); return q
    }
    return m > long && Double(sure) >= 0.5 * n
  }
  func held(_ i: Int) {   // 前两格都有、画面没变、细的那份也肯定是人：不能因为另一份漏了就不见。只补一整块，不补碎屑
    let s = f[i]; var sure: Plane? = nil, same: Cells? = nil
    for k in s.done!.masks.indices {
      let both = least(low(i - 1, k), low(max(0, i - 2), k)), odd = curve(least(shrink(both, 1), curve(low(i, k), T.not)), T.much)
      if odd.white < 24 { continue }
      let a = sure ?? curve(size(s.person, both.w, both.h), T.sure), c = same ?? s.same(f[i - 1]); sure = a; same = c
      var there = Cells(s.gw, s.gh)
      for p in Cells(times(odd, a), s.gw, s.gh).pieces(1) where s.below(p) && Double((p & c).n) >= 0.8 * Double(p.n) { there = there | p }
      if !there.any { continue }
      let add = times(curve(there.spread.plane(both.w, both.h), T.much), least(both, grow(a, 1))), now = s.done!.masks[k]
      s.done!.masks[k] = over(size(soft(add, 1), now.w, now.h), now); s.low[k] = nil
    }
  }
  /* 前一格和后面三格里的一格都说有（或都说没有），中间不一样：照前后，不然手上破一个洞、暗桌子被当成人，都会闪一下。
     留 12 点给会动的边；画面自己也变了（手划过去）就不碰 */
  func flash(_ i: Int) {
    let s = f[i], no = { (a: Plane) in curve(a, T.not) }; var known: [Int: Cells] = [:]
    let same = { (j: Int, by: UInt8) -> Cells in let key = j * 256 + Int(by), c = known[key] ?? s.same(self.f[j], by); known[key] = c; return c }
    for k in s.done!.masks.indices {
      for (hole, by) in [(true, UInt8(16)), (false, UInt8(6))] {
        let look = { (j: Int) in hole ? self.low(j, k) : no(self.low(j, k)) }
        let b = look(i - 1), n = no(look(i)); var patch: Plane? = nil
        if curve(least(shrink(b, 3), n), T.much).white < 24 { continue }
        for j in i + 1..<min(f.count, i + 1 + later) {
          answer(j)
          let both = least(b, look(j)); var odd = curve(least(shrink(both, 3), n), T.much)
          if odd.white < 24 { continue }
          let still = (same(i - 1, by) & same(j, by)) - (hole ? s.gap : s.both)   // 发丝中间的墙不是洞；两份都肯定的人不是闪
          var there = Cells(s.gw, s.gh)
          for p in Cells(odd, s.gw, s.gh).pieces(2) where Double((p & still).n) >= 0.7 * Double(p.n) { there = there | p.spread }
          if !there.any { continue }
          odd = least(grow(curve(times(odd, there.plane(b.w, b.h)), T.much), 5), both)   // 补到、拿到软边为止，不留细线
          patch = patch.map { over(odd, $0) } ?? odd
        }
        if let q = patch {
          let now = s.done!.masks[k], z = size(soft(q, 1), now.w, now.h)
          s.done!.masks[k] = hole ? over(z, now) : times(now, no(z)); s.low[k] = nil
        }
      }
    }
  }
  func steady(_ i: Int) {
    let s = f[i], W = s.person.w, H = s.person.h; var flash = Cells(s.gw, s.gh), lost = flash
    for p in s.extra.pieces() where stays(i, p) <= long { flash = flash | p }
    if flash.any, let q = s.subject { s.subject = times(q, curve(flash.spread.plane(W, H), T.not)); s.extra = s.extra - flash }
    for p in s.only.pieces() where beyond(i, p) { s.kept = s.kept | p }
    if s.kept.any, let q = s.subject { s.subject = over(times(curve(s.person, T.clear), s.kept.spread.spread.plane(W, H)), q) }
    if i == 0 { return }
    let b = f[i - 1], gone = b.solid - s.solid.spread
    if gone.any {   // 上一格有、这一格没有、下面几格又有，而画面在那里根本没变：是漏掉，补回来
      let same = s.same(b)
      for p in gone.pieces() {
        let n = Double(p.n)
        if Double((p & same).n) >= 0.8 * n, (i + 1..<min(f.count, i + 4)).contains(where: { Double((f[$0].solid & p).n) >= 0.6 * n }) { lost = lost | p }
      }
    }
    if lost.any {
      let there = lost.spread.plane(W, H)
      s.person = over(times(b.person, there), s.person)
      if let q = s.subject, let r = b.subject { s.subject = over(times(r, there), q) }
      s.on = s.on | lost; s.solid = s.solid | lost; s.extra = s.extra | (lost & b.extra)
    }
  }
}
struct Take {   // 最后多看一眼记下来的，跟人像一起存：第几格、哪一种、盖到哪些小格
  static func pack(_ rows: [(Int, Int, Cells)]) -> Data {
    var d = Data("look".utf8)
    for (n, kind, c) in rows.prefix(4000) { d.append(contentsOf: [24, 16, 8, 0].map { UInt8(n >> $0 & 255) } + [UInt8(kind)]); d.append(bits(c)) }
    return small(d)
  }
  static func read(_ z: Data, _ w: Int, _ h: Int) -> [(Int, Int, Cells)]? {
    let size = 5 + bits(Cells(w, h)).count
    guard let d = large(z), d.prefix(4) == Data("look".utf8), (d.count - 4) % size == 0 else { return nil }
    return stride(from: d.startIndex + 4, to: d.endIndex, by: size).map { i in (d[i..<i + 4].reduce(0) { $0 << 8 | Int($1) }, Int(d[i + 4]), cells(d[i + 5..<i + size], w, h)) }
  }
  static func bits(_ c: Cells) -> Data { c.v.withUnsafeBytes { Data($0) } }
  static func cells(_ d: Data, _ w: Int, _ h: Int) -> Cells {
    var c = Cells(w, h); if d.count == c.v.count * 8 { _ = c.v.withUnsafeMutableBytes { d.copyBytes(to: $0) } }
    return c
  }
  static func small(_ d: Data) -> Data { guard let z = try? (d as NSData).compressed(using: .zlib) else { fail("遮罩存不下") }; return Data(referencing: z) }
  static func large(_ z: Data) -> Data? { (try? (z as NSData).decompressed(using: .zlib)).map { Data(referencing: $0) } }
}
/* 算过的人像存起来，下次同一段画面直接用。认的是那一段每一格画面本身，连同大小、格数、细或快、算法和系统的版本，差一个点就当没算过。
   档案：开头 8 个字、指纹 32、每一格（长度 4 ＋ 压缩过的遮罩）、最后多看一眼记下来的（一样写法）、整个档的校验 32。写完才换成正式名字，读的时候整个档对过才用；写不进去就算了，不影响出片 */
let MARK = Data("LGMATTE1".utf8)
final class Kept {
  let d: Data; var at = 40, note = Data()
  init?(_ f: URL, _ key: Data, _ n: Int) {
    guard let x = try? Data(contentsOf: f, options: .alwaysMapped), x.count >= 72, x.prefix(40) == MARK + key, Data(SHA256.hash(data: x.prefix(x.count - 32))) == x.suffix(32) else { return nil }
    d = x
    for _ in 0..<n { if next() == nil { return nil } }
    guard let z = next(), at == x.count - 32 else { return nil }
    note = z; at = 40
  }
  func next() -> Data? {
    guard at + 4 <= d.count - 32 else { return nil }
    let k = d[at..<at + 4].reduce(0) { $0 << 8 | Int($1) }
    guard k > 0, at + 4 + k <= d.count - 32 else { return nil }
    defer { at += 4 + k }
    return d.subdata(in: at + 4..<at + 4 + k)
  }
}
final class Keep {
  let to: URL, part: URL; var f: FileHandle?, sum = SHA256(), left: Int, room = 300_000_000
  init(_ to: URL, _ key: Data, _ n: Int) {
    let dir = to.deletingLastPathComponent(); left = n + 1
    self.to = to; part = dir.appendingPathComponent("." + UUID().uuidString + ".part")
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let free = (try? FileManager.default.attributesOfFileSystem(forPath: dir.path))?[.systemFreeSize] as? NSNumber
    if (free?.int64Value ?? 0) > 1_300_000_000, FileManager.default.createFile(atPath: part.path, contents: nil) { f = try? FileHandle(forWritingTo: part) }
    add(MARK + key)
  }
  private func add(_ x: Data) {
    guard let h = f else { return }
    room -= x.count
    do { if room < 0 { throw CocoaError(.fileWriteOutOfSpace) }; try h.write(contentsOf: x); sum.update(data: x) } catch { drop() }
  }
  func frame(_ z: Data) { let k = UInt32(z.count); add(Data([UInt8(k >> 24), UInt8(k >> 16 & 255), UInt8(k >> 8 & 255), UInt8(k & 255)])); add(z); left -= 1 }
  func close() {
    guard let h = f, left == 0 else { drop(); return }
    do { try h.write(contentsOf: Data(sum.finalize())); try h.synchronize(); try h.close(); f = nil; if rename(part.path, to.path) != 0 { drop() } } catch { drop() }
  }
  func drop() { try? f?.close(); f = nil; try? FileManager.default.removeItem(at: part) }
}
struct Seen { let person: Plane, subject: Plane?, heads: [Head], people: Plane?, faces: [(Double, Double, Double)] }
final class Eye {   // 苹果的几种识别；第一格先量速度，太慢或出错就换图形处理器，再不行才用轻的那一档
  let fine: Bool, slow: Double
  var level = VNGeneratePersonSegmentationRequest.QualityLevel.balanced, gpuP = false, gpuS = false, thing = false, closer = false, set = false, took = 0.0
  var whole: VNGeneratePersonSegmentationRequest!, near: VNGeneratePersonSegmentationRequest!, heads: [Head] = [], known: [(Double, Double, Double)] = []
  init(fine: Bool) { self.fine = fine; slow = fine ? 0.45 : 0.12 }
  var how: String { (level == .accurate ? "细" : "快") + (gpuP ? "·图形处理器" : "") + (thing ? "＋主体" : "") + (closer ? "＋近看头" : "") }
  func gpu(_ r: VNRequest) {
    #if compiler(>=5.9)
    if #available(macOS 14.0, *) { for (s, ds) in (try? r.supportedComputeStageDevices) ?? [:] { for d in ds { if case .gpu = d { r.setComputeDevice(d, for: s) } } } }
    #endif
  }
  func human(_ q: VNGeneratePersonSegmentationRequest.QualityLevel, _ g: Bool) -> VNGeneratePersonSegmentationRequest {
    let r = VNGeneratePersonSegmentationRequest(); r.qualityLevel = q; r.outputPixelFormat = kCVPixelFormatType_OneComponent8
    if g { gpu(r) }
    return r
  }
  func able(_ h: VNImageRequestHandler, _ limit: Double?, _ make: (Bool) -> VNRequest) -> Bool? {   // 第一次要载入，后面三次里最快的才是真的速度（电脑刚好很忙的那一下不算数）。答案：要不要换到图形处理器
    for g in [false, true] {
      let r = make(g)
      guard (try? h.perform([r])) != nil else { continue }
      var d = Double.infinity
      for _ in 0..<3 where d > 0.1 { let t = Date(); if (try? h.perform([r])) == nil { d = .infinity; break }; d = min(d, Date().timeIntervalSince(t)) }
      if d < (limit ?? .infinity) { took = d; return g }
    }
    return nil
  }
  func settle(_ h: VNImageRequestHandler) -> Bool {
    let ways: [(VNGeneratePersonSegmentationRequest.QualityLevel, Double?)] = fine ? [(.accurate, slow), (.balanced, slow), (.balanced, nil)] : [(.balanced, nil)]
    set = false
    for (q, l) in ways { if let g = able(h, l, { human(q, $0) }) { level = q; gpuP = g; set = true; break } }
    if !set { return false }
    let a = took; thing = false; closer = false
    #if compiler(>=5.9)
    if #available(macOS 14.0, *), let g = able(h, slow, { let r = VNGenerateForegroundInstanceMaskRequest(); if $0 { self.gpu(r) }; return r }) { gpuS = g; thing = true; closer = fine && a + took <= slow / 2 }
    #endif
    return true
  }
  func reset() { whole = human(level, gpuP); near = human(level, gpuP); heads = []; known = [] }
  func read(_ m: CVPixelBuffer, _ f: (vImage_Buffer) -> Plane) -> Plane {
    CVPixelBufferLockBaseAddress(m, .readOnly); defer { CVPixelBufferUnlockBaseAddress(m, .readOnly) }
    return f(vImage_Buffer(data: CVPixelBufferGetBaseAddress(m)!, height: vImagePixelCount(CVPixelBufferGetHeight(m)), width: vImagePixelCount(CVPixelBufferGetWidth(m)), rowBytes: CVPixelBufferGetBytesPerRow(m)))
  }
  func things(_ h: VNImageRequestHandler, _ person: Plane) -> Plane? {   // 画面里显眼的东西当中，真的是人的那几个
    #if compiler(>=5.9)
    if #available(macOS 14.0, *) {
      let r = VNGenerateForegroundInstanceMaskRequest(); if gpuS { gpu(r) }
      guard (try? h.perform([r])) != nil else { return nil }
      guard let ob = r.results?.first else { return Plane(person.w, person.h) }
      let ids = read(ob.instanceMask) { b in let o = Plane(Int(b.width), Int(b.height)); for y in 0..<o.h { memcpy(o.p + y * o.w, b.data + y * b.rowBytes, o.w) }; return o }
      let mark = size(person, ids.w, ids.h)
      var a = [Int](repeating: 0, count: 256), b = a
      for i in 0..<(ids.w * ids.h) { if mark.p[i] > 127 { a[Int(ids.p[i])] += 1 } else { b[Int(ids.p[i])] += 1 } }
      let keep = ob.allInstances.filteredIndexSet { $0 > 0 && $0 < 256 && a[$0] > 0 && a[$0] * 5 >= a[$0] + b[$0] }
      if keep.isEmpty { return Plane(person.w, person.h) }
      guard let m = try? ob.generateScaledMaskForImage(forInstances: keep, from: h), CVPixelBufferGetPixelFormatType(m) == kCVPixelFormatType_OneComponent32Float else { return nil }
      let e = read(m) { b in var x = b; return made(Int(b.width), Int(b.height)) { vImageConvert_PlanarFtoPlanar8(&x, &$0, 1, 0, FL) } }
      return e.w == person.w && e.h == person.h ? e : size(e, person.w, person.h)
    }
    #endif
    return nil
  }
  func faces(_ h: VNImageRequestHandler, _ person: Plane) -> [(Double, Double, Double)] {   // 属于这个人的脸：中心和宽，大的在前
    let r = VNDetectFaceRectanglesRequest()
    guard (try? h.perform([r])) != nil else { return [] }
    let W = Double(person.w), H = Double(person.h), S = min(W, H)
    var o: [(Double, Double, Double)] = []
    for q in (r.results ?? []).prefix(12) where q.confidence >= 0.5 {
      let b = q.boundingBox, x = Double(b.midX) * W, y = (1 - Double(b.midY)) * H, w = Double(b.width) * W
      if w >= S / 27 && x >= 0 && x < W && y >= 0 && y < H && person.p[Int(y) * person.w + Int(x)] > 127 { o.append((x, y, w)) }
    }
    return o.sorted { $0.2 > $1.2 }
  }
  func crowd(_ h: VNImageRequestHandler, _ person: Plane) -> Plane? {   // 认到人的地方涂白
    let r = VNDetectHumanRectanglesRequest()
    guard (try? h.perform([r])) != nil else { return nil }
    let (w, k) = small(person), o = Plane(w, k), cut = { (v: CGFloat, n: Int) in max(0, min(n, Int((v * CGFloat(n)).rounded()))) }
    for q in (r.results ?? []).prefix(12) where q.confidence >= 0.5 {
      let b = q.boundingBox, l = cut(b.minX, w), e = cut(b.maxX, w)
      if e > l { for y in cut(1 - b.maxY, k)..<max(cut(1 - b.maxY, k), cut(1 - b.minY, k)) { memset(o.p + y * w + l, 255, e - l) } }
    }
    return o
  }
  func look(_ pb: CVPixelBuffer, _ first: Bool, _ fresh: Bool) -> (Plane, Plane?, [(Double, Double, Double)], Plane?)? {
    let h = VNImageRequestHandler(cvPixelBuffer: pb, options: [:])
    if !set && !settle(h) { return nil }
    if fresh || whole == nil { reset() }
    let r: VNGeneratePersonSegmentationRequest = first ? whole : near
    guard (try? h.perform([r])) != nil, let m = r.results?.first?.pixelBuffer else { return nil }
    let W = CVPixelBufferGetWidth(pb), H = CVPixelBufferGetHeight(pb), p = read(m) { size($0, W, H) }
    return (p, thing ? things(h, p) : nil, first && thing ? faces(h, p) : [], first && thing ? crowd(h, p) : nil)
  }
  func frame(_ pb: CVPixelBuffer, _ fresh: Bool) -> Seen? {
    guard let q = look(pb, true, fresh) else {
      if !set { return nil }
      set = false; whole = nil                     // 中途出错：重新挑一次算法，再不行才放弃，不会悄悄交出一片黑
      guard let q = look(pb, true, true) else { return nil }
      return Seen(person: q.0, subject: q.1, heads: [], people: q.3, faces: q.2)
    }
    if !q.2.isEmpty { known = q.2 }                // 转过头、被手挡住的那几格：当脸还在原来的地方
    let near = q.2.filter { $0.2 <= Double(min(q.0.w, q.0.h)) / 3.6 }.prefix(2)
    for (x, y, f) in closer ? Array(near) : [] where f >= 0.6 * near[0].2 {
      let i = heads.firstIndex { max(abs(x - $0.cx), abs(y - $0.cy)) < 1.2 * $0.face }
      if let i = i { if heads[i].near(x, y, f) { continue }; heads.remove(at: i) }
      heads.append(Head(x, y, f, q.0.w, q.0.h)); if heads.count > 2 { heads.removeFirst() }
    }
    var views: [Head] = []
    if !heads.isEmpty {
      CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
      let s = CVPixelBufferGetBytesPerRow(pb), base = CVPixelBufferGetBaseAddress(pb)!
      for x in heads {
        var c: CVPixelBuffer?
        CVPixelBufferCreateWithBytes(nil, x.w, x.h, kCVPixelFormatType_32BGRA, base + x.y * s + x.x * 4, s, nil, nil, nil, &c)
        if let c = c, let v = look(c, false, false) { var y = x; y.person = v.0; y.subject = v.1; views.append(y) }
      }
    }
    return Seen(person: q.0, subject: q.1, heads: views, people: q.3, faces: known)
  }
}
func glance(_ pb: CVPixelBuffer) -> [UInt8] {   // 抽约六千点，看是不是换了镜头
  CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
  let w = CVPixelBufferGetWidth(pb), h = CVPixelBufferGetHeight(pb), s = CVPixelBufferGetBytesPerRow(pb), p = CVPixelBufferGetBaseAddress(pb)!.assumingMemoryBound(to: UInt8.self)
  var k = max(1, w * h / 6264) | 1; if w % k == 0 { k += 2 }
  return stride(from: 0, to: w * h, by: k).map { p[$0 / w * s + $0 % w * 4 + 1] }
}
if A[1] == "mask" {
  // lgvision mask <影片> <输出遮罩.mp4> [accurate|balanced] [开始-结束,开始-结束…] [存档夹]：每一格算出「人」在哪里（白 = 人），给「字在人后」和抠像用
  // 有给时间就只读、只算那几段（遮罩里也只有那几段的格子，前后各垫一格黑的）。遮罩每一格的时间跟影片那一格完全一样
  guard A.count >= 4 else { fail("参数不对") }
  guard let vt = asset.tracks(withMediaType: .video).first else { fail("影片没有画面") }
  let W = Int(vt.naturalSize.width), H = Int(vt.naturalSize.height)
  guard W > 63, H > 63 else { fail("影片太小") }
  var runs: [(Double, Double)] = []
  for s in (A.count >= 6 ? A[5].split(separator: ",").compactMap { let q = $0.split(separator: "-").compactMap { Double($0) }; return q.count == 2 ? (q[0], q[1]) : nil } : []).sorted(by: { $0.0 < $1.0 }) as [(Double, Double)] {
    if let l = runs.last, s.0 <= l.1 { runs[runs.count - 1].1 = max(l.1, s.1) } else { runs.append(s) }
  }
  let all = runs.isEmpty; if all { runs = [(-.infinity, .infinity)] }
  let shelf = A.count >= 7 ? URL(fileURLWithPath: A[6], isDirectory: true) : nil
  func each(_ from: Double, _ to: Double, _ kind: OSType, _ use: (CVPixelBuffer, CMTime) -> Bool) {   // 这段时间的每一格；答 false 就不用再读下去
    guard let reader = try? AVAssetReader(asset: asset) else { fail("读不了影片") }
    if to < .infinity { reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, from - 1), preferredTimescale: 90000), end: CMTime(seconds: to + 1, preferredTimescale: 90000)) }
    let ro = AVAssetReaderTrackOutput(track: vt, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kind])
    reader.add(ro); reader.startReading()
    var more = true
    while more {
      more = autoreleasepool {
        guard let sb = ro.copyNextSampleBuffer() else { return false }
        guard let pb = CMSampleBufferGetImageBuffer(sb) else { return true }
        return use(pb, CMSampleBufferGetPresentationTimeStamp(sb))
      }
    }
    if reader.status == .failed { fail("读不了影片") }
    reader.cancelReading()
  }
  let outURL = URL(fileURLWithPath: A[3])
  try? FileManager.default.removeItem(at: outURL)
  guard let writer = try? AVAssetWriter(outputURL: outURL, fileType: .mp4) else { fail("写不了遮罩档") }
  let wi = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H,
    AVVideoCompressionPropertiesKey: [AVVideoAverageBitRateKey: 8_000_000]])
  wi.expectsMediaDataInRealTime = false
  // 时间单位跟影片一样：不设的话系统用 1/600 秒，29.97 格的片会四舍五入，一半的格子变成用前一格的人像，手一快就有重影
  wi.mediaTimeScale = vt.naturalTimeScale; writer.movieTimeScale = vt.naturalTimeScale
  let ad = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: wi, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, kCVPixelBufferWidthKey as String: W, kCVPixelBufferHeightKey as String: H])
  writer.add(wi)
  writer.startWriting(); writer.startSession(atSourceTime: .zero)
  var n = 0, seen = 0
  func put(_ m: Plane?, _ t: CMTime) {
    while !wi.isReadyForMoreMediaData { if writer.status != .writing { fail("遮罩档没写好") }; usleep(2000) }
    var ob: CVPixelBuffer?
    if let pool = ad.pixelBufferPool { CVPixelBufferPoolCreatePixelBuffer(nil, pool, &ob) }
    guard let o = ob, CVPixelBufferLockBaseAddress(o, []) == kCVReturnSuccess, let y = CVPixelBufferGetBaseAddressOfPlane(o, 0), let c = CVPixelBufferGetBaseAddressOfPlane(o, 1) else { fail("遮罩档出错") }
    let ys = CVPixelBufferGetBytesPerRowOfPlane(o, 0)
    if let m = m {
      let q = m.w == W && m.h == H ? m : size(m, W, H)                             // 像素不是正方形的片，存着的大小跟看到的大小不一样
      var a = q.b, b = vImage_Buffer(data: y, height: vImagePixelCount(H), width: vImagePixelCount(W), rowBytes: ys)
      if vImageTableLookUp_Planar8(&a, &b, T.video, FL) != kvImageNoError { fail("遮罩档出错") }
      withExtendedLifetime(q) {}
    } else { memset(y, 16, ys * H) }
    memset(c, 128, CVPixelBufferGetBytesPerRowOfPlane(o, 1) * CVPixelBufferGetHeightOfPlane(o, 1))
    CVPixelBufferUnlockBaseAddress(o, [])
    if !ad.append(o, withPresentationTime: t) { fail("遮罩档没写好") }
    n += 1
  }
  let eye = Eye(fine: A.count >= 5 && A[4] == "accurate")
  // 进度大约一秒报一次。LGVISION_LIMIT 是最多算几秒：超过就停（答案 3），做完的那几段已经存着，下次接着算。整支一起算的存不了一半，看得出来不及就马上停
  let limit = Double(ProcessInfo.processInfo.environment["LGVISION_LIMIT"] ?? "") ?? .infinity, begin = Date(), long = asset.duration.seconds
  let total = max(1, Int(((all ? long : runs.reduce(0) { $0 + max(0, min($1.1, long) - max(0, $1.0)) }) * Double(vt.nominalFrameRate)).rounded()))
  var at = 0, told = Date(), quit: () -> Void = {}
  func step() {
    at += 1
    let took = Date().timeIntervalSince(begin)
    if Date().timeIntervalSince(told) > 1 { told = Date(); out(["at": min(at, total), "of": total]) }
    if took > limit || (all && at >= 60 && took > min(10, limit / 4) && took / Double(at) * Double(total) > limit) { quit(); out(["ok": false, "late": true, "msg": "这台电脑算人像太慢"]); exit(3) }
  }
  var shot: Shot? = nil, doubt = Doubt(), looks: [[Any]] = [], before = 0, last: [UInt8] = [], keep: Keep? = nil, reused = 0
  func give(_ all: Bool) { if let s = shot { for (a, t) in s.ready(all) { let m = a.masks[0]; put(m, t); keep?.frame(pack(m)); if m.any { seen += 1 } } } }   // 一格好了就写出去，不堆在记忆体里
  func finish() { give(true); shot = nil }
  // 合并遮罩、写档放在另一条线，跟苹果认下一格同时做；次序不变，最多压着两格
  let line = DispatchQueue(label: "join"), slots = DispatchSemaphore(value: 2)
  func later(_ job: @escaping () -> Void) { slots.wait(); line.async { autoreleasepool(invoking: job); slots.signal() } }
  quit = { line.sync { keep?.drop() }; writer.cancelWriting() }                    // 时间到了停下来：写到一半的都收走
  if !all { each(-1, 1, kCVPixelFormatType_32BGRA) { _, t in if t.seconds < runs[0].0 { put(nil, t) }; return false } }   // 开头那一格要在，两个档的时间才从同一个地方算起
  for (i, run) in runs.enumerated() {
    let inside = { (t: CMTime) in t.seconds >= run.0 && t.seconds <= run.1 }
    var kept: Kept? = nil, side = (W, H)             // 存着的人像是画面存着的大小
    if let shelf = shelf {
      var h = SHA256(), c = 0
      each(run.0, run.1, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange) { pb, t in
        guard inside(t) else { return t.seconds <= run.1 }
        CVPixelBufferLockBaseAddress(pb, .readOnly); defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
        side = (CVPixelBufferGetWidth(pb), CVPixelBufferGetHeight(pb))
        for q in 0..<CVPixelBufferGetPlaneCount(pb) {
          let s = CVPixelBufferGetBytesPerRowOfPlane(pb, q), b = CVPixelBufferGetBaseAddressOfPlane(pb, q)!, w = CVPixelBufferGetWidthOfPlane(pb, q) * (q + 1)
          for y in 0..<CVPixelBufferGetHeightOfPlane(pb, q) { h.update(bufferPointer: UnsafeRawBufferPointer(start: b + y * s, count: w)) }
        }
        c += 1; return true
      }
      h.update(data: Data("\(W)x\(H) \(c) \(eye.fine) ${LGVISION_VER} \(ProcessInfo.processInfo.operatingSystemVersionString)".utf8))
      let key = Data(h.finalize()), f = shelf.appendingPathComponent(hex(key) + ".matte")
      kept = Kept(f, key, c)
      if kept == nil { keep = Keep(f, key, c) } else { try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: f.path) }
    }
    each(run.0, run.1, kCVPixelFormatType_32BGRA) { pb, t in
      if !inside(t) {
        if t.seconds < run.0 { return true }
        if i + 1 == runs.count || t.seconds < runs[i + 1].0 { later { finish(); put(nil, t) } }                          // 后面垫一格黑的
        return false
      }
      if let k = kept {
        guard let z = k.next(), let m = plain(z, side.0, side.1) else { fail("存着的人像读不回来") }
        reused += 1; step(); later { put(m, t); doubt.times.append(t.seconds); if m.any { seen += 1 } }
        return true
      }
      CVBufferRemoveAllAttachments(pb)               // 跟工作台一样，照画面原本的数字算
      let now = glance(pb)
      let fresh = last.isEmpty || zip(now, last).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) } > 22 * now.count   // 整个画面一下子全变了：换镜头
      last = now
      guard let f = eye.frame(pb, fresh) else { fail("这台电脑算不出人像") }
      step()
      later {
        if fresh { finish(); shot = Shot(); shot!.doubt = doubt }
        shot!.add(Still(pb, f, t)); give(false)
      }
      return true
    }
    line.sync {
      finish()
      let (gw, gh) = grid(side.0, side.1)
      if let k = kept { guard let r = Take.read(k.note, gw, gh) else { fail("存着的人像读不回来") }; doubt.rows = r } else { keep?.frame(Take.pack(doubt.rows)); keep?.close(); keep = nil }
      for (n, kind, c) in doubt.rows.prefix(4000 - min(4000, looks.count)) where n < doubt.times.count { looks.append([doubt.times[n], before + n, kind, c.w, c.h, Take.small(Take.bits(c)).base64EncodedString()]) }
      before += doubt.times.count; doubt = Doubt()
    }
    last = []
  }
  wi.markAsFinished()
  let sem = DispatchSemaphore(value: 0)
  writer.finishWriting { sem.signal() }
  sem.wait()
  if writer.status != .completed { fail("遮罩档没写好") }
  out(["ok": true, "frames": n, "seen": seen, "kept": reused, "how": eye.set ? eye.how : "沿用", "looks": looks])
  exit(0)
}
if A[1] == "check" {
  // lgvision check <没字版> <还没盖人的成片> <遮罩的认条> <开始-结束,…>：每一句「人后」的字，看字和它的影子在的地方，人像干不干净。两支片不一样的地方就是字在的地方
  guard A.count >= 6, let raw = try? Data(contentsOf: URL(fileURLWithPath: A[4])), let card = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any], let vt = asset.tracks(withMediaType: .video).first else { fail("参数不对") }
  let rows = (card["looks"] as? [[Any]] ?? []).compactMap { q -> (Double, Int, Int, Cells)? in
    guard q.count == 6, let t = q[0] as? Double, let n = q[1] as? Int, let kind = q[2] as? Int, let w = q[3] as? Int, let h = q[4] as? Int, w > 0, h > 0, w * h < 1_000_000, let z = Data(base64Encoded: q[5] as? String ?? ""), let d = Take.large(z) else { return nil }
    return (t, n, kind, Take.cells(d, w, h))
  }
  let film = AVURLAsset(url: URL(fileURLWithPath: A[3])), W = Int(vt.naturalSize.width), H = Int(vt.naturalSize.height), (sw, sh) = small(W, H)
  let eyes = [asset, film].map { a -> AVAssetImageGenerator in let g = AVAssetImageGenerator(asset: a); g.requestedTimeToleranceBefore = .zero; g.requestedTimeToleranceAfter = .zero; return g }
  func still(_ k: Int, _ t: Double) -> Plane? {
    guard let c = try? eyes[k].copyCGImage(at: CMTime(seconds: t, preferredTimescale: 90000), actualTime: nil) else { return nil }
    let o = Plane(sw / 2, sh / 2, 4)
    guard let g = CGContext(data: o.p, width: o.w, height: o.h, bitsPerComponent: 8, bytesPerRow: 4 * o.w, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue) else { return nil }
    g.interpolationQuality = .medium; g.draw(c, in: CGRect(x: 0, y: 0, width: o.w, height: o.h)); return o
  }
  out(["ok": true, "bad": A[5].split(separator: ",").map { r -> Bool in
    let q = r.split(separator: "-").compactMap { Double($0) }
    guard q.count == 2, let some = rows.first(where: { $0.0 >= q[0] && $0.0 <= q[1] }) else { return false }     // 这一句没有记下什么，就是干净的
    let mine = rows.filter { $0.0 >= q[0] && $0.0 <= q[1] }.map { ($0.1, $0.2, $0.3) }; var area = Cells(some.3.w, some.3.h), saw = false
    for k in [0.12, 0.3, 0.5, 0.7, 0.9] {       // 字会动、会一组一组出：看五格，合起来
      let t = q[0] + k * (q[1] - q[0])
      if let a = still(0, t), let b = still(1, t) { saw = true; area = area | Cells(grow(curve(soft(apart(a, b), 1), T.on(14)), 4), area.w, area.h) }
    }
    if !saw { area = Cells(Plane(some.3.w, some.3.h), some.3.w, some.3.h) { _ in true } }       // 看不到字在哪里：当整个画面都看得到
    return Doubt.bad(mine, area, Int(((q[1] - q[0]) * Double(vt.nominalFrameRate)).rounded()))
  }])
  exit(0)
}
fail("不认识的指令：\(A[1])")
`
// 抠像用的背景素材里有没有人：有人的话抠完会变「两个人」，面板要提醒换背景
const pplDone = new Map<string, number>()
async function bgPeople($: any, p: string) {
  if (await isWin($)) return
  const st = await $.fs.stat(p).catch(() => null)
  if (!st) return
  const id = p + '|' + st.mtimeMs
  if (pplDone.has(id)) { const n0 = pplDone.get(id)!; if (n0 >= 0) emit($, { type: 'keyppl', media: p, ppl: n0 }, 'keyppl|' + p); return }   // -1 ＝正在数，数完自己会通知
  pplDone.set(id, -1)
  const bin = await visionBin($).catch(() => '')   // 先编好视觉小工具再占名额：编译要几十秒，不要卡住波形和缩图条
  if (!bin) { pplDone.delete(id); return }
  await mediaSlot()   // 一次加进很多素材：同时最多 2 个在数人，不会一口气开几十个
  try {
    const r = await $.process.run([bin, 'people', p], { timeoutMs: 60000 })
    const j = JSON.parse(String(r.stdout || '').trim().split('\n').pop() || '{}')
    const n = j && j.ok ? Number(j.n) || 0 : 0
    pplDone.set(id, n)
    emit($, { type: 'keyppl', media: p, ppl: n }, 'keyppl|' + p); await flush($)
  } catch { pplDone.delete(id) } finally { mediaFree() }
}
// 同一时间只编一次视觉小工具：大家等同一个；编完（不管成败）就放掉，下次再看版本档
let visionP: Promise<string> | null = null
async function visionBin($: any): Promise<string> {
  if (await isWin($)) throw new Error('NOWIN')
  if (!visionP) visionP = visionBuild($).finally(() => { visionP = null })
  return visionP
}
async function visionBuild($: any): Promise<string> {
  const dir = (await home($)) + '/bin', bin = dir + '/lgvision', ver = dir + '/lgvision.ver'
  const v = String(await $.fs.read(ver).catch(() => ''))
  if (v.trim() === LGVISION_VER && await $.fs.stat(bin).then(() => true).catch(() => false)) return bin
  await $.fs.write(dir + '/lgvision.swift', LGVISION_SRC)
  const r = await $.process.run(['swiftc', '-O', dir + '/lgvision.swift', '-o', bin + '.tmp'], { timeoutMs: 300000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))   // 先编到 .tmp，编好才换上：编到一半不会留下坏掉的工具
  if (r.exitCode !== 0) throw new Error('编译视觉小工具失败（要先装 Xcode 命令列工具：终端机打 xcode-select --install）：' + String(r.stderr || '').split('\n').filter((l: string) => /error/.test(l)).slice(0, 2).join(' ').slice(0, 160))
  await $.fs.rename(bin + '.tmp', bin)
  await $.fs.write(ver, LGVISION_VER)   // 换好了才写版本档
  return bin
}
/* 跟踪、智能选要看「没打码」的画面：刚出的草稿有一份没打码的 .longge_clean.mp4 */
async function visionVideo($: any, proj: string): Promise<string> {
  const st = async (f: string) => { const x = await $.fs.stat(proj + '/' + f).catch(() => null); return x ? x.mtimeMs : 0 }
  const clean = await st('.longge_clean.mp4'), draft = await st('preview_draft.mp4')
  let best = '', bt = 0
  try { for (const f of await $.fs.list(proj)) if (/^preview_v\d+\.mp4$/i.test(f.name)) { const t = await st(f.name); if (t > bt) { bt = t; best = f.name } } } catch {}
  if (draft > bt) { if (clean && clean >= draft - 900000) return proj + '/.longge_clean.mp4'; best = 'preview_draft.mp4'; bt = draft }
  return best ? proj + '/' + best : ''
}
async function visionOp($: any, raw: string) {
  let P: any
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const seq = Number(P.seq) || 0, op = String(P.vision)
  const say = async (o: any) => { emit($, { type: 'vision', op, seq, ...o }); await flush($) }
  const proj = [...projects][0]
  if (!proj) return say({ state: 'fail', msg: '还没有在剪的项目' })
  const num = (v: any) => String(Math.round((Number(v) || 0) * 10000) / 10000)
  try {
    await say({ state: 'run', msg: op === 'track' ? '跟踪中…' : '找框里有什么…' })
    const bin = await visionBin($)
    const vid = await visionVideo($, proj)
    if (!vid) return say({ state: 'fail', msg: '还没有预览影片可以看' })
    const b = P.box || {}
    const argv = op === 'track'
      ? [bin, 'track', vid, num(P.s), num(P.e), num(b.x), num(b.y), num(b.w), num(b.h)]
      : [bin, 'detect', vid, num(P.t), num(b.x), num(b.y), num(b.w), num(b.h)]
    const r = await $.process.run(argv, { timeoutMs: 600000 })
    let j: any = null
    try { j = JSON.parse(String(r.stdout || '').trim().split('\n').pop() || '') } catch {}
    if (!j || !j.ok) return say({ state: 'fail', msg: (j && j.msg) || ('视觉小工具出错：' + String(r.stderr || '').slice(0, 120)) })
    if (op === 'track') {
      // 每秒留 10 格就够顺，送回面板
      const kf: number[][] = []
      let lastT = -1
      for (const k of j.kf || []) if (k[0] - lastT >= 0.095 || k === j.kf[j.kf.length - 1]) { kf.push([k[0], k[1], k[2], k[3], k[4]]); lastT = k[0] }
      return say({ state: 'done', idx: P.idx, kf, lost: j.lost ?? null })
    }
    return say({ state: 'done', idx: P.idx, cands: j.cands || [] })
  } catch (err) {
    const m = String((err as any)?.message || err)
    return say({ state: 'fail', msg: m === 'NOWIN' ? '跟踪和智能选目前只支援 Mac（Windows 版之后做）' : m.slice(0, 200) })
  }
}
/* 画面元素（字卡、贴纸、标题、大字、图片、动画特效……）：layout.els = [{id,kind,label,t0,t1,x,y,w,h,s,r,png,hide}]
   出片程序把每个元素各画成一张透明图层（png），再照 x、y（中心在画面的比例）、w、h（s=1 时占画面的比例）、s（大小倍数）、r（旋转角度）叠上去；
   面板拿同一张图层在画面上给用户移动、缩放、转、删、复制，摆好按「一键修改」才写回、重出 */
function normEls(list: any): any[] {
  if (!Array.isArray(list)) return []
  const n = (v: any, d: number) => { const k = Number(v); return Number.isFinite(k) ? k : d }
  const seen = new Set<string>()
  return list.filter((b: any) => b && typeof b === 'object' && b.id != null && !seen.has(String(b.id)) && (seen.add(String(b.id)), true)).slice(0, 300).map((b: any) => ({
    id: String(b.id), kind: String(b.kind || '元素').slice(0, 20), label: String(b.label || b.id).slice(0, 60), t0: n(b.t0, 0), t1: n(b.t1, 0),
    x: n(b.x, 0.5), y: n(b.y, 0.5), w: n(b.w, 0.3), h: n(b.h, 0.1), s: n(b.s, 1), r: n(b.r, 0),
    png: typeof b.png === 'string' && !/^([a-zA-Z]:|\/)|\.\./.test(b.png) ? b.png.slice(0, 200) : '', hide: b.hide === true, anim: String(b.anim || b.in || '').slice(0, 20) }))
}
async function elsWithUrl($: any, proj: string, list: any[]): Promise<any[]> {
  return Promise.all(list.map(async (e: any) => {
    if (!e.png) return e
    const fp = proj + '/' + e.png
    const st: any = await $.fs.stat(fp).catch(() => null)
    return st && st.kind !== 'dir' ? { ...e, url: fileUrl(fp) + '?v=' + Math.round(Number(st.mtimeMs) || 0) } : { ...e, nopng: true }
  }))
}
/* 大字（重点大字组）：layout.big = [{id,label,t0,t1,x,y,w,h,s}]，出片程序写好、面板只改 x、y、s */
function normBig(list: any): any[] {
  if (!Array.isArray(list)) return []
  const n = (v: any, d: number) => { const k = Number(v); return Number.isFinite(k) ? k : d }
  return list.filter((b: any) => b && typeof b === 'object' && b.id != null).slice(0, 300).map((b: any) => ({
    id: String(b.id), label: String(b.label || b.id).slice(0, 60), t0: n(b.t0, 0), t1: n(b.t1, 0),
    x: n(b.x, 0.5), y: n(b.y, 0.5), w: n(b.w, 0.3), h: n(b.h, 0.1), s: n(b.s, 1) }))
}
/* 字幕位置：x、y 是字幕中心在画面的比例（0–1），s 是字的大小倍数（1 = 出片程序原本的大小） */
function normPos(p: any): any {
  if (!p || typeof p !== 'object') return null
  const c = (v: any, a: number, b: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.round(Math.max(a, Math.min(b, n)) * 1000) / 1000 : d }
  return { x: c(p.x, 0.05, 0.95, 0.5), y: c(p.y, 0.04, 0.96, 0.75), s: c(p.s, 0.4, 2.5, 1) }
}
async function layoutHasFont($: any, proj: string): Promise<boolean> {
  try { const ly = JSON.parse(String(await $.fs.read(proj + '/layout.json'))); return !!(ly && !Array.isArray(ly) && (ly.capFont || (ly.caps || ly.captions || []).some((c: any) => c && c.font))) } catch { return false }
}
/* ================= 免费开源字体（Google Fonts，SIL OFL 1.1：可以免费商用、可以放进影片） ================= */
const FONTS: { id: string, name: string, zh: string, path: string, mb: number, tag: string }[] = [
  { id: 'notosans', name: 'Noto Sans SC', zh: '思源黑体', path: 'notosanssc/NotoSansSC%5Bwght%5D.ttf', mb: 17, tag: '干净好读 · 万用' },
  { id: 'notoserif', name: 'Noto Serif SC', zh: '思源宋体', path: 'notoserifsc/NotoSerifSC%5Bwght%5D.ttf', mb: 25, tag: '文艺 · 质感' },
  { id: 'kuaile', name: 'ZCOOL KuaiLe', zh: '站酷快乐体', path: 'zcoolkuaile/ZCOOLKuaiLe-Regular.ttf', mb: 1.5, tag: '可爱 · 活泼' },
  { id: 'huangyou', name: 'ZCOOL QingKe HuangYou', zh: '站酷庆科黄油体', path: 'zcoolqingkehuangyou/ZCOOLQingKeHuangYou-Regular.ttf', mb: 8, tag: '粗 · 吸睛标题' },
  { id: 'xiaowei', name: 'ZCOOL XiaoWei', zh: '站酷小薇体', path: 'zcoolxiaowei/ZCOOLXiaoWei-Regular.ttf', mb: 6, tag: '优雅 · 宋体感' },
  { id: 'mashanzheng', name: 'Ma Shan Zheng', zh: '马善政毛笔楷书', path: 'mashanzheng/MaShanZheng-Regular.ttf', mb: 6, tag: '毛笔 · 古风' },
  { id: 'zhimangxing', name: 'Zhi Mang Xing', zh: '钟齐志莽行书', path: 'zhimangxing/ZhiMangXing-Regular.ttf', mb: 4, tag: '行书 · 潇洒' },
  { id: 'longcang', name: 'Long Cang', zh: '龙藏体', path: 'longcang/LongCang-Regular.ttf', mb: 5, tag: '手写 · 随性' },
  { id: 'liujian', name: 'Liu Jian Mao Cao', zh: '刘建毛草', path: 'liujianmaocao/LiuJianMaoCao-Regular.ttf', mb: 5, tag: '草书 · 狂放' },
  { id: 'anton', name: 'Anton', zh: 'Anton（英文）', path: 'anton/Anton-Regular.ttf', mb: 0.2, tag: '英文粗标题' },
  { id: 'bebas', name: 'Bebas Neue', zh: 'Bebas Neue（英文）', path: 'bebasneue/BebasNeue-Regular.ttf', mb: 0.1, tag: '英文窄体 · 大写' },
]
const FONT_BASE = 'https://raw.githubusercontent.com/google/fonts/main/ofl/'
function fontFile(f: { path: string }) { return '字体/' + decodeURIComponent(f.path.split('/').pop() || '') }
function normFont(f: any): any {
  if (!f || typeof f !== 'object') return null
  const name = String(f.name || '').slice(0, 80), file = String(f.file || '').slice(0, 160)
  if (!name || !/^字体\/[^/\\]+\.(ttf|otf|ttc)$/i.test(file)) return null
  return { name, file }
}
/* 给面板：字体名 + 档案位置（面板用来即时预览） */
function fontRef(proj: string, f: any): any { const n = normFont(f); return n ? { ...n, url: fileUrl(proj + '/' + n.file) } : null }
async function layoutHasPos($: any, proj: string): Promise<boolean> {
  try { const ly = JSON.parse(String(await $.fs.read(proj + '/layout.json'))); return !!(ly && !Array.isArray(ly) && (ly.capPos || (ly.caps || ly.captions || []).some((c: any) => c && c.pos))) } catch { return false }
}
async function layoutHasEls($: any, proj: string): Promise<boolean> {
  try { const ly = JSON.parse(String(await $.fs.read(proj + '/layout.json'))); return !!(ly && !Array.isArray(ly) && Array.isArray(ly.els) && ly.els.length) } catch { return false }
}
async function scriptKnows($: any, proj: string, rend: string[], re: RegExp): Promise<boolean> {
  const script = rend.find(a => /\.(py|js|mjs|sh|ps1)$/i.test(a))
  if (!script) return false
  try { return re.test(String(await $.fs.read(/^([a-zA-Z]:|\/)/.test(script) ? script : proj + '/' + script))) } catch { return false }
}
// 出片程序有没有「真的读」layout 的某个栏位：L.get('grade')、L['grade']、ly.grade，或写标记 LONGGE_GRADE_OK；整行注释不算
function readsLy(k: string): RegExp { return new RegExp(`^(?!\\s*(#|//)).*(\\b(L|LY|lay|layout|ly|LAYOUT|lo)\\s*(\\.get\\(\\s*|\\[\\s*)['"]${k}['"]|\\)\\s*\\.get\\(\\s*['"]${k}['"]|\\b(L|LY|lay|layout|ly|LAYOUT|lo)\\.${k}\\b)|LONGGE_${k.toUpperCase()}_OK`, 'm') }
/* 出片程序自己没处理调色（没有真的读 layout.grade）→ 出完后插件对整支片补套一次 */
async function gradeFallback($: any, proj: string, rend: string[], file: string, final: boolean): Promise<string> {
  let ff = ''
  try { const ly = JSON.parse(String(await $.fs.read(proj + '/layout.json'))); ff = String((ly && ly.grade && ly.grade.ff) || '') } catch {}
  if (!ff || !/^[a-z0-9_=:.,\-]+$/i.test(ff)) return ''
  const script = rend.find(a => /\.(py|js|mjs|sh|ps1)$/i.test(a))
  if (await scriptKnows($, proj, rend, readsLy('grade'))) return ''   // 只认真的读取写法，注释或 upgrade 之类的字不算
  const tmp = '.grade_tmp.mp4'
  const r = await runLong($, ['ffmpeg', '-v', 'error', '-y', '-i', file, '-vf', ff, '-c:v', 'libx264', '-preset', final ? 'medium' : 'ultrafast', '-crf', final ? '17' : '24', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', tmp], { cwd: proj, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
  if (r.exitCode !== 0) return '（调色没套上：' + String(r.stderr || '').trim().split('\n').pop()?.slice(0, 80) + '）'
  try { await $.fs.rename(proj + '/' + tmp, proj + '/' + file) } catch { return '（调色没套上）' }
  return ''
}
async function applyAuto($: any, raw: string) {
  let P: any
  try { P = JSON.parse(raw) } catch { return }
  const proj = [...projects][0]
  if (!proj) return
  const seq = Number(P.seq) || 0
  // 这批是在别的项目改的（排队等出片时 AI 换了项目）：片段、字幕的编号对不上，不能套到现在这个项目
  const nk = (k: string) => k.replace(/\\/g, '/').toLowerCase()
  if ([...(Array.isArray(P.segs) ? P.segs : []), ...(Array.isArray(P.items) ? P.items : [])].some((x: any) => x && x.key && String(x.key).includes('|') && !nk(String(x.key)).startsWith(nk(proj + '|'))) || (P.pj && nk(String(P.pj)) !== nk(proj))) { emit($, { type: 'auto', state: 'fail', final: true, seq, msg: '项目已经换了，这批改动没有套用' }); await flush($); return }
  const rend = await findRenderer($, proj)
  if (!rend) { emit($, { type: 'auto', state: 'none', final: true, seq, msg: '这个项目没有出片程序（render.py），改动等按一键改交给 AI' }); await flush($); return }
  emit($, { type: 'auto', state: 'apply', seq, msg: '照你的改动改剪辑表' }); await flush($)

  const rd = async (f: string) => { try { return JSON.parse(String(await $.fs.read(proj + '/' + f))) } catch { return null } }
  // 字幕在 captions.json、音效在 sfx.json 的旧项目：先合成一份来算，写回去时再分开（splitLy）
  const TL = await rd('timeline.json'), SF = await srcFiles($, proj), LY0 = SF.ly, EV = SF.sfx === 'sfx.json' ? SF.sx : SF.ev
  const CP = SF.cap === 'captions.json' ? SF.cp : null
  const LY: any = !CP ? LY0 : LY0 && !Array.isArray(LY0) ? { ...LY0, caps: capsOf(CP) } : capsOf(CP)
  const pk = proj + '|'
  // applied 记 {eid, ver}：面板比对版本号，送出后又改过的不会被当成已完成删掉
  const applied: { eid: number, ver: any }[] = [], left: number[] = []
  const done1 = (x: any) => { applied.push({ eid: Number(x.eid), ver: x.ver }) }
  const items: any[] = Array.isArray(P.items) ? P.items : []

  // ---- 1. 画面片段：剪短、删除、改顺序（换素材留给 AI 挑） ----
  const segArr: any[] = Array.isArray(TL) ? TL : (TL && (TL.segs || TL.segments)) || []
  const S: any[] = Array.isArray(P.segs) ? P.segs : []
  const sIds = segIds(segArr)
  const byId = new Map(segArr.map((s: any, i: number) => [sIds[i]!, s]))
  type Plan = { t0: number, t1: number, a: number, b: number, vs: number, ve: number, N: number, len: number, del: boolean }
  const plan: Plan[] = []
  let segsOut: any[] | null = null, total = 0
  // 每个原片段都要在，可以出现两次以上（面板上按 S 切开的）
  const okSegs = S.length > 0 && S.every((x: any) => byId.has(String(x.id))) && sIds.every(id => S.some((x: any) => String(x.id) === id))
  if (okSegs) {
    const origOrder = segArr.map((s: any, i: number) => ({ s, id: sIds[i]! })).sort((a: any, b: any) => a.s.t0 - b.s.t0).map(o => o.id).join('|')
    let N = 0, changed = S.length !== segArr.length
    const out: any[] = []
    const used = new Set<string>()
    const newId = (id: string) => { if (!used.has(id)) { used.add(id); return id } let k = 2; while (used.has(id + '_' + k) || byId.has(id + '_' + k)) k++; used.add(id + '_' + k); return id + '_' + k }
    for (const x of S) {
      const s: any = byId.get(String(x.id))
      const t0 = Number(s.t0), t1 = Number(s.t1)
      let cutL = Math.max(0, Number(x.cutL) || 0), cutR = Math.max(0, Number(x.cutR) || 0)
      if (cutL < 0.05) cutL = 0
      if (cutR < 0.05) cutR = 0   // 小于 0.05 秒是面板取整的误差，不算剪
      if (x.del) { plan.push({ t0, t1, a: t0 + cutL, b: t1 - cutR, vs: +x.vs, ve: +x.ve, N, len: 0, del: true }); changed = true; continue }
      const len = Math.max(0.1, (t1 - t0) - cutL - cutR)
      const ns = { ...s, id: newId(String(x.id)), src_in: r3(Number(s.src_in) + cutL), src_out: r3(Number(s.src_out) - cutR), t0: r3(N), t1: r3(N + len) }
      if (cutL > 0.04 || cutR > 0.04) changed = true
      plan.push({ t0, t1, a: t0 + cutL, b: t1 - cutR, vs: +x.vs, ve: +x.ve, N, len, del: false })
      out.push(ns); N += len
    }
    if (S.filter((x: any) => !x.del).map((x: any) => String(x.id)).join('|') !== origOrder.split('|').filter(id => !S.find((x: any) => String(x.id) === id && x.del)).join('|')) changed = true
    total = N
    if (changed) segsOut = out
    for (const x of S) if (x.eid) { if (x.rep) left.push(Number(x.eid)); else done1(x) }
  } else {
    for (const x of S) if (x.eid) left.push(Number(x.eid))
  }
  const remap = !!segsOut
  const lastOld = segArr.reduce((m: number, s: any) => Math.max(m, Number(s.t1) || 0), 0)
  // 旧时间 → 新时间（没被拖的字幕/音效跟着它所在的片段走）
  const mapOld = (t: number): number | null => {
    if (!remap) return t
    const cs = plan.filter(p => t >= p.t0 - 1e-6 && t < p.t1 - 1e-6)
    if (cs.length) {
      const lv = cs.filter(p => !p.del)
      const inn = lv.find(p => t >= p.a - 1e-6 && t < p.b)
      if (inn) return inn.N + (t - inn.a)
      if (!lv.length || cs.some(p => p.del && t >= p.a - 1e-6 && t < p.b)) return null
      // 落在剪掉的地方：贴到最近的那一段
      let best: Plan = lv[0]!, bd = Infinity
      for (const p of lv) { const d = t < p.a ? p.a - t : t - p.b; if (d < bd) { bd = d; best = p } }
      return t < best.a ? best.N : best.N + best.len
    }
    return t >= lastOld ? total + (t - lastOld) : t
  }
  // 面板上的时间 → 新时间（你拖过的东西，照你放的位置对齐画面）
  const live = plan.filter(p => !p.del).sort((x, y) => x.vs - y.vs)
  const mapVis = (t: number): number => {
    if (!remap) return t
    for (const p of live) if (t >= p.vs - 1e-6 && t < p.ve + 1e-6) return p.N + Math.min(t - p.vs, p.len)
    const nx = live.find(p => p.vs > t)
    return nx ? nx.N : total
  }
  // 一段字幕/区间：跟着「占它最多」的那个片段走（跨两个片段的字幕不会被拆掉）
  const span = (s: number, e: number): [number, number] | null => {
    if (!remap) return [r3(s), r3(e)]
    // 前后两点换算后还连在一起（例如切开后没动），整段照搬，不会被切断
    const ms = mapOld(s), me = mapOld(e - 1e-3)
    if (ms != null && me != null && me + 1e-3 - ms > 0.05 && me + 1e-3 - ms <= e - s + 0.02) return [r3(ms), r3(me + 1e-3)]
    let best: Plan | null = null, bo = 0
    for (const p of plan) { if (p.del) continue; const o = Math.min(e, p.b) - Math.max(s, p.a); if (o > bo) { bo = o; best = p } }
    if (!best || bo < 0.05) return s >= lastOld ? [r3(total + (s - lastOld)), r3(total + (e - lastOld))] : null
    const ns = best.N + Math.max(0, s - best.a), ne = best.N + Math.min(best.len, e - best.a)
    return ne - ns < 0.05 ? null : [r3(ns), r3(ne)]
  }
  // layout 里的打码框 / 抠像段（剪之前的时间）→ 新时间；跨好几个片段、改过顺序的会拆成好几块，整段被剪掉的回空阵列
  // 每个没删的片段取重叠的那块换成新时间；剪辑表尾巴后面的照 total 接上；前后相接的再合并成一段
  // 跟面板 posAt 一样算某个时间的框位置：头之前取第一格、尾之后取最后一格、中间线性
  const kAt = (T: any[], t: number): any[] => {
    const F = T[0], L = T[T.length - 1]
    if (t <= F[0]) return [t, F[1], F[2], F[3], F[4]]
    if (t >= L[0]) return [t, L[1], L[2], L[3], L[4]]
    let i = 0; while (i < T.length - 2 && T[i + 1][0] < t) i++
    const a = T[i], z = T[i + 1], f = (t - a[0]) / ((z[0] - a[0]) || 1)
    return [t, ...[1, 2, 3, 4].map(j => a[j] + (z[j] - a[j]) * f)]
  }
  const pieces = (s: number, e: number, tk?: any[]): { s: number, e: number, tk: any[] }[] => {
    const ps: { s: number, e: number, tk: any[] }[] = []
    // 每块的关键帧：边界各补一格插值（每块至少 2 格，分到的块没关键帧也不会退回跟踪开头的位置）
    const T = tk && tk.length > 1 ? [...tk].sort((x: any, y: any) => x[0] - y[0]) : null
    const cut = (lo: number, hi: number, off: number): any[] => !T ? [] : [kAt(T, lo), ...T.filter((x: any) => x[0] > lo && x[0] < hi), kAt(T, hi)].map((x: any) => [r3(off + x[0]), x[1], x[2], x[3], x[4]])
    for (const p of plan) {
      if (p.del) continue
      const lo = Math.max(s, p.a), hi = Math.min(e, p.b); if (hi - lo < 0.05) continue
      ps.push({ s: p.N + lo - p.a, e: p.N + hi - p.a, tk: cut(lo, hi, p.N - p.a) })
    }
    const lo = Math.max(s, lastOld)
    if (e - lo >= 0.05) ps.push({ s: total + lo - lastOld, e: total + e - lastOld, tk: cut(lo, e, total - lastOld) })
    ps.sort((x, y) => x.s - y.s)
    const out: { s: number, e: number, tk: any[] }[] = []
    for (const q of ps) {
      const l = out[out.length - 1]
      if (l && Math.abs(q.s - l.e) < 0.02) {
        // 中间删过一段时两块的边界格值不同：前一块的尾格往前挪 1 毫秒，两格都留，框直接跳到后一块开头的位置
        if (l.tk.length && q.tk.length && l.tk[l.tk.length - 1][0] >= q.tk[0][0]) l.tk[l.tk.length - 1][0] = r3(q.tk[0][0] - 0.001)
        l.e = Math.max(l.e, q.e); l.tk.push(...q.tk)
      } else out.push({ ...q, tk: [...q.tk] })
    }
    for (const q of out) {
      q.s = r3(q.s); q.e = r3(q.e); q.tk.sort((x: any, y: any) => x[0] - y[0])
      q.tk = q.tk.filter((x: any, i: number) => !i || x[0] !== q.tk[i - 1][0])   // 相接两块的边界格同一个时间：留一格
    }
    return out
  }
  const remBlur = (b: any): any[] => {
    if (!remap) return [{ ...b, s: r3(b.s), e: r3(b.e) }]
    return pieces(b.s, b.e, b.track).map(q => {
      const nb: any = { ...b, s: q.s, e: q.e }
      if (b.track) { if (q.tk.length > 1) nb.track = q.tk; else delete nb.track }
      return nb
    })
  }
  const remKey = (k: any): any[] => !remap ? [{ ...k, s: r3(k.s), e: r3(k.e) }] : pieces(k.s, k.e).map(q => ({ ...k, s: q.s, e: q.e }))

  // ---- 2. 字幕、动效 ----
  let lyOut: any = null
  if (LY) {
    const caps: any[] = Array.isArray(LY) ? LY : LY.caps || LY.captions || []
    const arr = caps.length > 0 && Array.isArray(caps[0])
    // 每一句自己判断是阵列还是物件（设过单句位置的阵列字幕会变成物件，两种会混在一起）
    const gS = (c: any) => Number(Array.isArray(c) ? c[0] : c.s ?? c.start), gE = (c: any) => Number(Array.isArray(c) ? c[1] : c.e ?? c.end)
    const set = (c: any, s: number, e: number, t?: string, k?: string, pos?: any) => {
      if (Array.isArray(c) && pos !== undefined) { const n: any = { s, e, t: t ?? c[2] ?? '', k: k ?? c[4] ?? '' }; if (pos) n.pos = pos; return n }
      if (Array.isArray(c)) { const n = [...c]; n[0] = s; n[1] = e; if (t != null) n[2] = t; if (k != null) { while (n.length < 5) n.push(''); n[4] = k } return n }
      const n = { ...c }; if ('start' in c) n.start = s; else n.s = s; if ('end' in c) n.end = e; else n.e = e
      if (t != null) { if ('text' in c) n.text = t; else n.t = t }
      if (k != null) { if ('key' in c) n.key = k; else n.k = k }   // 重点字（面板上点字设的）
      if (pos !== undefined) { if (pos) n.pos = pos; else delete n.pos }   // 这一句自己的位置（面板画面上拖的）
      return n
    }
    const capEd = new Map<number, any>()
    for (const it of items) if (it.kind === 'cap' && !it.add) { const m = String(it.key || '').match(/\|cap(\d+)$/); if (m) capEd.set(Number(m[1]), it); else left.push(Number(it.eid)) }
    const out: any[] = []
    let touched = remap
    caps.forEach((c: any, i: number) => {
      if (c == null || !Number.isFinite(gS(c)) || (Array.isArray(c) ? c[0] : c.s ?? c.start) == null) { out.push(c); return }   // 没有时间的项目（标题、注解）原样留着
      const ed = capEd.get(i)
      if (ed) {
        touched = true; done1(ed)
        if (ed.del) return
        const moved = Math.abs(ed.n.s - ed.o.s) > 0.015 || Math.abs(ed.n.e - ed.o.e) > 0.015   // 一格是 0.033 秒
        const sp: [number, number] | null = moved ? [r3(mapVis(ed.n.s)), r3(mapVis(ed.n.e))] : span(gS(c), gE(c))
        if (!sp) return
        out.push(set(c, sp[0], sp[1], ed.n.t !== ed.o.t ? String(ed.n.t) : undefined, ed.n.k != null && String(ed.n.k) !== String(ed.o.k ?? '') ? String(ed.n.k) : undefined, ed.n.pos !== undefined ? (ed.n.pos ? normPos(ed.n.pos) : null) : undefined))
        if (ed.n.behind !== undefined) { const lc = out[out.length - 1]; if (lc && !Array.isArray(lc)) { if (typeof ed.n.behind === 'boolean') lc.behind = ed.n.behind; else delete lc.behind } }
        if (ed.n.font !== undefined) { const lc = out[out.length - 1]; if (lc && !Array.isArray(lc)) { const f = normFont(ed.n.font); if (f) lc.font = f; else delete lc.font } }
        return
      }
      const sp = span(gS(c), gE(c))
      if (sp) out.push(set(c, sp[0], sp[1]))
    })
    for (const it of items) if (it.kind === 'cap' && it.add && String(it.n.t || '').trim()) {
      touched = true; done1(it)
      const s = r3(mapVis(it.n.s)), e = r3(mapVis(it.n.e))
      const np = it.n.pos ? normPos(it.n.pos) : null
      out.push(arr && !np ? [s, e, String(it.n.t), '', String(it.n.k || '')] : { s, e, t: String(it.n.t), k: String(it.n.k || ''), ...(np ? { pos: np } : {}) })
    }
    // 只排有时间的项目；没时间的（标题、注解）留在原来的位置
    const hasT = (x: any) => x != null && Number.isFinite(gS(x)) && (Array.isArray(x) ? x[0] : x.s ?? x.start) != null
    const timed = out.filter(hasT).sort((x: any, y: any) => gS(x) - gS(y)); let ti = 0
    for (let i = 0; i < out.length; i++) if (hasT(out[i])) out[i] = timed[ti++]
    // 动效（box）：时间改、删除照做；新增的动效要设计 → 留给 AI
    const box: any[] = (!Array.isArray(LY) && LY.box) || []
    const bOut: any[] = []
    const bT = (b: any) => Number(Array.isArray(b) ? b[1] : b.t ?? b.start), bL = (b: any) => String(Array.isArray(b) ? b[2] : b.label ?? b.what ?? '')
    for (const b of box) {
      const key = pk + 'mo' + bL(b) + bT(b)
      const ed = items.find((it: any) => it.kind === 'mo' && !it.add && it.key === key)
      let t = bT(b)
      if (ed) {
        touched = true; done1(ed)
        if (ed.del) continue
        if (Math.abs(ed.n.s - ed.o.s) > 0.015) t = mapVis(ed.n.s) + 0.4
        else { const m = mapOld(t); if (m == null) continue; t = m }
      } else { const m = mapOld(t); if (m == null) continue; t = m }
      if (Array.isArray(b)) { const n = [...b]; n[1] = r3(t); bOut.push(n) } else bOut.push({ ...b, ...('start' in b ? { start: r3(t) } : { t: r3(t) }) })
    }
    for (const it of items) if (it.kind === 'mo' && it.add) {
      // 复制贴上的动效：照抄原本那个（做法、样式都一样），只换时间；找不到原本的才交给 AI
      const src = it.n && it.n.from ? box.find((b: any) => pk + 'mo' + bL(b) + bT(b) === it.n.from) : null
      if (!src) { left.push(Number(it.eid)); continue }
      touched = true; done1(it)
      const t = r3(mapVis(it.n.s) + 0.4)
      if (Array.isArray(src)) { const n = [...src]; n[1] = t; bOut.push(n) } else bOut.push({ ...src, ...('start' in src ? { start: t } : { t }) })
    }
    let blurOut: any[] | null = null
    if (remap && !Array.isArray(LY) && Array.isArray(LY.blur) && LY.blur.length) {
      blurOut = []
      for (const b of normBlur(LY.blur)) blurOut.push(...remBlur(b))
      touched = true
    }
    let keyOut: any[] | null = null
    if (remap && !Array.isArray(LY) && Array.isArray(LY.key) && LY.key.length) {
      keyOut = []
      for (const k of normKey(LY.key)) keyOut.push(...remKey(k))
      touched = true
    }
    // 画面元素（els）、大字（big）的 t0/t1 也要跟着片段换算；整段被剪掉的先藏起来（不删，可以在面板再叫回来）
    const reT = (list: any) => !remap || !Array.isArray(list) ? null : list.map((x: any) => {
      if (!x || typeof x !== 'object' || x.t0 == null || x.t1 == null || !Number.isFinite(Number(x.t0)) || !Number.isFinite(Number(x.t1))) return x
      // 用 pieces 照每个片段切块再取头尾：整支片的标题 / logo 改顺序后还是整支都在（span 只跟一段走会截掉一半）
      const ps = pieces(Number(x.t0), Number(x.t1))
      if (ps.length) return { ...x, t0: r3(Math.min(...ps.map(q => q.s))), t1: r3(Math.max(...ps.map(q => q.e))) }
      const m = r3(mapOld(Number(x.t0)) ?? mapOld(Number(x.t1)) ?? 0)   // 出片程序不认 hide 也不会出现：长度变 0
      return { ...x, t0: m, t1: m, hide: true }
    })
    const elsOut = !Array.isArray(LY) ? reT(LY.els) : null, bigOut = !Array.isArray(LY) ? reT(LY.big) : null
    if (touched) {
      if (Array.isArray(LY)) lyOut = out
      else lyOut = { ...LY, [LY.caps ? 'caps' : LY.captions ? 'captions' : 'caps']: out, ...(LY.box ? { box: bOut } : {}), ...(blurOut ? { blur: blurOut } : {}), ...(keyOut ? { key: keyOut } : {}), ...(elsOut ? { els: elsOut } : {}), ...(bigOut ? { big: bigOut } : {}), ...(remap ? { dur: r3(total) } : {}) }
    }
  } else {
    for (const it of items) if (it.kind === 'cap' || it.kind === 'mo') left.push(Number(it.eid))
  }

  // ---- 2b. 调色：面板送来 grade 就写进 layout.json（null = 归零，拿掉 grade） ----
  const G = normGrade(P.grade)
  if (G !== undefined) {
    if (LY && !Array.isArray(LY)) {
      const baseLy = lyOut || LY
      const nxt = G ? { ...G, ff: gradeFF(G) } : null
      if (JSON.stringify(baseLy.grade || null) !== JSON.stringify(nxt)) { lyOut = { ...baseLy }; if (nxt) lyOut.grade = nxt; else delete lyOut.grade }
    } else emit($, { type: 'auto', state: 'warn', seq, msg: '这个项目的 layout.json 不是标准格式，调色没写进去' })
  }

  // 面板送来的打码框 / 抠像段，同一批也剪了片段的话要先换成新时间再写：
  // 面板一律存剪辑表时间（剪这批之前的时间），跟 layout 里原本的框一样照片段换算（span/mapOld，关键帧也一起换）
  const visT = (list: any, norm: (l: any) => any[], rem: (x: any) => any[]) => {
    if (!remap || !Array.isArray(list)) return list
    return norm(list).flatMap(rem)
  }
  // ---- 2d. 打码 / 模糊：面板画面上拉的框 → layout.json 的 blur（整份换掉；空的就拿掉） ----
  if (P.blur !== undefined) {
    if (LY && !Array.isArray(LY)) {
      const baseLy = lyOut || LY
      const nxt = normBlur(visT(P.blur, normBlur, remBlur))
      if (JSON.stringify(normBlur(baseLy.blur)) !== JSON.stringify(nxt)) { lyOut = { ...baseLy }; if (nxt.length) lyOut.blur = nxt; else delete lyOut.blur }
    } else emit($, { type: 'auto', state: 'warn', seq, msg: '这个项目的 layout.json 不是标准格式，打码没写进去' })
  }

  // ---- 2g. 抠像换背景：面板送来 key 就整份换掉（空的就拿掉） ----
  if (P.key !== undefined) {
    if (LY && !Array.isArray(LY)) {
      const baseLy = lyOut || LY
      const nxt = normKey(visT(P.key, normKey, remKey))
      if (JSON.stringify(normKey(baseLy.key)) !== JSON.stringify(nxt)) { lyOut = { ...baseLy }; if (nxt.length) lyOut.key = nxt; else delete lyOut.key }
    } else emit($, { type: 'auto', state: 'warn', seq, msg: '这个项目的 layout.json 不是标准格式，抠像没写进去' })
  }

  // ---- 2e. 字幕字体：面板选的「全部字幕」字体 → layout.json 的 capFont（null = 回到模板原本的字体） ----
  if (P.capFont !== undefined) {
    if (LY && !Array.isArray(LY)) {
      const baseLy = lyOut || LY
      const nxt = normFont(P.capFont)
      if (JSON.stringify(baseLy.capFont || null) !== JSON.stringify(nxt)) { lyOut = { ...baseLy }; if (nxt) lyOut.capFont = nxt; else delete lyOut.capFont }
    }
  }

  // ---- 2f. 字在人后：全部字幕 capBehind（true = 字在人后，拿掉 = 人前） ----
  if (P.capBehind !== undefined && LY && !Array.isArray(LY)) {
    const baseLy = lyOut || LY, on = P.capBehind === true
    if (!!baseLy.capBehind !== on) { lyOut = { ...baseLy }; if (on) lyOut.capBehind = true; else delete lyOut.capBehind }
  }

  // ---- 2c. 字幕位置：面板画面上拖的「全部字幕」位置 → layout.json 的 capPos（null = 回到出片程序预设） ----
  if (P.capPos !== undefined) {
    if (LY && !Array.isArray(LY)) {
      const baseLy = lyOut || LY
      const nxt = P.capPos ? normPos(P.capPos) : null
      if (JSON.stringify(baseLy.capPos || null) !== JSON.stringify(nxt)) { lyOut = { ...baseLy }; if (nxt) lyOut.capPos = nxt; else delete lyOut.capPos }
    } else emit($, { type: 'auto', state: 'warn', seq, msg: '这个项目的 layout.json 不是标准格式，字幕位置没写进去' })
  }

  // ---- 2h. 大字：面板画面上拖的大字组 → layout.json 的 big[i]，照 id 只改 x、y、s，其他栏位不动 ----
  if (Array.isArray(P.big) && P.big.length) {
    if (LY && !Array.isArray(LY) && Array.isArray((lyOut || LY).big)) {
      const baseLy = lyOut || LY
      const c = (v: any, a: number, b: number) => { const k = Number(v); return Number.isFinite(k) ? Math.round(Math.max(a, Math.min(b, k)) * 10000) / 10000 : null }
      let ch = false
      const nb = baseLy.big.map((b: any) => {
        const e = b && b.id != null && P.big.find((q: any) => q && String(q.id) === String(b.id))
        if (!e) return b
        const x = c(e.x, 0, 1), y = c(e.y, 0, 1), s2 = c(e.s, 0.3, 3)
        if (x == null || y == null || s2 == null) return b
        if (b.x === x && b.y === y && b.s === s2) return b
        ch = true; return { ...b, x, y, s: s2 }
      })
      if (ch) lyOut = { ...baseLy, big: nb }
    } else emit($, { type: 'auto', state: 'warn', seq, msg: '这个项目的 layout.json 没有 big，大字位置没写进去' })
  }

  // ---- 2i. 画面元素：面板上摆好、按「一键修改」送来的 → layout.json 的 els，照 id 改 x、y、s、r、hide；复制的照原本那个加一组新的 ----
  if (Array.isArray(P.els) && P.els.length) {
    const baseLy = lyOut || LY
    if (baseLy && !Array.isArray(baseLy) && Array.isArray(baseLy.els)) {
      const c = (v: any, a: number, b: number) => { const k = Number(v); return Number.isFinite(k) ? Math.round(Math.max(a, Math.min(b, k)) * 10000) / 10000 : null }
      let ch = false
      const ne: any[] = baseLy.els.map((b: any) => {
        const e = b && b.id != null && P.els.find((q: any) => q && !q.from && String(q.id) === String(b.id))
        if (!e) return b
        const o: any = { ...b }
        const x = c(e.x, -0.5, 1.5), y = c(e.y, -0.5, 1.5), s2 = c(e.s, 0.1, 5), r = c(e.r, -360, 360)
        if (x != null) o.x = x; if (y != null) o.y = y; if (s2 != null) o.s = s2; if (r != null) o.r = r
        if (e.hide === true) o.hide = true; else if (e.hide === false) delete o.hide
        if (JSON.stringify(o) !== JSON.stringify(b)) ch = true
        return o
      })
      for (const e of P.els) {
        if (!e || !e.from || !e.id) continue
        const src = ne.find((b: any) => b && String(b.id) === String(e.from))
        if (!src || ne.some((b: any) => b && String(b.id) === String(e.id))) continue
        const x = c(e.x, -0.5, 1.5), y = c(e.y, -0.5, 1.5), s2 = c(e.s, 0.1, 5), r = c(e.r, -360, 360)
        const o: any = { ...src, id: String(e.id).slice(0, 60), x: x ?? src.x, y: y ?? src.y, s: s2 ?? src.s ?? 1, r: r ?? src.r ?? 0 }
        delete o.hide; if (e.hide === true) o.hide = true
        ne.push(o); ch = true
      }
      if (ch) lyOut = { ...baseLy, els: ne }
    } else emit($, { type: 'auto', state: 'warn', seq, msg: '这个项目的 layout.json 没有 els（画面元素图层），元素位置没写进去：请 AI 先把出片程序改成每个元素各存一张图层' })
  }

  // ---- 3. 音效：移动、删除照做；新增的照名字在音效资料夹里找，找不到留给 AI ----
  let evOut: any = null
  const sfxFiles: string[] = []
  for (const sub of ['音效', 'sfx', 'sounds', 'SFX']) {
    try { for (const f of await $.fs.list(proj + '/' + sub)) if (/\.(mp3|wav|m4a|aac|ogg)$/i.test(f.name)) sfxFiles.push(f.name.replace(/\.[^.]+$/, '')) } catch {}
  }
  const norm = (x: string) => x.replace(/[\s_，,、。·\-（）()]/g, '').toLowerCase()
  const findSfx = (t: string) => { const q = norm(t); if (!q) return ''; return sfxFiles.find(f => norm(f) === q) || sfxFiles.find(f => norm(f).includes(q)) || sfxFiles.find(f => q.includes(norm(f))) || '' }
  if (EV) {
    const list: any[] = Array.isArray(EV) ? EV : EV.sfx || EV.events || []
    const out: any[] = []
    let touched = remap
    const sk = sfKeys(pk, list)
    for (const f of list) {
      if (f == null || f.start == null) { out.push(f); continue }
      const key = sk.get(f)
      const ed = items.find((it: any) => it.kind === 'sf' && !it.add && it.key === key)
      let t = Number(f.start)
      if (ed) {
        touched = true; done1(ed)
        if (ed.del) continue
        if (Math.abs(ed.n.s - ed.o.s) > 0.015) t = mapVis(ed.n.s)
        else { const m = mapOld(t); if (m == null) continue; t = m }
      } else { const m = mapOld(t); if (m == null) continue; t = m }
      out.push({ ...f, start: r3(t) })
    }
    for (const it of items) if (it.kind === 'sf' && it.add && it.n && it.n.from) {
      // 复制贴上的音效：同一个声音档、同样音量，只换时间
      const src = list.find((f: any) => f && f.start != null && sk.get(f) === it.n.from)
      if (!src) continue
      touched = true; done1(it); it.done = true
      out.push({ ...src, start: r3(mapVis(it.n.s)), what: String(src.what || it.n.t || '') + '（复制）' })
    }
    for (const it of items) if (it.kind === 'sf' && it.add && !it.done) {
      const hit = findSfx(String(it.n.t || ''))
      if (!hit) { left.push(Number(it.eid)); continue }
      touched = true; done1(it)
      out.push({ start: r3(mapVis(it.n.s)), name: hit, what: '面板新增：' + String(it.n.t) })
    }
    out.sort((x: any, y: any) => (x?.start ?? 0) - (y?.start ?? 0))
    if (touched) evOut = Array.isArray(EV) ? out : { ...EV, [EV.sfx ? 'sfx' : 'events']: out }
  } else {
    for (const it of items) if (it.kind === 'sf') left.push(Number(it.eid))
  }

  // 在剪辑表里对不到的改动（那一句刚好被 AI 换掉…）：留给 AI，不要一直回「已是最新」又一直重送
  { const ok = new Set<number>([...applied.map(a => a.eid), ...left]); for (const it of items) { const id = it && Number(it.eid); if (id && !ok.has(id)) { ok.add(id); left.push(id) } } }
  // 送来的跟剪辑表里一模一样：不算一步，也不用再出一次草稿
  if (segsOut && jeq(segsOut, segArr)) segsOut = null
  if (lyOut && jeq(lyOut, LY)) lyOut = null
  if (evOut && jeq(evOut, EV)) evOut = null
  if (!segsOut && !lyOut && !evOut) {
    emit($, { type: 'applied', seq, ids: applied.map(a => a.eid), applied, left })
    emit($, { type: 'auto', state: 'done', final: true, seq, msg: left.length ? '剩下的留给 AI' : '已是最新' }); await flush($); return
  }
  // ---- 4. 先备份，再写剪辑表 ----
  const now0 = Date.now(), hbAt = (i: number) => proj + '/.longge_history/' + new Date(now0 + i).toISOString().replace(/[:.]/g, '-')
  const old: Record<string, string> = {}
  for (const f of TABLES) { try { old[f] = String(await $.fs.read(proj + '/' + f)) } catch {} }  // 原字备份，撤销后一字不差
  // [档名, 改之前, 改之后]：旧格式的字幕放回 captions.json，其他照样在 layout.json
  const splitLy = (m: any): [string, any, any][] => {
    if (!CP) return [['layout.json', LY0, m]]
    const c = Array.isArray(m) ? m : m.caps, out: [string, any, any][] = []
    if (!Array.isArray(m)) { const rest = { ...m }; if ('caps' in LY0) rest.caps = LY0.caps; else delete rest.caps; out.push(['layout.json', LY0, rest]) }
    out.push(['captions.json', CP, Array.isArray(CP) ? c : { ...CP, [Array.isArray(CP.caps) ? 'caps' : 'captions']: c, ...(segsOut && CP.dur != null ? { dur: r3(total) } : {}) }])
    return out
  }
  const text = (f: string, b: any, d: any) => jeq(b, d) && old[f] != null ? old[f]! : JSON.stringify(d, null, 1)
  /* 停手前连着改了几样（先调色、再拖字幕…）是同一批送来的：照动手的先后各记一步，⌘Z 才是一次退一样。
     片段改过长短、顺序的那一批，字幕打码的时间都跟着换算，拆不开，算一步 */
  let hb = hbAt(0), meta = stepMeta(P.step)
  { const PT: any[] = P.step && Array.isArray(P.step.parts) ? P.step.parts.slice(0, 8) : []
    if (PT.length > 1 && !segsOut && (!lyOut || !Array.isArray(lyOut))) {
      const mine = new Set(['grade', 'capPos', 'capFont', 'capBehind', 'blur', 'key', 'els', 'big'])
      const filesOf = (ly: any, ev: boolean) => { const o = { ...old }; if (ly) for (const [f, b, d] of splitLy(ly)) o[f] = text(f, b, d); if (ev && evOut) o[SF.sfx] = text(SF.sfx, EV, evOut); return o }
      let ly: any = LY, b = { ...old }, ev = false, k = 0
      const steps: { m: any, b: Record<string, string>, a: Record<string, string> }[] = []
      PT.forEach((p, i) => {
        const ks = new Set((Array.isArray(p.k) ? p.k : []).map(String))
        if (i === PT.length - 1) { ly = lyOut || LY; ev = true }
        else if (lyOut) {
          const n: any = { ...ly }
          for (const q of new Set([...Object.keys(ly), ...Object.keys(lyOut)])) if (mine.has(q) ? ks.has(q) : ks.has('*')) { if (lyOut[q] === undefined) delete n[q]; else n[q] = lyOut[q] }
          ly = n
        }
        if (ks.has('*')) ev = true
        const a = filesOf(ly, ev)
        if (!jeq(a, b)) steps.push({ m: stepMeta(p), b, a })
        b = a
      })
      if (steps.length > 1) {
        for (const s of steps.slice(0, -1)) { const d = hbAt(k++); for (const f of Object.keys(s.b)) await $.fs.write(d + '/' + f, s.b[f]!); await $.fs.write(d + '/step.json', JSON.stringify(s.m)); await $.fs.write(d + '/after.json', JSON.stringify(s.a)) }
        const z = steps[steps.length - 1]!; hb = hbAt(k); meta = z.m; Object.assign(old, z.b)
      }
    } }
  for (const f of Object.keys(old)) await $.fs.write(hb + '/' + f, old[f]!)
  await $.fs.write(hb + '/step.json', JSON.stringify(meta))   // 这一步改了什么：操作记录、撤销提示、「上一个颜色」都看这个
  // 你改的先记下来（改之前 / 改之后）：AI 之后拿旧内容重写，也会把你改的放回去
  const wr = async (f: string, before: any, d: any) => { setGuard(proj + '/' + f, before, d); await $.fs.write(proj + '/' + f, JSON.stringify(d, null, 1)) }
  if (segsOut) await wr('timeline.json', TL, Array.isArray(TL) ? segsOut : { ...TL, [TL.segs ? 'segs' : 'segments']: segsOut })
  if (lyOut) for (const [f, b, d] of splitLy(lyOut)) if (!jeq(b, d)) await wr(f, b, d)
  if (evOut) await wr(SF.sfx, EV, evOut)
  // 先记一份改完的样子（撤销比对用）：出草稿中途关掉 Claude 也还能撤销；出完会再更新
  { const o: any = {}; for (const f of TABLES) { try { o[f] = String(await $.fs.read(proj + '/' + f)) } catch {} } await $.fs.write(hb + '/after.json', JSON.stringify(o)) }
  await draftAndReload($, proj, rend, seq, applied, left, '草稿好了', hb)
}

/* 导出成片：照剪辑表用完整画质出（LONGGE_FINAL=1，不设 LONGGE_DRAFT），放进项目的「成片」资料夹，档名带日期，不盖掉旧的 */
const exported = new Set<string>()
async function exportFinal($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch {}
  const seq = Number(P.seq) || 0
  const proj = [...projects][0]
  const fail = async (msg: string) => { emit($, { type: 'export', state: 'fail', seq, msg }); await flush($) }
  if (!proj) return fail('还没有项目')
  if (P.pj && String(P.pj).replace(/\\/g, '/').toLowerCase() !== proj.replace(/\\/g, '/').toLowerCase()) return fail('项目已经换了：请在工作台确认是哪个项目，再按一次')   // 面板在旧项目按的，不要套到新项目
  const rend = await findRenderer($, proj)
  if (!rend) return fail('项目里没有出片程序（render.py）')
  const d = new Date(), pad = (n: number) => String(n).padStart(2, '0')
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const nm = (base(proj).replace(/[\\/:*?"<>|]/g, '').trim() || '影片')
  const sep = proj.includes('\\') && !proj.includes('/') ? '\\' : '/'
  let file = '', k = 1
  for (; k < 100; k++) {
    file = `${nm}_成片_${day}${k > 1 ? '_' + k : ''}.mp4`
    const there = await $.fs.stat(proj + sep + '成片' + sep + file).then(() => true).catch(() => false)
    if (!there) break
  }
  emit($, { type: 'export', state: 'run', seq, msg: '出成片中', name: file }); await flush($)
  const FS = TABLES
  const snap = async () => { const o: any = {}; for (const f of FS) { try { o[f] = String(await $.fs.read(proj + '/' + f)) } catch {} } return o }
  const pre = await snap(), t0 = Date.now()
  const env = { LONGGE_FINAL: '1', LONGGE_OUT: file, PYTHONIOENCODING: 'utf-8' }
  const tryRun = async (argv: string[]) => runLong($, argv, { cwd: proj, env, timeoutMs: 3600000 }).catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) }))
  // 导出期间每 15 秒送一次心跳（只送阶段字，秒数由面板自己数）
  let lab = '出成片中'
  const stopTick = renderTicker($, () => { emit($, { type: 'export', state: 'run', seq, msg: lab, name: file }); void flush($) })
  const kp = await keyPrepare($, proj, true, m => { lab = m; emit($, { type: 'export', state: 'run', seq, msg: m, name: file }); void flush($) }).catch((e: any) => ({ restore: async () => {}, note: ' · 抠像没做：' + String(e).slice(0, 80) }))
  let r: any, bNote = ''
  try {
    lab = '出成片中'
    const tE = Date.now()
    r = await tryRun(rend)
    if (r.exitCode !== 0 && rend[0] === 'python' && noPython(r, Date.now() - tE)) r = pyKeep(r, await tryRun(['py', ...rend.slice(1)]))   // 只有「找不到 python」才改用 py；超时或程序出错不白跑第二次
    if (r.exitCode === 0 && await $.fs.stat(proj + sep + file).then((x: any) => x.size > 0).catch(() => false)) bNote = await behindApply($, proj, rend, file, true, m => { lab = m; emit($, { type: 'export', state: 'run', seq, msg: m, name: file }); void flush($) })
  } catch (e) { stopTick(); throw e } finally { if (kp) await kp.restore() }
  try {   // 心跳一直送到补调色 / 补打码做完（那两样要整支重新编码，可能好几分钟），面板才不会当成导出中断
  // 出片程序顺手整理过剪辑表（例如重排 t0）：面板跟着重读
  const post = await snap(), changed = FS.filter(f => post[f] !== pre[f])
  if (changed.length) {
    autoQuick = true
    try { for (const f of changed) { const p = proj + '/' + f; const st = await $.fs.stat(p).catch(() => null); if (st) { mtimes.set(p, st.mtimeMs); await readTable($, p) } } } finally { autoQuick = false }
  }
  var rootOut = proj + sep + file
  var st: any = await $.fs.stat(rootOut).catch(() => null)
  if (r.exitCode !== 0 || !st || !st.size) {
    stopTick()
    return fail(r.exitCode !== 0 ? friendly(r.stderr || r.stdout || '出片程序出错', $) : '出片程序没有出档：回到 Claude 对话请 AI 检查 render.py')
  }
  lab = '补上调色、打码中'
  var gNote = (kp ? kp.note : '') + bNote + (await gradeFallback($, proj, rend, file, true)) + (await blurApply($, proj, rend, file, true))
  } finally { stopTick() }
  if (gNote) emit($, { type: 'auto', state: 'warn', seq, msg: '导出' + gNote })   // 只是提示，不算整批失败
  const dest = proj + sep + '成片' + sep + file
  let final = dest
  try { await $.fs.rename(rootOut, dest) } catch { final = rootOut }
  let dur = 0, wh = ''
  try {
    const q = await $.process.run([mediaCommand('ffprobe'), '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', final], { timeoutMs: 30000 })
    const j = JSON.parse(String(q.stdout || '{}')); dur = Number(j.format && j.format.duration) || 0
    const v0 = j.streams && j.streams[0]; if (v0 && v0.width) wh = v0.width + '×' + v0.height
  } catch {}
  exported.add(final)
  emit($, { type: 'export', state: 'done', seq, path: final, url: fileUrl(final) + '?v=' + Math.round(st.mtimeMs), name: file, dur: +dur.toFixed(2), size: st.size, wh, secs: +((Date.now() - t0) / 1000).toFixed(1), msg: '成片好了' })
  await rescan($)
  await flush($)
}
/* 打开导出的成片 / 在资料夹里显示：只开这次导出的档案 */
async function openExported($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch {}
  const p = String(P.path || '')
  if (!exported.has(p)) return
  const win = await isWin($)
  const w = p.replace(/\//g, '\\')   // Windows 的 explorer 只认反斜线
  const argv = win ? (P.reveal ? ['explorer.exe', '/select,' + w] : ['explorer.exe', w]) : (P.reveal ? ['open', '-R', p] : ['open', p])
  await $.process.run(argv, { timeoutMs: 15000 }).catch(() => {})
}


/* ================= 导出剪映草稿：照剪辑表做一个剪映（或 CapCut）草稿，底片、元素图层、字幕、音效都在，打开剪映就能接着改 ================= */
const JY_PY = String.raw`# 龙哥AI剪辑器：把剪好的片导成剪映（或 CapCut）草稿。只读剪辑表，不动原素材。
# 底片照 timeline 剪；layout.els 每个元素（字卡、贴纸、标题、大字…）一张图层，位置、大小、角度照面板摆的；
# 字幕变成剪映文字（可改字、拖位置）；events 音效照名字在「音效」资料夹找。
# 用法：python jianying_export.py <项目资料夹> <草稿名> <剪映草稿资料夹>
import os, sys, json, glob, struct
import pyJianYingDraft as jy
from pyJianYingDraft import trange, TrackType, TrackSpec
try: sys.stdout.reconfigure(encoding='utf-8')
except Exception: pass
PROJ, NAME, DRAFTS = sys.argv[1], sys.argv[2], sys.argv[3]
os.chdir(PROJ)
rd = lambda f, d: json.load(open(f, encoding='utf-8')) if os.path.exists(f) else d
TL = rd('timeline.json', [])
if isinstance(TL, dict): TL = TL.get('segs') or TL.get('segments') or []   # {segs:[...]} 格式也认
TL = sorted([s for s in TL if isinstance(s, dict)], key=lambda s: float(s.get('t0', 0)))
LY = rd('layout.json', {})
if isinstance(LY, list): LY = {'caps': LY}
EV = rd('events.json', [])
if isinstance(EV, dict): EV = EV.get('events') or EV.get('sfx') or []
W, H = 1080, 1920

def src_path(p):
    if os.path.isabs(p): return p
    for c in (os.path.join(PROJ, '素材', p), os.path.join(PROJ, p)):
        if os.path.exists(c): return os.path.realpath(c)
    return os.path.realpath(os.path.join(PROJ, '素材', p))

def png_size(p):
    with open(p, 'rb') as f:
        h = f.read(24)
    return struct.unpack('>II', h[16:24]) if h[:8] == b'\x89PNG\r\n\x1a\n' else (0, 0)

F = jy.DraftFolder(DRAFTS)
S = F.create_draft(NAME, W, H, 30)
# 1. 底片：原素材照剪点接起来（带原本的人声）
vt = S.append_track(TrackSpec(TrackType.video, '底片'))
us = lambda x: int(round(float(x) * 1e6))   # 剪映用微秒；一律用整数，接缝才不会因为小数误差重叠
tu = 0; nseg = 0
for s in TL:
    du = us(s['src_out']) - us(s['src_in'])
    if du < 20000: continue
    S.add_segment(jy.VideoSegment(src_path(s['src']), trange(tu, du), source_timerange=trange(us(s['src_in']), du)), vt)
    tu += du; nseg += 1
DUR = tu / 1e6
def lane_for(L, a, b):   # 找一条这段时间没东西的轨（L 是每条轨已经放的 [开始,结束] 微秒）
    for i, iv in enumerate(L):
        if all(b <= x or a >= y for x, y in iv): iv.append((a, b)); return i
    L.append([(a, b)]); return len(L) - 1
# 2. 画面元素图层（els）：照面板摆的位置、大小、角度；重叠的放不同轨
lanes, refs, nel, miss = [], [], 0, []
for e in sorted([e for e in LY.get('els', []) if not e.get('hide')], key=lambda e: float(e.get('t0', 0))):
    png = os.path.join(PROJ, e.get('png') or '')
    if not e.get('png') or not os.path.exists(png): miss.append(e.get('label') or e.get('id')); continue
    a, b = max(0.0, float(e['t0'])), min(DUR, float(e['t1']))
    if b - a < 0.04: continue
    pw, ph = png_size(png)
    if not pw: miss.append(e.get('label') or e.get('id')); continue
    fit = min(W / pw, H / ph)                         # 剪映会把图片放大到贴满画面：先缩回原大小
    s = float(e.get('s', 1)); want = float(e['w']) * s * W
    k = want / (pw * fit)
    cs = jy.ClipSettings(scale_x=k, scale_y=k, rotation=float(e.get('r', 0)),
                         transform_x=(float(e['x']) - 0.5) * 2, transform_y=-(float(e['y']) - 0.5) * 2)
    li = lane_for(lanes, us(a), us(b))
    if li >= len(refs): refs.append(S.append_track(TrackSpec(TrackType.video, f"元素{len(refs) + 1}")))
    seg = jy.VideoSegment(png, trange(us(a), us(b) - us(a)), clip_settings=cs)
    an = (e.get('anim') or '').lower()
    try:
        if an in ('pop',): seg.add_animation(jy.IntroType.放大)
        elif an in ('fade', 'slide'): seg.add_animation(jy.IntroType.渐显)
    except Exception: pass
    S.add_segment(seg, refs[li]); nel += 1
# 3. 字幕：剪映文字，可直接改
caps = LY.get('caps') or LY.get('captions') or []
def cap_obj(c):   # 阵列格式 [s,e,t,..,k] 和 start/end 写法，都先统一成 {s,e,t,k}
    if isinstance(c, (list, tuple)) and len(c) >= 3: return {'s': c[0], 'e': c[1], 't': c[2], 'k': c[4] if len(c) > 4 else ''}
    if isinstance(c, dict) and c.get('s') is None and c.get('start') is not None: return {**c, 's': c.get('start'), 'e': c.get('end', c.get('e'))}
    return c
caps = [c for c in (cap_obj(c) for c in caps) if isinstance(c, dict) and c.get('s') is not None and c.get('e') is not None]
cp = LY.get('capPos') or {}
tlanes, trefs, ncap = [], [], 0
for c in sorted([c for c in caps if isinstance(c, dict) and not c.get('hide')], key=lambda c: float(c.get('s', 0))):
    a, b = max(0.0, float(c.get('s', 0))), min(DUR, float(c.get('e', 0)))
    txt = str(c.get('t') or c.get('text') or '').strip()
    if b - a < 0.04 or not txt: continue
    p = c.get('pos') or cp
    sz = 9 * float(p.get('s', 1)) if p else 9
    li = lane_for(tlanes, us(a), us(b))
    if li >= len(trefs): trefs.append(S.append_track(TrackSpec(TrackType.text, '字幕' + ('' if not trefs else str(len(trefs) + 1)))))
    S.add_segment(jy.TextSegment(txt, trange(us(a), us(b) - us(a)),
        style=jy.TextStyle(size=sz, bold=True, color=(1, 1, 1), align=1),
        border=jy.TextBorder(color=(0, 0, 0), width=40),
        clip_settings=jy.ClipSettings(transform_x=(float(p.get('x', 0.5)) - 0.5) * 2 if p else 0, transform_y=-(float(p.get('y', 0.75)) - 0.5) * 2 if p else -0.5)), trefs[li])
    ncap += 1
# 4. 音效：照名字在「音效」资料夹找
alanes, arefs, nsfx, nosfx = [], [], 0, []
for e in sorted([e for e in EV if isinstance(e, dict)], key=lambda e: float(e.get('start', 0))):
    st = float(e.get('start', 0))
    if st >= DUR: continue
    f = (glob.glob(os.path.join(glob.escape(os.path.join(PROJ, '音效')), glob.escape(str(e.get('name', ''))) + '.*')) or [''])[0]
    if not f: nosfx.append(e.get('name')); continue
    m = jy.AudioMaterial(f); d = min(m.duration / 1e6, DUR - st)
    if d < 0.04: continue
    li = lane_for(alanes, us(st), us(st) + us(d))
    if li >= len(arefs): arefs.append(S.append_track(TrackSpec(TrackType.audio, f'音效{len(arefs) + 1}')))
    S.add_segment(jy.AudioSegment(m, trange(us(st), us(d)), volume=float(e.get('vol', 0.5))), arefs[li])
    nsfx += 1
S.save()
print(json.dumps({'ok': True, 'name': NAME, 'dir': os.path.join(DRAFTS, NAME), 'dur': round(DUR, 2), 'segs': nseg, 'els': nel, 'caps': ncap, 'sfx': nsfx, 'miss': miss, 'nosfx': nosfx}, ensure_ascii=False))
`
let jyBusy = false
async function jyDraftDir($: any): Promise<{ dir: string, app: string } | null> {
  const win = await isWin($)
  const h = (await home($)).replace(/[\\/]\.longge-live$/, '')
  const la = win ? ((await $.env.get('LOCALAPPDATA')) || h + '/AppData/Local') : ''
  const cands = win
    ? [{ dir: la + '/JianyingPro/User Data/Projects/com.lveditor.draft', app: '剪映' }, { dir: la + '/CapCut/User Data/Projects/com.lveditor.draft', app: 'CapCut' }]
    : [{ dir: h + '/Movies/JianyingPro/User Data/Projects/com.lveditor.draft', app: '剪映' }, { dir: h + '/Movies/CapCut/User Data/Projects/com.lveditor.draft', app: 'CapCut' }]
  for (const c of cands) if (await $.fs.stat(c.dir).then((x: any) => x.kind === 'dir').catch(() => false)) return c
  return null
}
async function jianyingExport($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch {}
  const seq = Number(P.seq) || 0
  let stopT = () => {}
  const say = async (o: any) => { if (o.state !== 'run') stopT(); emit($, { type: 'jianying', seq, ...o }); await flush($) }
  if (P.jianying === 'open') {   // 打开剪映
    const win = await isWin($), d = await jyDraftDir($)
    const argv = win ? ['cmd', '/c', 'start', '""', d && d.app === 'CapCut' ? 'capcut:' : 'jianyingpro:'] : ['open', '-a', d && d.app === 'CapCut' ? 'CapCut' : 'VideoFusion-macOS']
    await $.process.run(argv, { timeoutMs: 15000 }).catch(() => {})
    return
  }
  if (jyBusy) return say({ state: 'fail', msg: '正在导出剪映草稿，等一下' })
  const proj = [...projects][0]
  if (!proj) return say({ state: 'fail', msg: '还没有项目' })
  if (P.pj && String(P.pj).replace(/\\/g, '/').toLowerCase() !== proj.replace(/\\/g, '/').toLowerCase()) return say({ state: 'fail', msg: '项目已经换了：请在工作台确认是哪个项目，再按一次' })   // 排队时换了项目：不要做成另一支的草稿
  const d = await jyDraftDir($)
  if (!d) return say({ state: 'fail', msg: '这台电脑没找到剪映或 CapCut 的草稿资料夹：先安装剪映专业版、打开过一次再按' })
  jyBusy = true
  stopT = renderTicker($, secs => { emit($, { type: 'jianying', seq, state: 'run', msg: '做剪映草稿中 ' + secs + ' 秒' }); void flush($) })   // 第一次装工具要几分钟：一直报进度，面板才不会当成没回应
  try {
    await say({ state: 'run', msg: '做剪映草稿中' })
    const script = (await home($)) + '/jianying_export.py'
    await $.fs.write(script, JY_PY)
    const dt = new Date(), pad = (n: number) => String(n).padStart(2, '0')
    const stem = base(proj).replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) + '_' + dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate())
    let name = stem
    for (let k = 2; k < 100 && await $.fs.stat(d.dir + '/' + name).then(() => true).catch(() => false); k++) name = stem + '_' + k
    const args = [script, proj, name, d.dir]
    const win = await isWin($)
    // 导出工具装在自己的 venv（~/.longge-live/jyenv）：不碰系统 Python，Mac 的 Homebrew Python 也不会被 PEP 668 挡
    const venv = (await home($)) + '/jyenv', vpy = venv + (win ? '/Scripts/python.exe' : '/bin/python')
    const hasV = async () => !!(await $.fs.stat(vpy).catch(() => null))
    const tries: string[][] = [['uv', 'run', '-q', '--with', 'pyJianYingDraft', 'python', ...args]]
    if (await hasV()) tries.push([vpy, ...args])
    tries.push([win ? 'python' : 'python3', ...args])
    if (win) tries.push(['py', ...args])   // Windows：python 叫不起（或缺套件）才改用 py
    let r: any = null, last = '', inst = '', ms = 0
    for (const argv of tries) {
      if (argv[0] === 'py' && !(r && noPython(r, ms))) break
      const t0 = Date.now()
      r = await runLong($, argv, { cwd: proj, timeoutMs: 900000 }).catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) }))
      ms = Date.now() - t0
      if (r.exitCode === 0) break
      if (argv[0] === 'py' && pyKeep(null, r) === null) break   // 没有 py 启动器：保留上一个 python 的错误原文
      last = String(r.stderr || r.stdout || '')
      if (/No module named .?pyJianYingDraft/.test(last) && argv[0] !== 'uv' && argv[0] !== vpy && !inst) {   // 没有导出工具：建 venv 自动装一次
        await say({ state: 'run', msg: '第一次用：安装剪映导出工具（要几分钟）' })
        let m: any = { exitCode: 0 }
        if (!(await hasV())) m = await runLong($, [argv[0]!, '-m', 'venv', venv], { timeoutMs: 300000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
        if (m.exitCode === 0) m = await runLong($, [vpy, '-m', 'pip', 'install', '-q', '--disable-pip-version-check', 'pyJianYingDraft'], { timeoutMs: 900000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
        inst = m.exitCode === 0 ? 'ok' : String(m.stderr || m.stdout || '装不上').trim()
        if (m.exitCode === 0) {
          r = await runLong($, [vpy, ...args], { cwd: proj, timeoutMs: 900000 }).catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) }))
          if (r.exitCode === 0) break
          last = String(r.stderr || r.stdout || '')
        }
      }
    }
    if (!r || r.exitCode !== 0) {
      try { $.ui.log('longge-live 剪映草稿失败原文：' + (last + (inst && inst !== 'ok' ? '\n安装：' + inst : '')).slice(-3000), { to: 'debug' }) } catch {}
      const tail = (s: string) => (s.trim().split(/\r?\n/).filter(Boolean).pop() || '').replace(/^(Error:\s*)+/i, '').slice(0, 100)
      const msg = inst && inst !== 'ok' ? '剪映导出工具装不上：回到 Claude 对话说『帮我装 pyJianYingDraft』（' + tail(inst) + '）'
        : !/Traceback/.test(last) && /ENOENT|is not recognized as|不是内部或外部命令|Python was not found|9009/i.test(last) ? '这台电脑叫不起 Python：回到 Claude 对话说『帮我装好 Python』'
        : /No module named .?pyJianYingDraft/.test(last) ? '剪映导出工具装不上：回到 Claude 对话说『帮我装 pyJianYingDraft』'
        : '剪映导出出错了：回到 Claude 对话说『剪映草稿没做成，帮我看看』' + (tail(last) ? '（' + tail(last) + '）' : '')
      return say({ state: 'fail', msg })
    }
    let info: any = {}
    try { info = JSON.parse(String(r.stdout).trim().split('\n').pop() || '{}') } catch {}
    await say({ state: 'done', name, app: d.app, dir: d.dir + '/' + name, info, msg: d.app + '草稿做好了' })
  } finally { stopT(); jyBusy = false }
}

/* 出草稿（不出新版本号，盖掉 preview_draft.mp4）+ 剪辑表整份重读 */
// 出片期间每 15 秒报一次「已经几秒」：面板才不会看起来像卡住。回传停掉的函式（出完一定要叫）
function renderTicker($: any, say: (secs: number) => void) {
  const box = { on: true }, t0 = Date.now()
  void (async () => {
    try {
      while (box.on) {
        await $.clock.sleep(15000)
        if (!box.on) break
        say(Math.round((Date.now() - t0) / 1000))
      }
    } catch {}
  })()
  return () => { box.on = false }
}
async function draftAndReload($: any, proj: string, rend: string[], seq: number, applied: { eid: number, ver: any }[], left: number[], okMsg: string, hb = '') {
  const FS = TABLES
  const snap = async () => { const o: any = {}; for (const f of FS) { try { o[f] = String(await $.fs.read(proj + '/' + f)) } catch {} } return o }
  // 剪辑表整份重读（面板轨道换新）：只重读内容有变的那几个
  const reread = async (only?: string[]) => {
    autoQuick = true
    try {
      for (const f of FS) {
        if (only && !only.includes(f)) continue
        const p = proj + '/' + f
        const st = await $.fs.stat(p).catch(() => null)
        if (st) { mtimes.set(p, st.mtimeMs); await readTable($, p) }
      }
    } finally { autoQuick = false }
  }
  // 先换轨道、交代哪些改好了，再出片：出片那几秒用户接着改，改的就是新轨道，不会丢
  dur = 0   // 剪短后总长要能变短：三个剪辑表整份重读时重新算
  // 重读到交代改好了之间先不写 live.js：「reset + 片段 + applied」一定同一批到面板
  // 背景重出（AI 做完自动出，seq 是负数）：带 bg、不带 final，面板不会当成自己那批去解锁
  const bg = seq < 0
  holdN++
  try {
    await reread()
    emit($, { type: 'steps', steps: await stepList($, proj) })
    emit($, { type: 'applied', seq, bg, ids: applied.map(a => a.eid), applied, left, wrote: !!hb })
    emit($, { type: 'auto', state: 'render', seq, bg, msg: '出草稿中' })
  } finally { holdN-- }
  await flush($)
  const pre = await snap()
  const t0 = Date.now()
  let ok = false, why = '', gradeNote = ''
  // 长片在慢电脑上 10 分钟出不完：照片长放宽（每秒片长给 3 秒，最少 10 分钟、最多 1 小时）
  const tryRun = async (argv: string[]) => runLong($, argv, { cwd: proj, env: { LONGGE_DRAFT: '1', LONGGE_OUT: 'preview_draft.mp4', PYTHONIOENCODING: 'utf-8' }, timeoutMs: Math.min(3600000, Math.max(600000, (Number(dur) || 0) * 3000)) })
  // 出草稿期间每 15 秒送一次心跳（只送阶段字，秒数由面板自己数，免得出现两个秒数）
  let lab = '出草稿中'
  await waitOther($, proj, m => { emit($, { type: 'auto', state: 'render', seq, bg, msg: m }); void flush($) })
  const unb = busyMark($, proj)   // 出草稿期间告诉别的对话：这个项目正在出片
  const stopTick = renderTicker($, () => { emit($, { type: 'auto', state: 'render', seq, bg, msg: lab }); void flush($) })
  try {
    // 抠像：先把要抠的素材段落换好背景，剪辑表暂时指过去，出完马上放回
    let bNote = ''
    const kp = await keyPrepare($, proj, false, m => { lab = m; emit($, { type: 'auto', state: 'render', seq, msg: m }); void flush($) }).catch((e: any) => ({ restore: async () => {}, note: ' · 抠像没做：' + String(e).slice(0, 80) }))
    let r: any
    try {
      lab = '出草稿中'
      if (kp) { emit($, { type: 'auto', state: 'render', seq, msg: '出草稿中' }); await flush($) }
      const tRun = Date.now()
      r = await tryRun(rend).catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) }))
      if (r.exitCode !== 0 && rend[0] === 'python' && noPython(r, Date.now() - tRun)) r = pyKeep(r, await tryRun(['py', ...rend.slice(1)]).catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) })))   // 只有「找不到 python」才改用 py；超时或程序出错重跑也一样
      if (r.exitCode === 0) bNote = await behindApply($, proj, rend, 'preview_draft.mp4', false, m => { lab = m; emit($, { type: 'auto', state: 'render', seq, msg: m }); void flush($) })
    } finally { if (kp) await kp.restore() }
    ok = r.exitCode === 0
    if (ok) gradeNote = (kp ? kp.note : '') + bNote + await gradeFallback($, proj, rend, 'preview_draft.mp4', false)
    if (ok) { try { await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', '-i', 'preview_draft.mp4', '-c', 'copy', '.longge_clean.mp4'], { cwd: proj, timeoutMs: 120000 }) } catch {} }   // 没打码的版本：跟踪、智能选用
    if (ok) gradeNote += await blurApply($, proj, rend, 'preview_draft.mp4', false)
    if (ok && (await layoutHasFont($, proj)) && !(await scriptKnows($, proj, rend, /capFont/))) { gradeNote += ' · 字体已存好，但这个项目的出片程序还不会换字体'; emit($, { type: 'cappos_nosupport', seq, what: 'font' }) }
    if (ok && (await layoutHasEls($, proj)) && !(await scriptKnows($, proj, rend, /\bels\b/))) { gradeNote += ' · 元素位置已存好，但这个项目的出片程序还不会照 els 叠图层'; emit($, { type: 'cappos_nosupport', seq, what: 'els' }) }
    if (ok && (await layoutHasPos($, proj)) && !(await scriptKnows($, proj, rend, /capPos/))) { gradeNote += ' · 字幕位置已存好，但这个项目的出片程序还不会照位置出字幕'; emit($, { type: 'cappos_nosupport', seq }) }
    if (!ok) why = friendly(r.stderr || r.stdout || '出片程序出错', $)
  } catch (err) { why = friendly(err, $) } finally { stopTick(); unb() }
  // 出片程序若顺手整理过剪辑表：记下来（撤销比对用），内容真的变了才再重读
  const post = await snap()
  const changed = FS.filter(f => post[f] !== pre[f])
  // 出草稿这几秒 AI 也在改档：那是 AI 改的，不能算进学员这一步（不然撤销会把 AI 刚改的一起撤掉）
  if (hb && changed.length && !toolBusy && toolAt < t0) {
    try { const a = JSON.parse(String(await $.fs.read(hb + '/after.json'))); for (const f of changed) if (post[f] != null) a[f] = post[f]; await $.fs.write(hb + '/after.json', JSON.stringify(a)) } catch {}
  }
  // 出片后第二次重读也一样：重读和「做完」同一批到面板
  holdN++
  try {
    if (changed.length) await reread(changed)
    else for (const f of FS) { const st = await $.fs.stat(proj + '/' + f).catch(() => null); if (st) mtimes.set(proj + '/' + f, st.mtimeMs) }
    emit($, { type: 'auto', state: ok ? 'done' : 'fail', final: !bg, seq, bg, ...(ok ? {} : { wrote: true }), msg: ok ? `${okMsg} · ${((Date.now() - t0) / 1000).toFixed(1)} 秒${gradeNote}` : '出草稿失败。' + why })
  } finally { holdN-- }
  await rescan($)
  await flush($)
}

// 开工：接回项目、开本机通道。授权还没确认好（例如 Claude 刚开、网路还没通）就先等，确认好再开 ——
// 以前是直接放弃：通道是 0、项目是空的，之后别的动作又把空项目写进 live.js，桌面剪辑器就接不回上次的项目
let booted = false, booting = false, waitingGate = false
let holdN = 0   // 暂停写 live.js 的人数：大于 0 就先不写（换项目、出草稿重读各自加减，不互相盖掉）
// ---------- 工作台网页跟着插件更新 ----------
// 以前只有打 /longge-live 才把新版网页抄过去：从 Dock / 桌面图标开的工作台一直是旧版。
// 现在：写 live.js 的那个对话一开始就对一下，不一样就换新；live.js 带版本号，开着的工作台看到版本不同会自己重新整理一次。
let UIV = '', uiSynced = false
async function syncUi($: any) {
  const src = String(await $.fs.read($.plugin.root + '/ui/index.html'))
  let h = 5381; for (let i = 0; i < src.length; i++) h = ((h * 33) ^ src.charCodeAt(i)) >>> 0
  const v = h.toString(36) + src.length.toString(36), tag = `<script>window.__UIV='${v}'</script>`
  const dest = (await home($)) + '/index.html'
  const cur = await $.fs.read(dest).then(String).catch(() => '')
  if (!cur.includes(tag)) {
    const out = /<head[^>]*>/i.test(src) ? src.replace(/<head[^>]*>/i, m => m + tag) : tag + src
    await $.fs.write(dest + '.tmp', out)
    try { await $.fs.rename(dest + '.tmp', dest) } catch { await $.fs.write(dest, out) }
  }
  UIV = v
}
async function boot($: any) {
    if (booted || booting || !gate().ok) return
    booting = true
    try {
      await home($)
      let last = ''
      try { last = String(await $.fs.read((await home($)) + '/project.txt')).trim() } catch {}
      const lastOk = last && await $.fs.stat(last + '/timeline.json').then(() => true).catch(() => false)
      const cwdOk = sessCwd && await $.fs.stat(sessCwd + '/timeline.json').then(() => true).catch(() => false)
      const cwdIn = cwdOk && await okProject($, sessCwd)
      const lastIn = !cwdIn && lastOk && await okProject($, last)
      if (cwdIn) { useProject(sessCwd, false); touched.add(sessCwd) }         // 在项目资料夹里开 Claude → 就用这个
      else if (lastIn) { useProject(last, false); savedProj = last }   // 不然接着显示上次剪的项目
      booted = true
      if (cwdIn || lastIn) await rescan($).catch(() => {})
      startWatcher($)
      startBridge($)
      startBeat($)
      void libRefreshKeys($).catch(() => {})
      status($)
      // 在项目资料夹开的对话、或没有别的对话在用：接手工作台；别的资料夹开、问别的事的对话不抢正在剪的那个
      // 端口还没好就不写（写出 bridge:0 会被旧主人的心跳抢回去）：只设 takeOver，等 PORT 那次写出去
      // 别的对话正在出片（心跳带 busy）：在项目资料夹开的也先不抢，等它闲下来（或关掉，由心跳循环接手）再接手
      const oBusy = cwdIn && await otherBusy($)
      const want = (cwdIn && !oBusy) || !(await otherOwner($))
      if (oBusy) void (async () => {
        try {
          for (let k = 0; k < 1200 && await otherBusy($); k++) await $.clock.sleep(3000)
          if (await otherOwner($)) { if (bridgePort) await flush($, true); else takeOver = true }
        } catch {}
      })()
      if (!want) await flush($)
      else if (bridgePort) await flush($, true)
      else {
        takeOver = true
        void (async () => { try { await $.clock.sleep(3000); if (!bridgePort) await flush($, true) } catch {} })()   // 保底：连线程序一直起不来就照写
      }
    } finally { booting = false }
}
async function ensureBoot($: any) {
  if (!booted && gate().ok) await boot($).catch(() => {})
  else if (booted && !bridgePort && !bridging) startBridge($)   // 连线程序停了（重开次数用完）：对话一有动作就重开
}

export async function liveSessionStart($: any, e: any, next: any) {
    const r = await next(e)
    await $.command.register({ name: 'longge-live', description: '打开龙哥AI剪辑器工作台（看 AI 剪辑过程、直接在轨道上改）' })
    sessCwd = String(e.cwd || '')
    booted = false                                 // 新对话：重新挑项目（通道、监看本身不会重复开）
    if (gate().ok) await boot($)
    else if (!waitingGate) {                       // 还没确认开通：每 3 秒看一次，最多等 20 分钟
      waitingGate = true
      void (async () => { try { for (let k = 0; k < 400 && !booted; k++) { await $.clock.sleep(3000); await ensureBoot($) } } catch {} finally { waitingGate = false } })()
    }
    return r
}

export async function liveOpenPanel($: any) {
    await ensureBoot($)                            // 对话开着、过了很久才开通：这时候才把连线开起来
    const r = await openWindow($)
    return { text: r }
}

export async function liveCompose($: any, e: any, next: any) {
    const r = await next(e)
    if (!gate().ok) return r
    const names = gate().templates.map(t => `「${t.name}」（代号 ${t.id}）`).join('、')
    const only = `\n【工作台只给授权模板用】这位用户开通的模板是 ${names}。工作台只显示用这些模板剪的项目：剪片前一定先用 mcp__longge-template__rules 取这个模板的规则，再在项目资料夹建剪辑表，工作台才会显示。用户要剪不是这些模板的片时，告诉他工作台只能用在他开通的模板，不要替他建剪辑表或 .longge_template 记号来绕过。`
    const gl = [...GUARD.keys()].filter(p => projects.has(dirOf(p))).map(base)
    const gn = gl.length ? `\n【用户正在面板上一起改】用户刚在工作台面板改了 ${gl.join('、')}，已经写进档案。你要改剪辑表时，先重新读档案再改，不要拿你之前记着的旧内容整份重写；就算你重写了，插件也会把用户改的放回去（你没改的地方用用户的）。用户要你改的就照改。` : ''
    return { sections: [...r.sections, { id: 'longge-live:rule', text: RULE + only + gn, scope: 'session' as const }] }
}

  // 用户讲的话 → 「龙哥的指令」；剪贴板里有界面存的标记 → 自动附在这句话后面交给 AI
export async function liveSubmit($: any, e: any, next: any) {
    if (!gate().ok) return next(e)
    await ensureBoot($)
    let text = e.text
    if (text && !/^\s*[\/<]/.test(text)) {
      let block = ''
      if (text.includes(MARK)) block = text.slice(text.indexOf(MARK))
      else {
        const c = markQ || await readClipboard($)
        const i = c.indexOf(MARK); markQ = ''
        if (i >= 0) {
          const b = c.slice(i).trim()
          const prev = await $.fs.read((await home($)) + '/marks_sent.txt').catch(() => '')
          if (b && b !== String(prev).trim()) { block = b; text = text + '\n\n' + b }
        }
      }
      if (block) fromPanel = true
      const shown = e.text.includes(MARK) ? e.text.slice(0, e.text.indexOf(MARK)).trim() : e.text
      const ids = block ? [...block.matchAll(/^#(\d+) /gm)].map(m => Number(m[1])) : []
      const eids = block ? [...block.matchAll(/^E(\d+) /gm)].map(m => Number(m[1])) : []
      emit($, { type: 'cmd', text: (shown || '按标记改').slice(0, 120) + (ids.length + eids.length ? `（📍 带上 ${ids.length + eids.length} 个修改）` : '') })
      if (ids.length || eids.length) {
        await $.fs.write((await home($)) + '/marks_sent.txt', block)
        emit($, { type: 'marks_sent', ids, eids })
        status($, `收到 ${ids.length + eids.length} 个修改，照改中`)
      }
    }
    return next(text === e.text ? e : { ...e, text })
}

export async function liveToolCall($: any, e: any, next: any) {
    if (!gate().ok) return next(e)
    await ensureBoot($)
    const tool = String(e.tool)
    try { const fl = flowOf(tool, e); emit($, { type: 'flow', ...fl, f: fl.f ? String(fl.f).slice(0, 60) : '', t: Date.now() }) } catch {}
    // 做之前：先让代理去「做」
    if ((tool === 'Write' || tool === 'Edit') && typeof e.file_path === 'string' && WATCH.test(e.file_path)) {
      const nm = base(e.file_path).toLowerCase()
      emit($, { type: 'aiwork', file: nm, msg: 'AI 正在改' + (TBL_NAME[nm] || '剪辑表') }); await flush($)
    }
    if (tool === 'Bash' && typeof e.command === 'string') {
      if (/(timeline|layout|events|captions|sfx)\.json/.test(e.command) && !/\b(cat|head|less|type|Get-Content)\b/.test(e.command)) { emit($, { type: 'aiwork', file: '', msg: 'AI 正在改剪辑表' }); await flush($) }
      const ev = classifyBash(e.command)
      if (ev) { emit($, ev); status($, String(ev.job)) }
    } else if (tool === 'Read' && typeof e.file_path === 'string') {
      const f = e.file_path
      if (/模板|rules|规则|\.md$/i.test(f)) { emit($, { type: 'act', ag: '选条-01', job: '读规则', log: '读规则 · ' + base(f) }); setStep($, 1) }
      else if (/\.(mp4|mov|m4a|wav|mp3|srt|vtt)$/i.test(f) && !/[\/](tmp|private)[\/]/.test(f)) { emit($, { type: 'act', ag: '转写-01', job: '看素材', log: '看 ' + base(f) }); setStep($, 0) }
    } else if (/longge-template__rules/.test(tool)) {
      emit($, { type: 'act', ag: '选条-01', job: '取模板规则', log: '向龙哥授权站取模板规则' }); setStep($, 1)
    } else if (tool === 'Grep' || tool === 'Glob') {
      emit($, { type: 'act', ag: '审核-01', job: '查找', log: '查找文件' })
    }

    const t0 = Date.now(), mayWrite = /^(Write|Edit|MultiEdit|Bash|PowerShell)$/.test(String(tool))
    if (mayWrite) toolBusy++
    let ran: any
    try { ran = await next(e) } finally { if (mayWrite) { toolBusy--; toolAt = Date.now() } }
    // 取到授权模板的规则 → 记住这次对话剪的是哪个模板
    if (/longge-template__rules/.test(tool) && e.part && tplOk(String(e.template || '')) && !(ran && (ran.deny || ran.error))) sessionTpl = String(e.template)

    // 做完以后：剪辑表写好了 → 把里面的决定一个个推出去
    try {
      if ((tool === 'Write' || tool === 'Edit') && typeof e.file_path === 'string' && WATCH.test(e.file_path)) {
        const st = await $.fs.stat(e.file_path).catch(() => null)
        if (st) mtimes.set(e.file_path, st.mtimeMs)
        await claim($, dirOf(e.file_path))
        // AI 真的在改目前这个项目的剪辑表：这个对话在用工作台 → 拿回来（被新对话抢走后，继续剪就会接回来）
        // 被拒绝、改失败（档案没动）不算
        const own = projects.has(dirOf(e.file_path)) && !(ran && (ran.deny || ran.error)) && !!st && st.mtimeMs >= t0
        if (own) { takeOver = true; touched.add(dirOf(e.file_path)) }
        await readTable($, e.file_path, tool === 'Edit' && !(ran && (ran.deny || ran.error)))
        if (own) await flush($)
      } else if (tool === 'Bash') {
        if (typeof e.command === 'string') {
          const m = e.command.match(/cd\s+("([^"]+)"|'([^']+)'|(\S+))/)
          let d = m && (m[2] || m[3] || m[4])
          if (d && /^(~|\$HOME|%USERPROFILE%)(?=[\\/]|$)/.test(d)) {   // cd ~/剪辑/… 也认得
            const h = (await home($)).replace(/[\\/]\.longge-live$/, '')
            d = h + d.replace(/^(~|\$HOME|%USERPROFILE%)/, '')
          }
          if (d && (d.startsWith('/') || /^[A-Za-z]:[\\/]/.test(d))) {
            const st = await $.fs.stat(d + '/timeline.json').catch(() => null)
            if (st) {
              // 跟 discover 一样：剪辑表两分钟内改过、或「新剪一支」之后建的才算新的
              const fresh = (jobAt && st.mtimeMs > jobAt) || (Date.now() - st.mtimeMs < 120000 && st.mtimeMs > pickedAt)
              // 不是新的、别的对话正在用工作台：AI 只是 cd 进去翻旧项目，不换项目、不抢
              // 别的对话正在显示这一支（它在剪、剪辑表才刚改过）：也不算这个对话的新项目
              const busy = await otherOwner($) && (!fresh || await liveProj($) === d.replace(/[\\/]+$/, ''))
              if (!(busy && projects.size)) { await claim($, d); if (await okProject($, d)) { useProject(d, !busy); if (!busy) touched.add(d) } }
            }
          }
        }
        // 指令里提到的资料夹、新剪一支的素材旁边：AI 用程序写剪辑表、没有 cd 也认得
        await discover($, e.command).catch(() => {})
        // 用程序在开对话的资料夹写剪辑表（没有 cd）也认得
        if (!projects.size && sessCwd && await $.fs.stat(sessCwd + '/timeline.json').then(() => true).catch(() => false)) {
          // 别的对话正在显示这一支：只显示、不接手（跟 discover 一样）
          const busy = await otherOwner($) && await liveProj($) === sessCwd.replace(/[\\/]+$/, '')
          await claim($, sessCwd); if (await okProject($, sessCwd)) { useProject(sessCwd, !busy); if (!busy) touched.add(sessCwd) }
        }
        // AI 用程序改了目前项目的剪辑表、或出了新预览（preview_*.mp4，不算插件自己出的草稿）：这个对话在用工作台 → 拿回来
        // 只看这个对话真的碰过的项目；预览档要指令在出片（render/preview/ffmpeg/.mp4 或提到项目资料夹）才算
        const cmd = typeof e.command === 'string' ? e.command : ''
        for (const d of projects) if (touched.has(d)) {
          const tb = /(timeline|layout|events|captions|sfx)\.json/.test(cmd) ? TABLES : []
          const rend = /render|preview|ffmpeg|\.mp4/i.test(cmd) || cmd.includes(base(d))
          const L: any[] = rend ? await $.fs.list(d).catch(() => []) : []
          const fs = [...tb, ...L.filter(x => x.kind !== 'dir' && /^preview_(?!draft).*\.mp4$/i.test(x.name)).map(x => x.name)]
          for (const f of fs) { const st = await $.fs.stat(d + '/' + f).catch(() => null); if (st && st.mtimeMs >= t0) { takeOver = true; break } }
        }
        await rescan($)
        if (takeOver) await flush($)
      }
    } catch (err) {
      $.ui.log('longge-live: ' + String(err), { to: 'debug' })
    }
    return ran
}

  // 每次重载就换一个直播编号，窗口会自动清空重来
// ================= 工作台为主：在面板跟 AI 讲话、随时叫 AI 停 =================
let turnId: string | undefined, aiBusy = false
export async function liveTurn($: any, e: any, phase: 'start' | 'end') {
  if (!gate().ok || e.agentId !== undefined) return       // 只管主对话，不管子代理
  await ensureBoot($)
  if (phase === 'start') { turnId = e.turnId; aiBusy = true; emit($, { type: 'ai', state: 'busy' }, 'ai') }
  else if (!e.turnId || e.turnId === turnId) {
    aiBusy = false; turnId = undefined; emit($, { type: 'ai', state: e.isAborted ? 'stopped' : 'idle' }, 'ai')
    for (const proj of [...guardDirty]) {
      guardDirty.delete(proj)
      if (!projects.has(proj)) continue
      const rend = await findRenderer($, proj).catch(() => null)
      // 跟一键改 / 导出用同一把锁：不会两个 render.py 同时写草稿、同时暂改剪辑表
      if (rend) void (async () => {
        while (autoBusy) await $.clock.sleep(300)
        if (!projects.has(proj)) return
        autoBusy = true
        try { await draftAndReload($, proj, rend, -1, [], [], '已保留你在面板的改动 · 草稿重出好了') } catch {} finally { autoBusy = false }
        if (autoNext) { const n = autoNext; autoNext = null; await onEdits($, n) }
      })().catch(() => {})
    }
  }
}
async function aiControl($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  if (P.stop) {
    if (!aiBusy || !turnId) { emit($, { type: 'ai', state: 'idle', msg: 'AI 现在没在做事' }, 'ai'); await flush($); return }
    try { await $.turn.abort({ turnId }) ; status($, '你在工作台按了停，AI 停下来了') }
    catch (err) { emit($, { type: 'ai', state: 'busy', msg: '停不下来：' + String(err).slice(0, 80) }); await flush($) }
    return
  }
  const text = String(P.say || '').replace(/\u0000/g, '').trim().slice(0, 3000)
  if (!text) return
  // AI 正在做事：「马上插话」就插进这一轮，不然等它做完这一轮再说
  void $.prompt.submit(aiBusy && P.now ? { text, asUser: true, wait: false } : { text, asUser: true }).catch((err: any) => {
    emit($, { type: 'ai', state: aiBusy ? 'busy' : 'idle', msg: '送不出去：' + String(err).slice(0, 80) }); void flush($)
  })
}

// ================= 工作台自己的素材库：免费素材网站（影片、音乐、音效），下载进项目 =================
// 来源一律是可以免费商用的：Pexels、Pixabay 影片（要各自的免费钥匙）；Openverse 音乐 / 音效（不用钥匙，只取 CC0 和 CC BY）
// 以后要加别的来源（其他素材站、GitHub 上的开源音效包），在 LIB_SRC 加一行就好
type LibItem = { id: string; title: string; thumb: string; preview: string; dl: string; dur: number; w?: number; h?: number; by: string; lic: string; page: string; credit: string; src: string; kind: 'video' | 'music' | 'sfx' }
const LIB_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(pexels\.com|pixabay\.com|freesound\.org|jamendo\.com|wikimedia\.org|openverse\.org|ccmixter\.org)\//i
async function libKeys($: any): Promise<{ pexels: string; pixabay: string }> {
  let k: any = {}
  try { k = JSON.parse(String(await $.fs.read((await home($)) + '/keys.json'))) } catch {}
  return { pexels: String(k.pexels || (await $.env.get('LONGGE_PEXELS_KEY')) || ''), pixabay: String(k.pixabay || (await $.env.get('LONGGE_PIXABAY_KEY')) || '') }
}
let libHas = { pexels: false, pixabay: false }
async function libRefreshKeys($: any) { const k = await libKeys($); libHas = { pexels: !!k.pexels, pixabay: !!k.pixabay }; emit($, { type: 'lib', op: 'keys', has: libHas }, 'libkeys') }
async function getJSON($: any, url: string, headers: any = {}) {
  const r = await $.http.fetch(url, { headers: { Accept: 'application/json', ...headers }, timeoutMs: 20000 })
  const keyed = !!headers.Authorization || /[?&]key=/.test(url)   // 用了学员自己贴的钥匙
  if (!r.ok && keyed && (r.status === 401 || r.status === 403 || (r.status === 400 && /key/i.test(String(r.text || ''))))) throw new Error('BADKEY')   // 面板收到就重新显示贴钥匙的表单
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? '钥匙不对或没开通（' + r.status + '）' : r.status === 429 ? '这个小时搜太多次了，等一下再搜' : '素材网站回 ' + r.status)
  return JSON.parse(r.text)
}
async function libSearch($: any, src: string, q: string, page: number): Promise<{ items: LibItem[]; more: boolean }> {
  const k = await libKeys($), Q = encodeURIComponent(q)
  if (src === 'pexels') {
    if (!k.pexels) throw new Error('NOKEY')
    const d = await getJSON($, `https://api.pexels.com/videos/search?query=${Q}&orientation=portrait&size=medium&per_page=20&page=${page}`, { Authorization: k.pexels })
    const items = (d.videos || []).map((v: any): LibItem => {
      const fs = (v.video_files || []).filter((f: any) => /mp4/i.test(f.file_type || '') && f.link)
      const best = fs.filter((f: any) => (f.height || 0) >= (f.width || 0)).sort((a: any, b: any) => Math.abs((a.height || 0) - 1920) - Math.abs((b.height || 0) - 1920))[0] || fs[0] || {}
      const small = fs.slice().sort((a: any, b: any) => (a.width || 9e9) - (b.width || 9e9))[0] || best
      const by = (v.user && v.user.name) || 'Pexels'
      return { id: 'px' + v.id, title: (String(v.url || '').match(/video\/([^/]+?)-\d+\/?$/) || [, '影片 ' + v.id])[1]!.replace(/-/g, ' '), thumb: v.image || '', preview: small.link || '', dl: best.link || '', dur: v.duration || 0, w: best.width, h: best.height, by, lic: 'Pexels License（免费商用）', page: v.url || 'https://www.pexels.com', credit: `影片：${by} / Pexels（${v.url || ''}）`, src: 'Pexels', kind: 'video' }
    }).filter((x: LibItem) => x.dl)
    return { items, more: !!d.next_page }
  }
  if (src === 'pixabay') {
    if (!k.pixabay) throw new Error('NOKEY')
    const d = await getJSON($, `https://pixabay.com/api/videos/?key=${encodeURIComponent(k.pixabay)}&q=${Q}&per_page=20&page=${page}&safesearch=true`)
    const items = (d.hits || []).map((v: any): LibItem => {
      const V = v.videos || {}, best = V.large && V.large.url ? V.large : V.medium || V.small || {}, small = V.tiny || V.small || best
      return { id: 'pb' + v.id, title: String(v.tags || '影片 ' + v.id), thumb: best.thumbnail || small.thumbnail || '', preview: small.url || '', dl: best.url || '', dur: v.duration || 0, w: best.width, h: best.height, by: v.user || 'Pixabay', lic: 'Pixabay License（免费商用）', page: v.pageURL || 'https://pixabay.com', credit: `影片：${v.user || ''} / Pixabay（${v.pageURL || ''}）`, src: 'Pixabay', kind: 'video' }
    }).filter((x: LibItem) => x.dl).sort((a: LibItem, b: LibItem) => Number((b.h || 0) >= (b.w || 0)) - Number((a.h || 0) >= (a.w || 0)))   // 竖的排前面
    return { items, more: (d.totalHits || 0) > page * 20 }
  }
  if (src === 'music' || src === 'sfx') {
    const len = src === 'sfx' ? 'short' : 'medium,long'
    const d = await getJSON($, `https://api.openverse.org/v1/audio/?q=${Q}&license=cc0,by&length=${len}&page_size=20&page=${page}&mature=false`)
    const items = (d.results || []).map((a: any): LibItem => {
      const lic = String(a.license || '').toLowerCase() === 'cc0' ? 'CC0（免费商用，不用标出处）' : 'CC BY（免费商用，要标出处）'
      return { id: 'ov' + a.id, title: String(a.title || '无标题'), thumb: a.thumbnail || '', preview: a.url || '', dl: a.url || '', dur: Math.round((a.duration || 0) / 1000), by: a.creator || '', lic, page: a.foreign_landing_url || '', credit: String(a.attribution || `${a.title} by ${a.creator} (${a.license} ${a.license_version || ''})`), src: a.source === 'jamendo' ? 'Jamendo' : a.source === 'freesound' ? 'Freesound' : /wikimedia/.test(String(a.source)) ? 'Wikimedia' : a.source === 'ccmixter' ? 'ccMixter' : String(a.source || 'Openverse'), kind: src as 'music' | 'sfx' }
    }).filter((x: LibItem) => x.dl && LIB_HOSTS.test(x.dl))
    if (src === 'sfx') items.sort((a: LibItem, b: LibItem) => (a.dur || 999) - (b.dur || 999))   // 音效：短的排前面
    return { items, more: (d.page_count || 0) > page }
  }
  throw new Error('不认得的来源')
}
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '素材'
// 挑好还没下载完的档名先登记（10 分钟内有效）：连按两个同名素材不会挑到同一个名字、写同一个 .part
const RESV = new Map<string, number>()
function ex($: any, p: string) { return $.fs.stat(p).then(() => true).catch(() => false) }
async function freeName($: any, dir: string, stem: string, ext: string) {
  for (let k = 1; k < 500; k++) {
    const n = `${stem}${k > 1 ? '_' + k : ''}${ext}`, p = dir + '/' + n, r = RESV.get(p)
    if (r && Date.now() - r < 600e3) continue
    RESV.set(p, Date.now())   // 先登记再查档（中间有 await，别的下载会看到这个名字已经被占）
    if (!(await ex($, p)) && !(await ex($, p + '.part'))) return n
    RESV.delete(p)
  }
  return `${stem}_${Date.now()}${ext}`
}
// 出处档排队写：同时下载好几个也不会互相盖掉一笔
let credQ: Promise<void> = Promise.resolve()
function addCredit($: any, cf: string, line: string) {
  return (credQ = credQ.catch(() => {}).then(async () => {
    // 素材已经下载好了：出处档正被别的程序开着、写不进去，就另外存一份「_补」，不能说成下载失败
    for (const f of [cf, cf.replace(/\.txt$/, '_补.txt')]) {
      try {
        const old = String(await $.fs.read(f).catch(() => ''))
        await $.fs.write(f, (old ? old.trimEnd() + '\n' : '这个项目从网上素材库下载的素材（标「要标出处」的，发片时请把出处写在影片说明里）：\n') + line)
        return
      } catch {}
    }
    status($, '素材下载好了，但出处写不进档案，请自己记下来：' + line.trim().slice(0, 200))
  }))
}
async function download($: any, url: string, dest: string) {
  const tmp = dest + '.part'
  const r = await $.process.run([(await isWin($)) ? 'curl.exe' : 'curl', '-sSL', '--fail', '--max-time', '300', '-A', 'longge-workbench', '-o', tmp, url], { timeoutMs: 320000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
  if (r.exitCode !== 0) { try { await $.fs.remove(tmp) } catch {} ; throw new Error('下载失败：' + String(r.stderr || '').trim().slice(0, 120)) }
  const st = await $.fs.stat(tmp).catch(() => null)
  if (!st || st.size < 1000) { try { await $.fs.remove(tmp) } catch {} ; throw new Error('下载到的档案是空的') }
  await $.fs.rename(tmp, dest)
}
async function library($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const seq = Number(P.seq) || 0
  const say = async (o: any) => { emit($, { type: 'lib', seq, ...o }); await flush($) }
  if (P.lib === 'fonts' || P.lib === 'fontget') {
    const proj = [...projects][0]
    const has = async (f: any) => !!proj && !!(await $.fs.stat(proj + '/' + fontFile(f)).catch(() => null))
    if (P.lib === 'fonts') {
      const list = []
      for (const f of FONTS) list.push({ id: f.id, name: f.name, zh: f.zh, mb: f.mb, tag: f.tag, file: fontFile(f), got: await has(f), ...(proj && await has(f) ? { url: fileUrl(proj + '/' + fontFile(f)) } : {}) })
      return say({ op: 'fonts', list })
    }
    const f = FONTS.find(x => x.id === P.id)
    if (!f) return say({ op: 'fail', msg: '没有这个字体' })
    if (!proj) return say({ op: 'fail', msg: '还没有在剪的项目' })
    try {
      if (!(await has(f))) {
        await $.fs.write(proj + '/字体/.keep', '')
        await say({ op: 'fontgetting', id: f.id })
        await download($, FONT_BASE + f.path, proj + '/' + fontFile(f))
        await addCredit($, proj + '/素材/素材出处与授权.txt', `- ${fontFile(f)}：字体 ${f.zh}（${f.name}），Google Fonts ｜ SIL Open Font License 1.1，可免费商用，不用标出处 ｜ https://fonts.google.com/specimen/${f.name.replace(/ /g, '+')}\n`)
      }
      return say({ op: 'fontgot', id: f.id, name: f.name, file: fontFile(f), url: fileUrl(proj + '/' + fontFile(f)) })
    } catch (err) { return say({ op: 'fail', id: 'font:' + f.id, msg: String((err as any)?.message || err).slice(0, 160) }) }
  }
  if (P.lib === 'keys') {
    const f = (await home($)) + '/keys.json'
    let k: any = {}
    try { k = JSON.parse(String(await $.fs.read(f))) } catch {}
    for (const n of ['pexels', 'pixabay']) if (typeof P[n] === 'string') k[n] = P[n].trim().slice(0, 200)
    await $.fs.write(f, JSON.stringify(k))
    await libRefreshKeys($); return say({ op: 'saved' })
  }
  if (P.lib === 'search') {
    const q = String(P.q || '').trim().slice(0, 80)
    if (!q) return say({ op: 'fail', msg: '先打要找什么' })
    try {
      const { items, more } = await libSearch($, String(P.src), q, Math.max(1, Math.min(50, Number(P.page) || 1)))
      return say({ op: 'results', src: P.src, page: Number(P.page) || 1, items, more })
    } catch (err) {
      const m = String((err as any)?.message || err)
      return say({ op: 'fail', msg: m === 'NOKEY' || m === 'BADKEY' ? m : '搜不到：' + m.slice(0, 120), src: P.src })
    }
  }
  if (P.lib === 'get') {
    const it = P.item || {}
    const proj = [...projects][0]
    if (!proj) return say({ op: 'fail', msg: '还没有在剪的项目：先按「新剪一支」开始剪，再加素材' })
    if (!LIB_HOSTS.test(String(it.dl || ''))) return say({ op: 'fail', msg: '这个下载网址不是素材库的来源，不下载' })
    const kind = it.kind === 'sfx' ? 'sfx' : it.kind === 'music' ? 'music' : 'video'
    const dir = proj + (kind === 'sfx' ? '/音效' : '/素材')
    const ext = kind === 'video' ? '.mp4' : (String(it.dl).match(/\.(mp3|wav|ogg|m4a)(\?|$)/i)?.[0].replace(/\?$/, '') || '.mp3')
    const stem = (kind === 'video' ? '网上影片_' : kind === 'music' ? '音乐_' : '') + safeName(String(it.title || ''))
    let name = ''
    try {
      await $.fs.write(dir + '/.keep', '')
      name = await freeName($, dir, stem, ext)
      await say({ op: 'getting', id: it.id, name })
      await download($, String(it.dl), dir + '/' + name)
      // 出处一律记下来（CC BY 一定要在影片说明写出处）
      await addCredit($, proj + '/素材/素材出处与授权.txt', `- ${name}：${String(it.credit || '').slice(0, 300)} ｜ ${String(it.lic || '')} ｜ ${String(it.page || '')}\n`)
      if (kind !== 'sfx') await rescan($)
      return say({ op: 'got', id: it.id, kind, name, path: dir + '/' + name, credit: it.credit, lic: it.lic })
    } catch (err) { return say({ op: 'fail', id: it.id, msg: String((err as any)?.message || err).slice(0, 160) }) }
    finally { if (name) RESV.delete(dir + '/' + name) }
  }
}

// ================= 在这台电脑自己做：图片做成动态、动态字卡（免费，不用网路、不花点数） =================
async function cardFont($: any) {
  const L = (await isWin($))
    ? ['C:/Windows/Fonts/msyhbd.ttc', 'C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf']
    : ['/System/Library/Fonts/STHeiti Medium.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc', '/Library/Fonts/Arial Unicode.ttf', '/System/Library/Fonts/PingFang.ttc']
  for (const f of L) if (await $.fs.stat(f).then(() => true).catch(() => false)) return f
  return ''
}
const ffq = (p: string) => "'" + p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'") + "'"   // 滤镜里的档名
let clipBusy = false
async function makeClip($: any, raw: string) {
  let P: any = {}
  try { P = JSON.parse(raw) } catch { return }
  if (P.key !== BKEY || !gate().ok) return
  const seq = Number(P.seq) || 0, kind = P.motion ? 'motion' : 'card'
  const say = async (o: any) => { emit($, { type: 'clip', seq, kind, ...o }); await flush($) }
  const proj = [...projects][0]
  if (!proj) return say({ state: 'fail', msg: '还没有在剪的项目：先按「新剪一支」开始剪' })
  if (clipBusy) return say({ state: 'fail', msg: '上一个还在做，等一下' })
  clipBusy = true
  try {
    await say({ state: 'run' })
    const dir = proj + '/素材'
    await $.fs.write(dir + '/.keep', '')
    const sec = Math.max(1.5, Math.min(10, Number(P.sec) || (kind === 'motion' ? 4 : 3)))
    const F = Math.round(sec * 30)
    let args: string[], name: string
    if (kind === 'motion') {
      const src = String(P.path || '')
      if (!src.startsWith(proj) || !/\.(png|jpe?g|webp)$/i.test(src) || !(await $.fs.stat(src).catch(() => null))) return say({ state: 'fail', msg: '找不到这张图（只能用项目素材里的图片）' })
      const st = String(P.style || 'in')
      const zp = st === 'out' ? `z='1.18-0.18*on/${F}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`
        : st === 'left' ? `z=1.15:x='(iw-iw/zoom)*(1-on/${F})':y='ih/2-(ih/zoom/2)'`
        : st === 'right' ? `z=1.15:x='(iw-iw/zoom)*on/${F}':y='ih/2-(ih/zoom/2)'`
        : st === 'up' ? `z=1.15:x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(1-on/${F})'`
        : `z='1+0.18*on/${F}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'`
      name = await freeName($, dir, '动态_' + safeName(base(src).replace(/\.[^.]+$/, '')), '.mp4')
      args = ['-loop', '1', '-framerate', '30', '-t', String(sec), '-i', src, '-vf', `scale=2160:3840:force_original_aspect_ratio=increase,crop=2160:3840,zoompan=${zp}:d=1:s=1080x1920:fps=30,format=yuv420p`]
    } else {
      const font = await cardFont($)
      if (!font) return say({ state: 'fail', msg: '这台电脑找不到中文字体' })
      const main = String(P.text || '').trim().slice(0, 40), sub = String(P.sub || '').trim().slice(0, 40)
      if (!main) return say({ state: 'fail', msg: '先写字卡上的字' })
      const col = /^#?[0-9a-f]{6}$/i.test(String(P.color || '')) ? '0x' + String(P.color).replace('#', '') : '0xf5c451'
      const bg = /^#?[0-9a-f]{6}$/i.test(String(P.bg || '')) ? '0x' + String(P.bg).replace('#', '') : '0x0b0f14'
      const wd = (await home($)) + '/card'
      const ff = ffq(font)
      const st = String(P.style || 'title')
      // 一行放得下几个字：中文算 1 格，英文、数字算 0.6 格；画面宽 1080，左右各留 50
      const wide = (s: string) => [...s].reduce((n, c) => n + (/[\x00-\x7f]/.test(c) ? .6 : 1), 0), max = 980
      const fit = (s: string, size: number, whole = false): { L: string[], size: number } => {
        const one = Math.floor(max / Math.max(1, wide(s)))
        if (one >= size) return { L: [s], size }
        if (whole && one >= size * .4) return { L: [s], size: one }   // 数字卡：整串不拆开，缩小就好
        // 分两行：挑两行最接近一样长的地方断；空格、标点后面优先，英文单字和数字中间不断
        const cs = [...s]; let k = Math.ceil(cs.length / 2), bd = 1e9
        for (let i = 1; i < cs.length; i++) {
          const a = cs[i - 1]!, b = cs[i]!
          if (/[\x21-\x7e]/.test(a) && /[\x21-\x7e]/.test(b) || /[，。、！？：；,.!?:;）)」』”%]/.test(b)) continue
          const d = Math.max(wide(cs.slice(0, i).join('')), wide(cs.slice(i).join(''))) - (/[\s，。、！？：；,.!?:;]/.test(a) ? 1.5 : 0)
          if (d < bd) { bd = d; k = i }
        }
        const L = [cs.slice(0, k).join('').trim(), cs.slice(k).join('').trim()].filter(Boolean)
        return { L, size: Math.min(size, Math.floor(max / Math.max(1, ...L.map(wide)))) }
      }
      // 每一行各自放中间（一整段 drawtext 会靠左对齐）；字照原样出，% 不当成特别记号
      const lines = async (nm: string, f: { L: string[], size: number }, rest: string, y: (i: number, n: number, h: number) => string) => {
        const out: string[] = [], h = Math.round(f.size * 1.22)
        for (let i = 0; i < f.L.length; i++) { const p = wd + '/' + nm + (i || '') + '.txt'; await $.fs.write(p, f.L[i] || ' '); out.push(`drawtext=fontfile=${ff}:textfile=${ffq(p)}:expansion=none:fontsize=${f.size}:${rest}:x=(w-tw)/2:y=${y(i, f.L.length, h)}`) }
        return out.join(',')
      }
      let vf = ''
      if (st === 'num') {
        // 只有纯数字才做「从 0 跳上去」；有小数、%、RM、万、逗号、字的，照打的字淡入（以前会被改成别的数字）
        const n = Number(main), f = fit(main, 210, true)
        vf = (/^\d{1,9}$/.test(main) && String(n) === main
          ? `drawtext=fontfile=${ff}:text='%{eif\\:min(${n}\\,${n}*pow(min(t/1.2\\,1)\\,0.5))\\:d}':fontsize=${f.size}:fontcolor=${col}:x=(w-tw)/2:y=h/2-th`
          : await lines('main', f, `fontcolor=${col}:alpha='min(t/0.35\\,1)'`, (i, k, h) => k < 2 ? 'h/2-th' : `h/2-${(k - i) * h}`)) + ','
          + await lines('sub', fit(sub || ' ', 64), `fontcolor=white:alpha='min(t/0.4\\,1)'`, (i, _k, h) => `h/2+${70 + i * h}`)
      } else if (st === 'key') {
        vf = `drawbox=x=0:y=ih/2-170:w=iw:h=340:color=${col}@0.95:t=fill:enable='gte(t\\,0.12)',`
          + await lines('main', fit(main, 120), `fontcolor=0x111111:alpha='min(t/0.3\\,1)'`, (i, k, h) => (k < 2 ? 'h/2-th/2' : `h/2-${Math.round(k * h / 2) - i * h}+(${h}-th)/2`) + '+40*(1-min(t/0.3\\,1))') + ','
          + await lines('sub', fit(sub || ' ', 56), `fontcolor=white:alpha='max(0\\,min((t-0.35)/0.35\\,1))'`, (i, _k, h) => `h/2+${220 + i * h}`)
      } else {
        vf = `drawbox=x=(iw-560)/2:y=ih/2+70:w=560:h=10:color=${col}:t=fill:enable='gte(t\\,0.25)',`
          + await lines('main', fit(main, 96), `fontcolor=white:alpha='min(t/0.35\\,1)'`, (i, k, h) => (k < 2 ? 'h/2-th-20' : `h/2-${20 + (k - i) * h}`) + '+60*(1-min(t/0.35\\,1))') + ','
          + await lines('sub', fit(sub || ' ', 54), `fontcolor=${col}:alpha='max(0\\,min((t-0.3)/0.35\\,1))'`, (i, _k, h) => `h/2+${120 + i * h}`)
      }
      name = await freeName($, dir, '字卡_' + safeName(main), '.mp4')
      args = ['-f', 'lavfi', '-i', `color=c=${bg}:s=1080x1920:d=${sec}:r=30`, '-vf', vf + ',format=yuv420p']
    }
    const out = dir + '/' + name
    const r = await $.process.run([mediaCommand('ffmpeg'), '-v', 'error', '-y', ...args, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', '30', '-t', String(sec), '-an', out + '.part.mp4'], { timeoutMs: 180000 }).catch((e: any) => ({ exitCode: -1, stderr: String(e) }))
    if (r.exitCode !== 0) { try { $.ui.log('longge-live 字卡 / 动态图没做成：' + String(r.stderr || '').slice(-2000), { to: 'debug' }) } catch {} ; return say({ state: 'fail', msg: kind === 'motion' ? '这张图做不成影片：换一张图再试；还是不行，在左边「龙哥的指令」打「帮我把这张图做成影片」' : '字卡没做成：换几个字再试一次；还是不行，在左边「龙哥的指令」打「帮我做一张字卡」' }) }
    await $.fs.rename(out + '.part.mp4', out)
    await rescan($)
    return say({ state: 'done', name, path: out, url: fileUrl(out), sec })
  } finally { clipBusy = false }
}

export async function liveSessionEnd($: any, e: any, next: any) { sid = 'S' + Date.now().toString(36); return next(e) }
// KEEPCUT-UI-FIX-2612
