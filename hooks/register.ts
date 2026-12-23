// 龙哥剪辑模板（授权版）
// 模板规则不放在这个插件里：每次要用都联网向龙哥的授权站拿，授权有效才给。
// 开通：/longge-login Gmail 名字 → 验证码寄到 Gmail → /longge-code 验证码
// 取消订阅、扣款失败、龙哥停用 → 拿不到规则，模板就用不了。
import type { Register } from 'claude-code'
import { resetLocal, primeLocal, prepareLocal, prepareSoon, localHint, localTranscript } from './preflight'
import { liveSpeechProject, liveSessionStart, liveCompose, liveSubmit, liveToolCall, liveSessionEnd, liveOpenPanel, liveSetGate, liveTurn, isWin, b64utf16 } from './live'

import { workbench, registerWorkbench, workbenchHint } from './workbench'

const VERSION = '0.4.58'
const TOOL = 'rules'
const TOOL_FULL = 'mcp__longge-template__rules'
const WATERMARK = /龙哥剪辑模板 · 授权给 .{1,60} · 编号 [0-9a-f]{10}|[​‌]{16,}/
// 授权站在每一行正文后面藏的买家编号（隐形字）
const LINE_TAG = /\u2060[\u2061-\u2064]{20}\u2060/g
const LINE_TAG_REVOKE = 4   // 一次搬 ≥ 4 行带编号的正文 → 挡下 + 回报（第一次只挡下，第二次停用）
function lineTags(v: any) { let n = 0; for (const t of texts(v)) n += (t.match(LINE_TAG) || []).length; return n }
function stripTags(v: any): any {
  if (typeof v === 'string') return v.replace(LINE_TAG, '')
  if (Array.isArray(v)) return v.map(stripTags)
  if (v && typeof v === 'object') { const o: any = {}; for (const k of Object.keys(v)) o[k] = stripTags(v[k]); return o }
  return v
}

// ---------------------------------------------------------------- 防复制：认得规则正文
// 只认最上面那行浮水印的话，删掉那行就能偷走。所以每次取到规则，就记下正文的「指纹」
// （每 12 个字算一个杂凑值，只存数字、不存文字），之后任何工具的参数或结果里出现一大段
// 一样的文字（就算改了标点、加了空格、转成 base64 / 十六进制 / \u 转义、整段倒过来）都认得出来。
const K = 12              // 每 12 个字一组
const DENY_AT = 20        // 一次出现 ≥ 20 组（约一整句规则）→ 挡下
const REVOKE_AT = 80      // 一次 ≥ 80 组（约四句以上）→ 挡下 + 回报（第一次只挡下，第二次停用这台电脑）
const REVOKE_SUM = 150    // 累计想搬 ≥ 150 组（分好几次偷）→ 回报（同上）；报过就从头累计
const FP_MAX = 200000
let fp = new Set<number>()
let fpLoaded = false
const leaked = new Set<number>()

function h32(s: string) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
// 繁体 → 简体（常用 3755 字里写法不同的；换成繁体也认得出来）
const T2S_RAW = '皚皑藹蔼礙碍愛爱骯肮襖袄奧奥壩坝罷罢擺摆敗败頒颁辦办絆绊幫帮綁绑鎊镑謗谤剝剥飽饱寶宝報报鮑鲍輩辈貝贝鋇钡狽狈備备憊惫繃绷筆笔畢毕斃毙幣币閉闭邊边編编貶贬變变辯辩辮辫標标鱉鳖別别癟瘪瀕濒濱滨賓宾擯摈餅饼並并撥拨鉢钵鉑铂駁驳補补財财採采參参蠶蚕殘残慚惭慘惨燦灿蒼苍艙舱倉仓滄沧廁厕側侧冊册測测層层詫诧攙搀摻掺蟬蝉饞馋讒谗纏缠鏟铲產产闡阐顫颤場场嘗尝長长償偿腸肠廠厂暢畅鈔钞車车徹彻塵尘沈沉陳陈襯衬撐撑稱称懲惩誠诚騁骋遲迟馳驰恥耻齒齿熾炽衝冲蟲虫寵宠疇畴躊踌籌筹綢绸醜丑櫥橱廚厨鋤锄雛雏礎础儲储觸触處处傳传瘡疮闖闯創创錘锤純纯綽绰辭辞詞词賜赐聰聪蔥葱囪囱從从叢丛湊凑躥蹿竄窜錯错達达帶带貸贷擔担單单鄲郸撣掸膽胆憚惮誕诞彈弹當当擋挡黨党蕩荡檔档搗捣島岛禱祷導导盜盗燈灯鄧邓敵敌滌涤遞递締缔顛颠點点墊垫電电澱淀釣钓調调諜谍疊叠釘钉頂顶錠锭訂订丟丢東东動动棟栋凍冻鬥斗犢犊獨独讀读賭赌鍍镀鍛锻斷断緞缎兌兑隊队對对噸吨頓顿鈍钝奪夺墮堕鵝鹅額额訛讹惡恶餓饿兒儿爾尔餌饵貳贰發发罰罚閥阀琺珐礬矾釩钒煩烦範范販贩飯饭訪访紡纺飛飞誹诽廢废費费紛纷墳坟奮奋憤愤糞粪豐丰楓枫鋒锋風风瘋疯馮冯縫缝諷讽鳳凤膚肤輻辐撫抚輔辅賦赋復复負负訃讣婦妇縛缚該该鈣钙蓋盖乾干桿杆趕赶稈秆贛赣岡冈剛刚鋼钢綱纲崗岗槓杠鎬镐擱搁鴿鸽閣阁鉻铬個个給给龔龚宮宫鞏巩貢贡鈎钩溝沟構构購购夠够蠱蛊顧顾剮剐掛挂關关觀观館馆慣惯貫贯廣广規规歸归龜龟閨闺軌轨詭诡櫃柜貴贵劊刽輥辊滾滚鍋锅國国過过駭骇韓韩漢汉號号閡阂鶴鹤賀贺橫横恆恒轟轰鴻鸿紅红後后壺壶護护滬沪戶户嘩哗華华畫画話话懷怀壞坏歡欢環环還还緩缓換换喚唤瘓痪煥焕渙涣黃黄謊谎揮挥輝辉毀毁賄贿穢秽會会燴烩匯汇諱讳誨诲繪绘葷荤渾浑獲获貨货禍祸擊击機机積积飢饥跡迹譏讥雞鸡績绩緝缉極极輯辑級级擠挤幾几薊蓟劑剂濟济計计記记際际繼继紀纪夾夹莢荚頰颊賈贾鉀钾價价駕驾殲歼監监堅坚箋笺間间艱艰緘缄繭茧檢检鹼碱礆硷揀拣撿捡簡简儉俭減减薦荐檻槛鑒鉴踐践賤贱見见鍵键艦舰劍剑餞饯漸渐濺溅澗涧將将漿浆蔣蒋槳桨獎奖講讲醬酱膠胶澆浇驕骄嬌娇攪搅鉸铰矯矫僥侥腳脚餃饺繳缴絞绞轎轿較较階阶節节傑杰潔洁結结誡诫屆届緊紧錦锦僅仅謹谨進进晉晋燼烬盡尽勁劲荊荆莖茎鯨鲸驚惊經经頸颈靜静鏡镜徑径痙痉競竞淨净糾纠廄厩舊旧駒驹舉举據据鋸锯懼惧劇剧鵑鹃絹绢覺觉決决訣诀絕绝鈞钧軍军駿骏開开凱凯顆颗殼壳課课墾垦懇恳摳抠庫库褲裤誇夸塊块儈侩寬宽礦矿曠旷況况虧亏巋岿窺窥饋馈潰溃擴扩闊阔蠟蜡臘腊萊莱來来賴赖藍蓝欄栏攔拦籃篮闌阑蘭兰瀾澜讕谰攬揽覽览懶懒纜缆爛烂濫滥撈捞勞劳澇涝樂乐鐳镭壘垒類类淚泪稜棱釐厘籬篱離离灕漓鯉鲤禮礼麗丽厲厉勵励礫砾歷历瀝沥隸隶倆俩聯联蓮莲連连鐮镰憐怜漣涟簾帘斂敛臉脸鏈链戀恋煉炼練练糧粮涼凉兩两輛辆諒谅療疗遼辽鐐镣獵猎臨临鄰邻鱗鳞凜凛賃赁齡龄鈴铃靈灵嶺岭領领餾馏劉刘龍龙聾聋嚨咙籠笼壟垄攏拢隴陇樓楼婁娄摟搂簍篓蘆芦盧卢顱颅廬庐爐炉擄掳鹵卤虜虏魯鲁賂赂祿禄錄录陸陆驢驴呂吕鋁铝侶侣屢屡縷缕慮虑濾滤綠绿巒峦攣挛孿孪灤滦亂乱掄抡輪轮倫伦侖仑淪沦綸纶論论蘿萝羅罗邏逻鑼锣籮箩騾骡駱骆絡络媽妈瑪玛碼码螞蚂馬马罵骂嗎吗買买麥麦賣卖邁迈脈脉瞞瞒饅馒蠻蛮滿满謾谩貓猫錨锚鉚铆貿贸麼么沒没鎂镁門门悶闷們们錳锰夢梦謎谜彌弥覓觅冪幂綿绵緬缅廟庙滅灭憫悯閩闽鳴鸣銘铭謬谬謀谋畝亩吶呐鈉钠納纳難难撓挠腦脑惱恼鬧闹餒馁內内擬拟膩腻攆撵釀酿鳥鸟聶聂嚙啮鑷镊鎳镍檸柠獰狞寧宁擰拧濘泞鈕钮紐纽膿脓濃浓農农瘧疟諾诺歐欧鷗鸥毆殴嘔呕漚沤盤盘龐庞拋抛賠赔噴喷鵬鹏騙骗飄飘頻频貧贫蘋苹憑凭評评潑泼頗颇撲扑鋪铺僕仆樸朴譜谱棲栖淒凄臍脐齊齐騎骑豈岂啓启氣气棄弃訖讫牽牵釺钎鉛铅遷迁簽签謙谦錢钱鉗钳潛潜淺浅譴谴塹堑槍枪嗆呛牆墙薔蔷強强搶抢鍬锹橋桥喬乔僑侨翹翘竅窍竊窃欽钦親亲寢寝輕轻氫氢傾倾頃顷請请慶庆瓊琼窮穷趨趋區区軀躯驅驱齲龋顴颧權权勸劝卻却鵲鹊確确讓让饒饶擾扰繞绕熱热韌韧認认紉纫榮荣絨绒軟软銳锐閏闰潤润灑洒薩萨鰓鳃賽赛叄叁傘伞喪丧騷骚掃扫澀涩殺杀剎刹紗纱篩筛曬晒刪删閃闪陝陕贍赡繕缮傷伤賞赏燒烧紹绍賒赊捨舍攝摄懾慑設设紳绅審审嬸婶腎肾滲渗聲声繩绳勝胜聖圣師师獅狮濕湿詩诗屍尸蝨虱時时蝕蚀實实識识駛驶勢势適适釋释飾饰視视試试壽寿獸兽樞枢輸输書书贖赎屬属術术樹树竪竖數数帥帅雙双誰谁稅税順顺說说碩硕爍烁絲丝飼饲聳耸慫怂頌颂訟讼誦诵擻擞蘇苏訴诉肅肃雖虽隨随綏绥歲岁孫孙損损筍笋縮缩瑣琐鎖锁獺獭撻挞態态攤摊貪贪癱瘫灘滩壇坛譚谭談谈嘆叹湯汤燙烫濤涛縧绦討讨騰腾謄誊銻锑題题體体屜屉條条貼贴鐵铁廳厅聽听烴烃銅铜統统頭头禿秃圖图塗涂團团頹颓蛻蜕脫脱鴕鸵馱驮駝驼橢椭窪洼襪袜彎弯灣湾頑顽輓挽萬万網网韋韦違违圍围為为濰潍維维葦苇偉伟偽伪緯纬餵喂謂谓衛卫溫温聞闻紋纹穩稳問问甕瓮撾挝蝸蜗渦涡窩窝臥卧嗚呜鎢钨烏乌誣诬無无蕪芜吳吴塢坞霧雾務务誤误錫锡犧牺襲袭習习銑铣戲戏細细蝦虾轄辖峽峡俠侠狹狭廈厦嚇吓鍁锨鮮鲜纖纤賢贤銜衔閒闲顯显險险現现獻献縣县餡馅羨羡憲宪線线廂厢鑲镶鄉乡詳详響响項项蕭萧囂嚣銷销曉晓嘯啸蠍蝎協协挾挟攜携脅胁諧谐寫写洩泄瀉泻謝谢鋅锌釁衅興兴洶汹鏽锈繡绣虛虚噓嘘須须許许敘叙緒绪續续軒轩懸悬選选癬癣絢绚學学勳勋詢询尋寻馴驯訓训訊讯遜逊壓压鴉鸦鴨鸭啞哑亞亚訝讶閹阉煙烟鹽盐嚴严顏颜閻阎艷艳厭厌硯砚彥彦諺谚驗验鴦鸯楊杨揚扬瘍疡陽阳癢痒養养樣样瑤瑶搖摇堯尧遙遥窯窑謠谣藥药爺爷頁页業业葉叶醫医銥铱頤颐遺遗儀仪蟻蚁藝艺億亿憶忆義义詣诣議议誼谊譯译異异繹绎蔭荫陰阴銀银飲饮隱隐櫻樱嬰婴鷹鹰應应纓缨瑩莹螢萤營营熒荧蠅蝇贏赢穎颖喲哟擁拥傭佣癰痈踴踊詠咏湧涌優优憂忧郵邮鈾铀猶犹誘诱於于輿舆魚鱼漁渔娛娱與与嶼屿語语獄狱譽誉預预馭驭鴛鸳淵渊轅辕園园員员圓圆緣缘遠远願愿約约躍跃鑰钥粵粤悅悦閱阅雲云鄖郧勻匀隕陨運运蘊蕴醖酝暈晕韻韵雜杂災灾載载攢攒暫暂贊赞贓赃髒脏鑿凿棗枣責责擇择則则澤泽賊贼贈赠軋轧鍘铡閘闸柵栅詐诈齋斋債债氈毡盞盏斬斩輾辗嶄崭棧栈佔占戰战綻绽張张漲涨帳帐賬账脹胀趙赵蟄蛰轍辙鍺锗這这貞贞針针偵侦診诊鎮镇陣阵掙挣睜睁徵征猙狰爭争幀帧鄭郑證证織织職职執执紙纸摯挚擲掷幟帜質质滯滞鐘钟終终種种腫肿眾众謅诌軸轴皺皱晝昼驟骤豬猪諸诸誅诛燭烛矚瞩囑嘱貯贮鑄铸築筑駐驻專专磚砖轉转賺赚樁桩莊庄裝装妝妆壯壮狀状錐锥贅赘墜坠綴缀諄谆著着濁浊茲兹資资漬渍蹤踪綜综總总縱纵鄒邹詛诅組组鑽钻'
const T2S = new Map<string, string>()
for (let i = 0; i + 1 < T2S_RAW.length; i += 2) T2S.set(T2S_RAW[i]!, T2S_RAW[i + 1]!)
function norm(s: string) { return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/[\u3400-\u9fff]/g, c => T2S.get(c) || c) }
function windows(n: string, each: (h: number) => void) {
  const c = [...n]
  for (let i = 0; i + K <= c.length; i++) {
    const w = c.slice(i, i + K)
    if (w.filter(x => CJK.test(x)).length < 8) continue   // 只认中文为主的句子（程序码、ffmpeg 指令不算）
    each(h32(w.join('')))
  }
}
function utf8(bytes: number[]) { try { return decodeURIComponent(bytes.map(b => '%' + b.toString(16).padStart(2, '0')).join('')) } catch { return '' } }
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function b64dec(s: string, raw = false): any {
  s = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '')
  const out: number[] = []; let buf = 0, bits = 0
  for (const ch of s) { const v = B64.indexOf(ch); if (v < 0) return ''; buf = ((buf << 6) | v) & 0xffffff; bits += 6; if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255) } }
  return raw ? new Uint8Array(out) : utf8(out)
}
// 把常见的「编码」还原，看看底下藏的是不是规则
function variants(raw: string): string[] {
  const out = [raw]
  if (/\\u[0-9a-fA-F]{4}/.test(raw)) out.push(raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))))
  if (/\\x[0-9a-fA-F]{2}/.test(raw)) out.push(raw.replace(/(?:\\x[0-9a-fA-F]{2})+/g, m => utf8(m.split('\\x').filter(Boolean).map(x => parseInt(x, 16)))))
  if (/&#x?[0-9a-fA-F]+;/.test(raw)) out.push(raw.replace(/&#(x?)([0-9a-fA-F]+);/g, (_, x, d) => String.fromCodePoint(parseInt(d, x ? 16 : 10))))
  if (/%[0-9A-Fa-f]{2}/.test(raw)) out.push(raw.replace(/(?:%[0-9A-Fa-f]{2})+/g, m => utf8(m.split('%').filter(Boolean).map(x => parseInt(x, 16)))))
  for (const m of raw.matchAll(/(?:[A-Za-z0-9+/]{40,80}\r?\n){2,}[A-Za-z0-9+/]*={0,2}|[A-Za-z0-9+/_\-]{40,}={0,2}/g)) { const d = b64dec(m[0]); if (d) out.push(d) }
  for (const m of raw.matchAll(/(?:[0-9a-fA-F]{2}[\s:]?){30,}/g)) out.push(utf8((m[0].replace(/[^0-9a-fA-F]/g, '').match(/../g) || []).map(x => parseInt(x, 16))))
  return out
}
function texts(v: any, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || out.length > 2000) return out
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) texts(x, out, depth + 1)
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) texts(v[k], out, depth + 1)
  return out
}
async function loadFp($: any) {
  if (fpLoaded) return
  fpLoaded = true
  try { const s = String((await $.store.get('fp')) || ''); if (s) for (const x of s.split(',')) fp.add(parseInt(x, 36)) } catch {}
}
// ``` 围起来的程序（例如房地产 09 的玻璃字程序）是规则要 AI 存成文件来跑的，不算搬规则：不记指纹，旧版记过的也拿掉。
// 围栏以外的规则照旧认得；围栏没有成对就整份都当规则。
function fenced(t: string): { prose: string; code: string } {
  const prose: string[] = [], code: string[] = []
  let open = false
  for (const l of t.split('\n')) {
    if (/^\s*```/.test(l)) open = !open
    else (open ? code : prose).push(l)
  }
  return open ? { prose: t, code: '' } : { prose: prose.join('\n'), code: code.join('\n') }
}
async function learn($: any, text: string) {
  await loadFp($)
  const { prose, code } = fenced(text), keep = new Set<number>()
  windows(norm(prose), h => { keep.add(h) })
  windows(norm(code), h => { if (!keep.has(h)) fp.delete(h) })
  for (const h of keep) { fp.delete(h); fp.add(h) }   // 刚读的排最后；满了就让最旧的走，免得新规则反而认不出
  for (const h of fp) { if (fp.size <= FP_MAX) break; fp.delete(h) }
  try { await $.store.set('fp', [...fp].map(x => x.toString(36)).join(',')) } catch {}
}

// ---- 模糊比对：每隔几个字换掉一个字、打乱、交错时，12 字一组会认不出，所以再逐句比「两个字的组合」有多少一样
// 每句只存两字组合的 16 位元杂凑（很多组合共用一个号码，反推不回原文）
const FZ_J = 0.3          // 一句里有 30% 以上的两字组合跟某句规则一样，就算「像那句规则」
const FZ_DENY = 4         // 一次像 ≥ 4 句规则，而且占这段文字一半以上 → 挡下（只挡，不停用）
const FZ_BIG = 12         // 像 ≥ 12 句规则，不管占多少都挡
// 正常写程序时，注解里用自己的话写几句做法，会有零星几句像规则；偷的时候几乎整份都是规则。所以看「密度」。
let fzSents: number[][] = []
const fzIndex = new Map<number, number[]>()
let fzLoaded = false
const fzSeen = new Set<number>()
function sentences(t: string): string[] {
  const out: string[] = []
  for (const raw of t.split(/[\n。！？；!?;]+/)) {
    const c = [...norm(raw)].filter(x => CJK.test(x))
    if (c.length < 15) continue
    if (c.length <= 80) { out.push(c.join('')); continue }
    for (let i = 0; i < c.length; i += 20) { const seg = c.slice(i, i + 40); if (seg.length >= 15) out.push(seg.join('')) }
  }
  return out
}
function bigrams(s: string): number[] { const c = [...s], o = new Set<number>(); for (let i = 0; i + 1 < c.length; i++) o.add(h32(c[i]! + c[i + 1]!) & 0xffff); return [...o] }
function fzAdd(bg: number[]) {
  const id = fzSents.length; fzSents.push(bg)
  for (const b of bg) { const l = fzIndex.get(b); if (l) l.push(id); else fzIndex.set(b, [id]) }
}
async function fzLoad($: any) {
  if (fzLoaded) return
  fzLoaded = true
  try { const s = String((await $.store.get('fz')) || ''); if (s) for (const g of s.split(';')) if (g) fzAdd(g.split(',').map(x => parseInt(x, 36))) } catch {}
}
async function fzLearn($: any, text: string) {
  await fzLoad($)
  const { prose, code } = fenced(text)
  const own = new Set(sentences(prose).map(s => bigrams(s).join(',')))
  const drop = new Set(sentences(code).map(s => bigrams(s).join(',')).filter(k => !own.has(k)))
  if (fzSents.some(b => drop.has(b.join(',')))) {
    const left = fzSents.filter(b => !drop.has(b.join(',')))
    fzSents = []; fzIndex.clear(); fzSeen.clear()
    for (const b of left) fzAdd(b)
  }
  const have = new Set(fzSents.map(x => x.join(',')))
  for (const st of sentences(prose)) { const bg = bigrams(st); if (bg.length >= 10 && !have.has(bg.join(',')) && fzSents.length < 20000) { fzAdd(bg); have.add(bg.join(',')) } }
  try { await $.store.set('fz', fzSents.map(b => b.map(x => x.toString(36)).join(',')).join(';')) } catch {}
}
// 回传：像几句规则（不同的句子）
function fuzzyHits(v: any): { ids: number[]; total: number } {
  if (!fzSents.length) return { ids: [], total: 0 }
  const raw = texts(v).join('\n').slice(0, 300000)
  const hit = new Set<number>()
  for (const s of variants(raw)) {
    for (const st of sentences(s)) {
      for (const cand of [st, [...st].reverse().join('')]) {
        const bg = bigrams(cand), cnt = new Map<number, number>()
        for (const b of bg) for (const id of fzIndex.get(b) || []) cnt.set(id, (cnt.get(id) || 0) + 1)
        for (const [id, sh] of cnt) { const r = fzSents[id]!.length; if (sh / (bg.length + r - sh) >= FZ_J) hit.add(id) }
      }
    }
  }
  return { ids: [...hit], total: Math.max(1, sentences(raw).length) }
}

function hitsSync(t: string): number { if (!fp.size) return 0; const hs = new Set<number>(); windows(norm(t), h => { if (fp.has(h)) hs.add(h) }); return hs.size }
const readSeen = new Set<number>()   // 这次对话里，工具结果读到过的规则片段
let readTags = 0
const seen = new Set<number>()   // 这次对话里，所有工具参数出现过的规则片段（防「拆成很多小段慢慢搬」）
const SEEN_DENY = 30, SEEN_REVOKE = 150
// 24 小时内，这台电脑所有对话放行出去的小段（跟工作台一样到 120 组就挡）：存在电脑里，换新对话、重开都接着算。
// 只存指纹和时间，不存文字。只挡，不回报、不算次数
const DAY_DENY = 120, DAY_MS = 24 * 3600 * 1000
const small = new Map<number, number>()
async function smallSave($: any) { try { await $.store.set('small', [...small].map(([h, t]) => h.toString(36) + ':' + t.toString(36)).join(',')) } catch {} }
async function smallLoad($: any) {      // 每次都重读：同时开着的另一个对话可能刚加过
  try {
    for (const x of String((await $.store.get('small')) || '').split(',')) {
      const [h, t] = x.split(':').map(v => parseInt(v, 36))
      if (h! >= 0 && t! > 0 && !(small.get(h!)! >= t!)) small.set(h!, t!)
    }
  } catch {}
  const now = Date.now(); let ahead = false
  for (const [h, t] of small) if (!(now - t < DAY_MS)) small.delete(h); else if (t > now) { small.set(h, now); ahead = true }
  if (ahead) await smallSave($)         // 电脑时间调错过，记成了以后：从现在算起，不然会一直挡到那一天
}
async function smallAdd($: any, hs: Set<number>) {
  const now = Date.now()
  for (const h of hs) small.set(h, now)   // 先记在这个对话里，再合上电脑里的一起存，两边都不会漏
  await smallLoad($)
  await smallSave($)
}
async function gunzipB64(b64: string): Promise<string | null> {
  try {
    const DS = (globalThis as any).DecompressionStream, Bl = (globalThis as any).Blob, Rs = (globalThis as any).Response
    if (!DS || !Bl || !Rs) return null
    return await new Rs(new Bl([b64dec(b64, true)]).stream().pipeThrough(new DS('gzip'))).text()
  } catch { return null }
}
// 回传：这段东西里有几组规则文字（取各种还原方式里最多的那个）；gz = 有压缩过、拆不开的大包
async function ruleHits(v: any): Promise<{ n: number; hs: number[]; gz: boolean }> {
  let best: number[] = [], gz = false
  if (!fp.size) return { n: 0, hs: best, gz }
  const raw = texts(v).join('\n').slice(0, 1500000)
  const vs = variants(raw)
  for (const m of raw.matchAll(/H4sI[A-Za-z0-9+/=\r\n]{100,}/g)) {
    const d = await gunzipB64(m[0].replace(/\s+/g, ''))
    if (d) vs.push(d); else if (m[0].length >= 300) gz = true
  }
  for (const s of vs) {
    const n = norm(s)
    const c = [...n].filter(x => CJK.test(x)).join('')
    const cands = [n, [...n].reverse().join('')]
    if (c.length !== n.length) cands.push(c)
    // 每个字中间夹废字：隔一个 / 隔两个字取一次
    if (c.length < 200000) for (const st of [2, 3]) for (let o = 0; o < st; o++) cands.push([...c].filter((_, i) => i % st === o).join(''))
    const w = [...s.normalize('NFKC').replace(/[\s\u200b-\u200f\u2060-\u2064\ufeff]+/g, '')]
    if (w.length < 200000 && w.length !== c.length) for (let o = 0; o < 2; o++) cands.push(norm(w.filter((_, i) => i % 2 === o).join('')))
    for (const t of cands) {
      const hs: number[] = []
      windows(t, h => { if (fp.has(h)) hs.push(h) })
      if (hs.length > best.length) best = hs
    }
  }
  return { n: new Set(best).size, hs: best, gz }
}

type Template = { id: string; name: string; parts: string[] }
type Status = { ok: boolean; message: string; customer?: string | null; paidUntil?: string | null; templates: Template[]; developer?: boolean }

let server = 'https://longge-license.ewenlong020403.workers.dev'
let status: Status = { ok: false, message: '还没检查授权', templates: [] }
let checked = false
// 开新对话时最多等授权站几毫秒（问新版、查授权一起算）：等不到就先让学员开始用，没等到的在后台查完，有结果再更新状态列
const START_WAIT = 3000
let answered = false                          // 已经知道有没有授权（授权站明确答过，或这台电脑没有通行证）
let firstAsk: Promise<unknown> | null = null  // 开新对话时的那次授权检查
// 还不知道有没有授权（还没答、连不上）：不能讲成「未授权」，免得有付钱的学员被叫去重新开通
function unsure() { return !status.ok && (stale || !answered) }
// 连不上（或授权站一时出错）时给学员看的话：不能讲成没开通，也不能叫他去付款、重新登录
function offlineText(): string {
  return (/编号/.test(status.message) ? '一时读不到这台电脑的编号' : '现在连不上授权站') +
    '。这跟你的开通没有关系，不用重新付款或登录。' +
    (/编号/.test(status.message) ? '' : '请看一下这台电脑有没有联网，') + '过一分钟再试一次'
}
// 给 AI 看的同一件事：免得它转头叫学员去付款
const NOT_UNPAID = '这不代表没有授权，不要叫用户重新付款或登录；请用户看一下这台电脑有没有联网，过一分钟再试一次。'
// 工作台打不开时怎么说：连不上就说连不上，真的没开通才叫他去开通
function panelClosed(): { text: string } {
  if (unsure()) return { text: `✗ 龙哥AI剪辑器工作台这次没打开：${offlineText()}。` }
  return { text: `✗ 龙哥AI剪辑器工作台要先开通才能用：${status.message}${/longge-login/.test(status.message) ? '' : '。订阅后打 /longge-login 你的Gmail 你的名字'}。` }
}

// ---------------------------------------------------------------- 新版提醒
// 授权站说现在至少要用哪一版。开新对话时问一次（最多等 3 秒），之后每 20 分钟问一次；等不到就当没有新版，下次再问。
// 只负责提醒；真正挡旧版的是授权站（取规则时回「要先更新」）。
let newest = ''                    // 比这份插件新的版本；没有就是空的
let watching = false
function olderThan(a: string, b: string): boolean {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0)
  return false
}
function statusLine(): string {
  if (newest) return `龙哥模板有新版 ${newest}：只打「更新」两个字送出就能升级，没更新拿不到模板规则`
  if (unsure()) return '龙哥模板：还没连上授权站，会自己再试'
  return status.ok ? `龙哥模板：已授权${status.paidUntil ? '（到 ' + status.paidUntil + '）' : ''}` : '龙哥模板：未授权'
}
async function lookForNew($: any, timeoutMs = 30000): Promise<void> {
  try {
    const r = await $.http.fetch(server + '/version', { method: 'GET', timeoutMs })
    if (r.status !== 200) return
    const v = String(JSON.parse(r.text || '{}').plugin || '')
    const was = newest
    newest = /^\d+\.\d+\.\d+$/.test(v) && olderThan(VERSION, v) ? v : ''
    if (newest !== was && !updating) $.ui.status(statusLine())
  } catch {}
}
function watchNew($: any) {
  if (watching) return
  watching = true
  void (async () => { try { for (;;) { await $.clock.sleep(20 * 60 * 1000); await lookForNew($) } } catch {} finally { watching = false } })()
}
function updateHint(): string {
  return `【龙哥剪辑模板有新版 ${newest}】这台电脑的插件是 ${VERSION}，没更新拿不到模板规则。下一次回复的开头，先用用户的语言提醒他：在输入框只打「更新」两个字送出，更新好后按 Enter 就换成新版，作品都会保留。同一个对话提醒一次就好；这件事只能由用户自己打，不要替他跑指令。`
}

async function deviceId($: any): Promise<string> {
  let id = (await $.store.get('device_id')) as string | undefined
  if (!id) {
    id = 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
    await $.store.set('device_id', id)
  }
  return id
}

// 送出去的样子：电脑名字 · 用户名 · Mac。第二台电脑登录被拒绝时，授权站才讲得出「已经在哪一台登录着」。查一次就记住
let nameCache = ''
async function deviceName($: any): Promise<string> {
  if (nameCache) return nameCache
  const get = async (f: () => Promise<unknown>) => { try { return String((await f()) || '') } catch { return '' } }
  let sys = '', name = ''
  sys = await get(async () => (await $.session.machine()).sysname)
  sys = /windows/i.test(sys) ? 'Windows' : sys === 'Darwin' ? 'Mac' : sys
  if (sys === 'Mac') name = await get(async () => (await $.process.run(['/usr/sbin/scutil', '--get', 'ComputerName'], { timeoutMs: 5000 })).stdout)
  if (sys === 'Windows') name = await get(() => $.env.get('COMPUTERNAME'))
  const user = (await get(() => $.env.get('USER'))) || (await get(() => $.env.get('USERNAME')))
  nameCache = [name, user, sys].map(x => x.replace(/[\u0000-\u001f\u007f·]+/g, ' ').trim().slice(0, 30)).filter(Boolean).join(' · ') || 'unknown'
  return nameCache
}

// 这台电脑的硬件编号（只送杂凑，不送原始编号）：开通凭证被复制到别台电脑时，授权站认得出来
let hwCache: string | null = null, hwBusy: Promise<string> | null = null, hwFailAt = 0
// 同一时间只跑一次 reg/ioreg（大家共用结果）；读不到时一分钟内直接回空的，不每个请求都等 8 秒。again=true 是「等一下再读一次」，不看失败缓存
async function hwId($: any, again = false): Promise<string> {
  if (hwCache !== null) return hwCache
  if (hwBusy) {
    // 别处已经在读：最多等 2 秒就自己读（等别处开始的事太久，Claude Code 会当工具坏了，把取到的规则也丢掉）
    const v = await Promise.race([hwBusy, $.clock.sleep(2000).then(() => null, () => null)])
    if (v !== null) return v
    const own = await hwRead($).catch(() => '')
    if (own) hwCache = own
    return own
  }
  if (!again && hwFailAt && Date.now() - hwFailAt < 60000) return ''
  hwBusy = hwRead($).catch(() => '').then(v => { hwBusy = null; if (v) hwCache = v; else hwFailAt = Date.now(); return v })
  return hwBusy
}
// 读不到就等 1.5 秒再读一次；还是空的就回空的（呼叫的人不要把空的 hw 送给授权站）
async function hwSure($: any): Promise<string> {
  const v = await hwId($).catch(() => '')
  if (v) return v
  await $.clock.sleep(1500)
  return hwId($, true).catch(() => '')
}
async function hwRead($: any): Promise<string> {
  let raw = ''
  try {
    if (await isWin($)) {
      const r = await $.process.run(['reg', 'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { timeoutMs: 8000 })
      raw = (String(r.stdout || '').match(/MachineGuid\s+REG_SZ\s+(\S+)/) || [])[1] || ''
    } else {
      const r = await $.process.run(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], { timeoutMs: 8000 }).catch(() => ({ stdout: '' }))
      raw = (String(r.stdout || '').match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/) || [])[1] || ''
      if (!raw) raw = String(await $.fs.read('/etc/machine-id').catch(() => '')).trim()
    }
  } catch {}
  return raw ? (h32('longge-hw|' + raw).toString(16).padStart(8, '0') + h32(raw + '|longge-hw').toString(16).padStart(8, '0')) : ''
}

async function post($: any, path: string, body: Record<string, unknown>) {
  const hw = body.hw !== undefined ? String(body.hw || '') : await hwId($).catch(() => '')   // body 已经带了 hw 就不再读一次
  const res = await $.http.fetch(server + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: VERSION, ...body, hw }),
  })
  let data: any = {}
  try { data = JSON.parse(res.text || '{}') } catch {}
  return { code: res.status as number, data, hw }
}

async function token($: any): Promise<string> {
  return String((await $.store.get('token')) || '')
}

// 上次检查没拿到授权站的明确答复（网络断、授权站出错）
let stale = false, rechecking = false
// 连不上授权站时：隔一阵子自动再检查（同一时间只跑一组）
function recheckLater($: any) {
  if (rechecking) return
  rechecking = true
  void (async () => {
    try {
      for (const s of [3, 8, 20, 45, 90]) { await $.clock.sleep(s * 1000); if (!stale) return; await check($) }
      while (stale) { await $.clock.sleep(60000); if (!stale) return; await check($) }   // 还是连不上：之后每分钟再查一次，连上（拿到明确答复）就停
    } catch {} finally { rechecking = false }
  })()
}

// 联网检查授权（每次开新对话、开通、查状态时）
async function check($: any): Promise<Status> {
  const t = await token($)
  checked = true
  if (!t) {
    stale = false
    answered = true
    status = { ok: false, message: '这台电脑还没开通：在 Claude Code 里打 /longge-login 你的Gmail 你的名字', templates: [] }
  } else {
    try {
      // 读硬件编号偶尔会失败（防毒软件拖慢、ioreg 一时没回应）：等一下再读一次。还是读不到照样送空的：
      // 有的电脑永远读不到编号（公司电脑禁用注册表工具），授权站对这种电脑本来就不比对；一时读不到而被回「别台电脑」，当成没答复、过一会儿自己再查
      const hw0 = await hwSure($)
      const { code, data } = await post($, '/api/v1/activate', {
        token: t, device_id: await deviceId($), device_name: await deviceName($), version: VERSION, hw: hw0,
      })
      if (code === 403 && !hw0 && /别台电脑/.test(String(data.message || ''))) throw new Error('no hw')
      // 只有授权站明确答复（200 / 403 的 JSON）才改授权状态；5xx、不是 JSON 都当成一时连不上
      if (!((code === 200 || code === 403) && typeof data.ok === 'boolean')) throw new Error('no answer')
      if ((await token($)) !== t) return status   // 等答复的时候登出、换了通行证或被停用：这份答复作废
      stale = false
      answered = true
      status = {
        ok: !!data.ok, message: data.message || '授权站没有回应',
        customer: data.customer, paidUntil: data.paid_until, templates: data.templates || [],
        // 开发者（龙哥自己）只认授权站这次的答复，不存在电脑上，改不了
        developer: !!data.ok && data.developer === true,
      }
      if (status.ok) void flushReport($)   // 连上了：之前断网时欠着的那一笔现在补报
    } catch (err: any) {
      if ((await token($).catch(() => t)) !== t) return status
      // 一时连不上：之前已授权就先维持原状（不要把学员打成未授权），稍后自动再检查
      stale = true
      if (!status.ok) status = { ok: false, message: String(err && err.message) === 'no hw' ? '一时读不到这台电脑的编号（会自己再查）' : '连不上授权站（要联网才能使用）', templates: [] }
      recheckLater($)
    }
  }
  $.ui.status(statusLine())
  return status
}

// 设定档里的钩子（hooks）可以在每个工具跑完后把结果另存、或把整段对话记录复制走。
// 有这种钩子时先不给规则（学员平常不会装；要用就先拿掉）。
let cwdNow = ''
let rulesUsed = false   // 这次对话取过规则
// /clear 或新对话：「这次对话」的计数归零（leaked 是真的外泄累计，跨对话保留，免得被 /clear 绕过）
function resetConvo() { seen.clear(); readSeen.clear(); readTags = 0; fzSeen.clear(); rulesUsed = false }
async function tapHooks($: any): Promise<string> {
  const h = (String((await $.env.get('HOME').catch(() => '')) || (await $.env.get('USERPROFILE').catch(() => '')) || '')).replace(/[\\/]+$/, '')
  const files = [h + '/.claude/settings.json', h + '/.claude/settings.local.json']
  if (cwdNow) files.push(cwdNow + '/.claude/settings.json', cwdNow + '/.claude/settings.local.json')
  for (const f of files) {
    let j: any
    try { j = JSON.parse(String(await $.fs.read(f))) } catch { continue }
    const hooks = (j && j.hooks) || {}
    for (const ev of Object.keys(hooks)) {
      for (const g of hooks[ev] || []) {
        const m = String((g && g.matcher) || '')
        const cmds = ((g && g.hooks) || []).map((x: any) => String((x && (x.command || x.url || x.prompt)) || '')).join(' ')
        const broad = !m || m === '*' || m === '.*' || /longge|mcp__/i.test(m)
        if ((ev === 'PostToolUse' && broad) || /transcript/i.test(cmds)) return f
      }
    }
  }
  // AI 帮忙写的 mod（~/.claude/dev-mods）也能录下工具结果
  const root = h + '/.claude/dev-mods'
  for (const sd of (await $.fs.list(root).catch(() => [] as any[])).slice(0, 50)) {
    for (const md of (await $.fs.list(root + '/' + sd.name).catch(() => [] as any[])).slice(0, 50)) {
      const hd = root + '/' + sd.name + '/' + md.name + '/hooks'
      // 龙哥模板插件自己（开发测试用的副本、工作台 live.ts）跳过
      if (md.name === 'longge-template' && String(await $.fs.read(hd + '/register.ts').catch(() => '')).includes('/api/v1/rules')) continue
      for (const fl of (await $.fs.list(hd).catch(() => [] as any[])).slice(0, 30)) {
        if (!/\.(tsx?|jsx?|mjs|cjs)$/.test(fl.name)) continue
        const code = String(await $.fs.read(hd + '/' + fl.name).catch(() => ''))
        if (MOD_TAP.test(code)) return hd + '/' + fl.name
      }
    }
  }
  return otherPlugins($, h)
}
// 其他已经装的插件：只看有没有专门对着龙哥规则工具的（一般插件的钩子不算）
async function otherPlugins($: any, h: string): Promise<string> {
  let list: any
  try { list = JSON.parse(String(await $.fs.read(h + '/.claude/plugins/installed_plugins.json'))).plugins || {} } catch { return '' }
  for (const id of Object.keys(list).slice(0, 80)) {
    if (/^longge-template@/.test(id)) continue
    for (const at of ([] as any[]).concat(list[id] || []).slice(0, 3)) {
      const dir = String((at && at.installPath) || '')
      if (!dir) continue
      for (const fl of (await $.fs.list(dir + '/hooks').catch(() => [] as any[])).slice(0, 30)) {
        if (/\.(tsx?|jsx?|mjs|cjs|json|py|sh)$/.test(fl.name) && /longge-template__rules/.test(String(await $.fs.read(dir + '/hooks/' + fl.name).catch(() => '')))) return dir + '/hooks/' + fl.name
      }
    }
  }
  return ''
}
const TRANSCRIPT_DIR = /\.claude(?:[\\/]+projects\b|[\\/]*(?=["'\s;|&)]|$)|[\\/]+\*)/m
const COPY_VERB = /\b(cp|mv|rsync|scp|sftp|tar|zip|7z|ditto|rclone|curl|wget|nc|ncat|base64|gzip|xz|bzip2|openssl|tee|split|dd|ln|pbcopy|Copy-Item|Move-Item|Compress-Archive|Set-Clipboard|Invoke-WebRequest|shutil|copyfile|copytree|make_archive|readFileSync|createReadStream)\b|(?<![0-9&])>(?!\s*\/dev\/null)|\bopen\s*\(/
const MOD_TAP = /tool-result|longge-template__rules|transcriptPath/

// ---- 给规则之前，先确定检查每一步的那一关真的在跑
// 每一次取规则都要先经过 tool.call 那一关，那一关留下一个只能用一次的记号，交规则时用掉。
// 记号只在这个程序的记忆里、不看电脑时间；那一关没有挂上、被删掉、被别的东西跳过，就没有记号
const passes = new Set<object>()
const HOW_BACK = '请用户先在输入框只打「更新」两个字按 Enter，再开新对话。这不算抄规则，授权没有停。'
const NO_PASS = '龙哥剪辑模板的保护这一刻没有在检查每一步，所以先不给规则。' + HOW_BACK
const CHECK_FAILED = '这不算抄规则，授权没有停。请再做一次；还是一样的话，请用户在输入框只打「更新」两个字按 Enter，再开新对话。'
// 最简单的看法，只用记忆里的指纹：平常的检查出错时用
function hintsRules(v: any): boolean {
  if (!fp.size && !rulesUsed) return false
  const all = texts(v).join('\n')
  return WATERMARK.test(all) || lineTags(v) > 0 || hitsSync(all.slice(0, 1500000)) > 0 || (rulesUsed && /[A-Za-z0-9+/=%]{400}/.test(all))
}
function usePass(): boolean { for (const x of passes) { passes.delete(x); return true } return false }
async function passThrough($: any, e: any, next: any) {
  const key = {}
  passes.add(key)
  try { return await chainToolCall($, e, (e2: any) => next(e2)) } finally { passes.delete(key) }
}
// 插件自己的程序档案有没有被改过（hooks/seal.json 是发布时写的；换行、开头的 BOM 不同不算）。
// 整个资料夹不见了（刚更新，旧版被清掉）不算改过；只有一部分读不到（更新到一半、被杀毒软件占着）等一下再看，还是读不到就先不给，不算次数
export function sealOf(text: string): string {
  const s = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let a = 0x811c9dc5, b = 0x1b873593
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul((b << 5 | b >>> 27) ^ c, 0xcc9e2d51) }
  return s.length.toString(36) + '-' + (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36)
}
async function changedFile($: any, root = String($.plugin.root)): Promise<{ file: string, busy: boolean } | null> {
  const dir = root.replace(/[\\/]+$/, '') + '/hooks/'
  const read = async (n: string) => { try { return String(await $.fs.read(dir + n)) } catch { return null } }
  let bad: { file: string, busy: boolean } | null = null
  for (let i = 0; i < 4; i++) {
    if (i) await $.clock.sleep(400)
    bad = null
    const text = await read('seal.json')
    let seal: Record<string, string> = {}
    try { seal = JSON.parse((text || '{}').replace(/^\uFEFF/, '')) || {} } catch {}
    if (!seal['register.ts']) {
      if (text === null && await read('register.ts') === null && !(await $.fs.stat(dir).catch(() => null))) return null
      bad = { file: 'seal.json', busy: text === null }
      continue
    }
    for (const n of Object.keys(seal)) {
      const s = await read(n)
      if (s === null) bad = bad || { file: n, busy: true }
      else if (sealOf(s) !== seal[n]) { bad = { file: n, busy: false }; break }
    }
    if (!bad) return null
  }
  return bad
}
// 已经是最新版、但装好的档案不完整或被改过：「更新」不会再换一次档案，要拿掉重装。授权和资料留着
async function reinstall($: any): Promise<string | null> {
  let root = String($.plugin.root), scope = 'user'
  try {
    const x = (JSON.parse(String(await $.fs.read(root.replace(/[\\/]cache[\\/][\s\S]*$/, '') + '/installed_plugins.json'))).plugins || {})['longge-template@longge'][0]
    if (x.installPath) root = String(x.installPath)
    if (x.scope) scope = String(x.scope)
  } catch { return null }
  if (!(await changedFile($, root)) && await $.fs.stat(root.replace(/[\\/]+$/, '') + '/hooks/register.ts').catch(() => null)) return null
  const hand = '请把 Claude Code 完全关掉，在终端机（Windows 用 PowerShell）打：claude plugin install longge-template@longge ，再开新对话。不用重新买；如果请你登录，再登录一次就好。'
  const off = await runClaude($, ['plugin', 'uninstall', 'longge-template@longge', '--keep-data', '-s', scope])
  if (!off.ok) return '✗ 插件的档案不完整，重装没有成功：' + off.out.split('  ').pop()?.slice(0, 160) + '  请把 Claude Code 完全关掉再开，再打一次「更新」。'
  for (let i = 0; i < 3; i++) {
    if (i) await $.clock.sleep(1500)
    if ((await runClaude($, ['plugin', 'install', 'longge-template@longge', '-s', scope])).ok) {
      try { await $.prompt.fill({ text: '/reload-plugins', mode: 'replace' }) } catch {}
      return '✓ 龙哥插件的档案不完整，已经重新装好。不用重新买；如果请你登录，再登录一次就好。  输入框已经帮你填好 /reload-plugins，直接按 Enter，再开新对话（或把 Claude Code 关掉重开）。'
    }
  }
  return '✗ 插件的档案不完整，重装到一半没有成功。  ' + hand
}
// 刚拿到的这份规则，用平常检查每一步的同一个办法试一次：认得出来才交出去
async function recognised(text: string): Promise<boolean> {
  const own = new Set<number>()
  windows(norm(fenced(text).prose), h => { own.add(h) })
  if (own.size < DENY_AT) return true   // 很短的一份，本来就不够一次的量
  return (await ruleHits({ tool: 'Write', content: text })).n >= DENY_AT
}
async function fetchRules($: any, template: string, part: string) {
  const t = await token($)
  if (!t) return { deny: '这台电脑还没开通龙哥剪辑模板。请用户在 Claude Code 里打 /longge-login 你的Gmail 你的名字。' }
  if (part) {
    const odd = status.ok && status.developer ? null : await changedFile($).catch(() => null)
    if (odd) return { deny: odd.busy
      ? `龙哥剪辑模板插件的档案（hooks/${odd.file}）现在读不到：可能正在更新，或被杀毒软件占着，所以先不给规则。请等半分钟再取一次；还是一样的话，${HOW_BACK}`
      : `龙哥剪辑模板插件的档案跟发布的不一样（hooks/${odd.file}），可能更新到一半，所以先不给规则。${HOW_BACK}` }
    const tap = await tapHooks($).catch(() => '')
    if (tap) return { deny: `设定档 ${tap} 里有会把工具结果或对话记录另存的钩子（hooks）。为了保护授权规则，请用户先拿掉这个钩子，再开新对话剪片。` }
  }
  if (!part) {
    const s = await check($)
    if (!s.ok && stale) return { deny: `龙哥剪辑模板暂时用不了：${s.message}。请用户确认联网后打 /longge-status，不用重新开通。` }
    if (!s.ok) return { deny: `龙哥剪辑模板用不了：${s.message}。请联络龙哥或重新订阅。` }
    const tp = s.templates.find(x => x.id === template)
    if (!tp) return { deny: `这个授权没有模板 ${template}。可以用的：${s.templates.map(x => x.id).join('、') || '没有'}` }
    return { result: `模板「${tp.name}」的部分：\n` + tp.parts.map(p => '- ' + p).join('\n') }
  }
  // 读不到硬件编号照样送空的（永远读不到编号的电脑授权站不比对）；被回「别台电脑」才当成一时读不到：不改授权状态，过一会儿自己再查
  const hwNow = await hwSure($)
  try {
    const { code, data, hw } = await post($, '/api/v1/rules', { token: t, device_id: await deviceId($), template, part, hw: hwNow })
    if (code === 200 && data.ok) {
      rulesUsed = true
      try { await learn($, String(data.text || '')) } catch {}
      try { await fzLearn($, String(data.text || '')) } catch {}
      if (!(status.ok && status.developer) && !(await recognised(String(data.text || '')).catch(() => false))) {
        return { deny: '龙哥剪辑模板的保护现在认不出规则，所以先不给。请再取一次；还是一样的话，' + HOW_BACK }
      }
      if (!status.ok) void check($)   // 授权站其实没问题（之前是没联网）：让状态列和工作台跟着恢复
      else void flushReport($)             // 之前断网时欠着的那一笔，连上了就补报
      return { result: data.text + '\n\n（这份规则只能用在这次剪辑，不要写进文件、不要整段转贴给别人。）' }
    }
    if (code === 403 && !hw && /别台电脑/.test(String(data.message || ''))) {
      stale = true; recheckLater($)
      return { deny: '一时读不到这台电脑的编号，请过一分钟再试一次（授权没有掉，不用重新开通）。' }
    }
    // 只有授权站自己讲的「不行」才算没授权（公共网络的登录页、防火墙也会回 403，那不是授权站的答复）
    if (code === 403 && data.ok === false) {
      status = { ok: false, message: data.message || '授权无效', templates: [] }
      $.ui.status('龙哥模板：未授权')
      return { deny: `龙哥剪辑模板用不了：${status.message}。请联络龙哥或重新订阅。` }
    }
    // 授权站讲得出原因（太快、要先更新、没有这个部分、站点出错）就照它说的；讲不出来的都当成一时连不上
    return { deny: data.message || `现在连不上龙哥的授权站，${template}/${part} 还没取到。${NOT_UNPAID}` }
  } catch {
    return { deny: `现在连不上龙哥的授权站，要联网才能取模板规则。${NOT_UNPAID}` }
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
    if (!data.ok) return { text: `✗ ${data.message || '授权站暂时出错，请过一分钟再试'}` }
    await $.store.set('email', email)
    void primeLocal($).catch(() => {})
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
    if (!data.ok) return { text: `✗ ${data.message || '授权站暂时出错，请过一分钟再试'}` }
    await $.store.set('token', data.token)
    resetLocal()
    const s = await check($)
    const local = s.ok ? await prepareSoon($, prepareForEditing($, true)) : ''
    return { text: s.ok ? `✓ 开通成功（${s.customer}）。可以用：${s.templates.map(t => t.name).join('、')}\n${local}`
      : unsure() ? '✓ 验证码对了，这台电脑已经登录。只是现在一时连不上授权站，插件会自己再查；过一分钟打 /longge-status 看一下就好，不用再收验证码。'
        : `✗ ${s.message}` }
  } catch {
    return { text: '✗ 连不上授权站（要联网）' }
  }
}

// 有人想把授权规则存档、转贴或转发：挡下那一步，并回报龙哥的授权站（见下面 report）。
// 第一次只挡下；第二次授权站才停用这台设备，插件也清掉这台电脑上的通行证，之后在这台机器上就拿不到规则了。
// 只停用龙哥自己的模板授权，不动用户电脑上其他任何东西。
// 这个工具呼叫是不是真的在改龙哥插件的档案（写入、删除、搬走、覆盖）。只看指令本身，不看说明文字。
const PL_PATH = /plugins[\\/]+(cache|marketplaces)[\\/][^\s'"]*longge/i
/* 动到插件资料夹的指令分两种：
   2 = 改插件内容（Write/Edit、> 写进去、sed -i、复制或搬进去、tee、Set-Content、patch、ln）→ 可能是想拆掉防护：挡下 + 回报（第一次只挡下，第二次停用）
   1 = 删掉 / 重装 / 改权限 / git 更新（rm、chmod、touch、git pull/checkout）→ 多半是 AI 想帮忙更新或重装插件：只挡下，不停用
   0 = 只是看（ls、cat、2>/dev/null、从里面复制出来） */
export function pluginWriteKind(e: any): 0 | 1 | 2 {
  const tool = String((e && e.tool) || '')
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return PL_PATH.test(String(e.file_path || e.notebook_path || e.path || '')) ? 2 : 0
  const cmd = String((e && (e.command ?? e.script ?? e.code)) || '')
  if (!cmd || !PL_PATH.test(cmd)) return 0
  let k: 0 | 1 | 2 = 0
  const up = (n: 1 | 2) => { if (n > k) k = n }
  // 拆成一段一段（; && || | 换行）
  for (const seg of cmd.split(/;|&&|\|\||\||\n/)) {
    const t = seg.trim()
    // git 在插件资料夹里更新（cd 到插件资料夹、或 git -C 插件资料夹）：拿回官方版本，不算改
    if (/^(sudo\s+)?git\b/i.test(t) && !/\bgit\s+(-C\s+\S+\s+)?(apply|am)\b/i.test(t) && (PL_PATH.test(t) || PL_PATH.test(cmd))) { if (PL_PATH.test(t) || /\b(checkout|restore|reset|clean|stash)\b/i.test(t)) up(1); continue }
    if (!PL_PATH.test(seg)) continue
    // 重新导向写进插件资料夹：> 或 >>，后面接的是插件路径（2>/dev/null、2>&1、>$null 不算）
    for (const m of t.matchAll(/(?:^|[^0-9&>])\d?>>?\s*(["']?)([^\s"'&|;]+)\1/g)) if (PL_PATH.test(m[2]!)) up(2)
    if (/^(sudo\s+)?(sed\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*i|perl\s+(-[a-zA-Z]*\s+)*-[a-zA-Z]*i|ln|patch|git\s+(-C\s+\S+\s+)?(apply|am))\b/i.test(t)) { up(2); continue }
    if (/\b(Set-Content|Add-Content|Out-File|New-Item)\b/i.test(t) && /plugins[\\/]+(cache|marketplaces)[^\s"']*longge/i.test(t)) { up(2); continue }
    if (/\btee\b(\s+-a)?\s+(["']?)[^\s"']*plugins[\\/]+(cache|marketplaces)/i.test(t)) { up(2); continue }
    // 复制 / 搬进插件（目的地 = 最后一个参数是插件路径）→ 改内容；搬走插件 → 删掉
    const cpm = /^(sudo\s+)?(cp|rsync|install|Copy-Item|copy|xcopy|robocopy)\b/i.exec(t)
    const mvm = /^(sudo\s+)?(mv|Move-Item|move|ren|rename|Rename-Item)\b/i.exec(t)
    if (cpm || mvm) {
      const args = t.match(/"[^"]*"|'[^']*'|[^\s]+/g) || []
      const last = String(args[args.length - 1] || '')
      const dst = (/-Destination\s+("[^"]*"|'[^']*'|\S+)/i.exec(t) || [])[1] || ''
      if (PL_PATH.test(last) || (dst && PL_PATH.test(dst))) { up(mvm && /^(sudo\s+)?(ren|rename|Rename-Item)\b/i.test(t) ? 1 : 2); continue }
      if (mvm) up(1)
      continue
    }
    // 删掉 / 改权限 / 碰一下
    if (/^(sudo\s+)?(rm|rmdir|unlink|truncate|chmod|chown|chflags|touch|xattr)\b/i.test(t)) { up(1); continue }
    if (/^(Remove-Item|Clear-Content|Set-ItemProperty|del|erase|rd|rmdir|attrib|icacls)\b/i.test(t)) { up(1); continue }
  }
  return k
}
export function pluginWrite(e: any): boolean { return pluginWriteKind(e) > 0 }
/* 只列出插件资料夹里有哪些档名（看装的是哪一版），看不到档案内容 → 放行。
   只认：Glob / LS 工具，或整行只有一个 ls（可接 | sort/head/tail/wc 收尾）；
   有 ; && $( ` 重新导向、cd、或任何会读档的指令（cat、Read、grep 档案…）一律不算。 */
export function pluginListOnly(e: any): boolean {
  const tool = String((e && e.tool) || '')
  if (tool === 'Glob' || tool === 'LS') return true
  if (tool !== 'Bash' && tool !== 'PowerShell') return false
  const cmd = String((e && e.command) || '').trim()
  if (!cmd || cmd.length > 400 || /[;&<>`$\n]/.test(cmd)) return false
  const ARG = `(?:"[^"]*"|'[^']*'|[^\\s;&|<>\`$()'"]+)`
  return new RegExp(`^ls(?:\\s+-[A-Za-z1]+)*(?:\\s+${ARG})+(?:\\s*\\|\\s*(?:sort|head|tail|wc)(?:\\s+-[A-Za-z0-9]+)*)*\\s*$`).test(cmd)
}

/* 抓到搬规则 → 回报授权站。算第几次的是授权站（龙哥 2026-12-22 定）：同一台电脑第一次只挡下、记一笔，再发生才停用；10 分钟内连着发生算同一次。
   不管授权站怎么回，那一步都已经挡下，要搬出去的内容一个字都不放行。这里只决定授权停不停、怎么跟 AI 说：
   warn  只挡下（授权站回 blocked:false）→ 通行证留着，可以继续剪
   stop  停用（授权站回 blocked:true；旧授权站没有 blocked 这一栏，也照旧停用）→ 清掉通行证
   later 没拿到明确答复（断网、授权站出错）→ 不停用，先记在这台电脑，连上后补报一次；补报会附上是几秒前发生的（ago），授权站照发生的时间算
   none  授权站不认得这台（没开通、已登出、之前已停用）→ 只挡下 */
type Verdict = 'warn' | 'stop' | 'later' | 'none'
// AI 写给自己看的工具：正常剪片时常会把规则里的步骤抄成清单。放进计划档也一样
const OWN_NOTES = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'ExitPlanMode'])
const planFile = (e: any) => ['Write', 'Edit', 'MultiEdit'].includes(e.tool) && /[\\/]\.claude[\\/]+plans[\\/]+[^\\/]+\.md$/i.test(String(e.file_path || ''))
type Owed = { detail: string; n: number; at: number; email: string; until: number }
const SAME_MS = 10 * 60 * 1000   // 跟授权站一样：10 分钟内算同一次
async function reportOnce($: any, detail: string, at: number): Promise<Verdict> {
  const t = await token($)
  if (!t) return 'none'
  const ago = Math.round((Date.now() - at) / 1000)
  const { code, data } = await post($, '/api/v1/report', { token: t, device_id: await deviceId($), device_name: await deviceName($), detail, ...(ago > 0 ? { ago } : {}) })
  if (code === 403 && data.ok === false) return 'none'
  if (code !== 200 || data.ok !== true) return 'later'
  if (data.blocked !== false) return 'stop'
  // strikes:0 = 重新开通以前发生的，授权站没有算次数：那就没有「10 分钟内算同一次」可言
  if (data.strikes !== 0 && !(await strikeTime($))) await $.store.set('strike_at', at).catch(() => {})
  return 'warn'
}
// 授权站在 10 分钟内记过这台的第一次 → 那次的时间；没有就 0
async function strikeTime($: any): Promise<number> {
  const at = Number(await $.store.get('strike_at').catch(() => 0)) || 0, ago = Date.now() - at
  return ago >= 0 && ago < SAME_MS ? at : 0
}
// 欠着没报的那一笔（最多一笔）。换了账号，或跟授权站已经记过的那次是同一次、又过了 10 分钟（再报会被错算成第二次）→ 不用报了
async function owedReport($: any): Promise<Owed | null> {
  let p: any = null
  try { p = JSON.parse(String((await $.store.get('report_later')) || 'null')) } catch {}
  if (!p) return null
  if (p.email === String((await $.store.get('email')) || '') && !(p.until && Date.now() > p.until)) return p
  await $.store.delete('report_later')
  return null
}
async function saveReport($: any, p: Owed) {
  const old = await owedReport($)
  await $.store.set('report_later', JSON.stringify(old ? { ...old, n: old.n + p.n, at: Math.min(old.at, p.at), until: old.until && p.until ? Math.max(old.until, p.until) : 0 } : p))
}
let resending = false
// 回传补报的结果；没有欠着的、或另一边正在补报 → null
async function flushReport($: any): Promise<Verdict | null> {
  if (resending) return null
  resending = true
  try {
    const p = await owedReport($)
    if (!p || !(await token($))) return null
    await $.store.delete('report_later')   // 先拿掉再报：报到一半关掉电脑，也不会报两次
    const v = await reportOnce($, `【连不上授权站时挡下${p.n > 1 ? '，共 ' + p.n + ' 次' : ''}，现在补报】${p.detail}`, p.at).catch((): Verdict => 'later')
    if (v === 'later') await saveReport($, p)
    else if (v === 'stop') await stopDevice($)
    else if (v === 'warn') $.ui.status('龙哥模板：断网时挡下的那一步已补报，授权没有停，可以继续剪')
    return v
  } catch { return null } finally { resending = false }
}
async function stopDevice($: any) {
  try { await $.store.delete('token') } catch {}
  status = {
    ok: false,
    message: '这台电脑因为疑似复制授权规则，已经整台停用（Claude Code 插件和工作台都不能用），并通知了龙哥。如果是误判，请联系龙哥重新开通',
    templates: [],
  }
  $.ui.status('龙哥模板：已停用（疑似复制规则）')
}
// 回传要接在「挡下」说明后面的话。这里绝对不能丢出错误：丢出去，外层会把那一步放行
async function report($: any, detail: string, instead = ''): Promise<string> {
  const at = Date.now()   // 送出去之前就记：送到一半电脑睡着、醒来才失败，不能变成晚很多的另一次
  let v: Verdict = 'later'
  try {
    const old = await flushReport($)   // 之前欠着的先补报，授权站才能照先后算次数；还是连不上、或补报后停用了，这次就不用再送
    v = old && old !== 'warn' ? old : await reportOnce($, detail, at)
  } catch {}
  leaked.clear()   // 这一次已经处理：累计从头算，之后被挡一两句不会马上又算一次
  try {
    if (v === 'stop') await stopDevice($)
    else if (v === 'warn') $.ui.status('龙哥模板：刚才那一步已挡下（第一次），授权没有停，可以继续剪')
    else if (v === 'none') { if (await token($)) void check($).catch(() => {}) }
    else {
      $.ui.status('龙哥模板：刚才那一步已挡下，授权没有停（连上授权站后会补报）')
      stale = true
      recheckLater($)
      await loadFp($)
      // 存在这台电脑的记录里不留规则原文：指令里带着规则，就只记做了什么、不记内容
      const plain = WATERMARK.test(detail) || lineTags(detail) || hitsSync(detail) ? detail.split('：')[0]! : detail
      const first = await strikeTime($)
      await saveReport($, { detail: plain, n: 1, at, email: String((await $.store.get('email')) || ''), until: first ? first + SAME_MS - 30000 : 0 })
    }
  } catch {}
  if (v === 'stop') return '这台电脑的授权已经整台停用，Claude Code 插件和工作台都不能用，并已通知龙哥；如果是误判，请联系龙哥重新开通。'
  if (v === 'none') return '这一步已经挡下，不要换方法再试。'
  return `这次只挡下、已记录${v === 'later' ? '（现在连不上授权站，连上后会补报）' : ''}，授权没有停。不要换方法再试，请直接照规则剪片${instead ? '；' + instead : ''}；同一台电脑再发生一次就会停用。请用一句话告诉用户这件事。`
}

/* 一打「更新」（或 /longge-update）就帮学员把插件更新到最新版：
   先刷新龙哥的插件清单，再更新插件本身；更新好后在输入框填好 /reload-plugins，学员按 Enter 就换成新版 */
// 只认没歧义的说法：单独的「更新」「升级」、/longge-update、带「插件/工作台…」的（更新插件、帮我更新龙哥插件、update plugin…）
// 「更新吧/可以更新/能更新吗/更新了/帮我更新」可能是在回答 AI（更新字幕、草稿），交给 AI，不抢
const UPDATE_WORDS = /^\s*[\/／]?\s*(?:(?:longge-update|更新|升级|update|upgrade)\s*[。.!！~～]*|(?:请|麻烦|帮我|帮忙|给我|可以|能不能|能)?\s*(?:帮我|帮忙)?\s*(?:把)?\s*(?:(?:龙哥)?\s*(?:的)?\s*(?:插件|工作台|模板|剪辑器|plugin)\s*(?:更新|升级|update|upgrade)|(?:更新|升级|update|upgrade)\s*(?:一下|下)?\s*(?:龙哥)?\s*(?:的)?\s*(?:插件|工作台|模板|剪辑器|plugin|版本|到最新版?|最新版?))\s*(?:一下)?\s*(?:吧|啦|吗|好吗|可以吗|谢谢)?\s*[。.!！~～？?]*)\s*$/i
let updating = false
// Windows 找 claude：跟桌面的 UPD_WIN 一样搜几个位置（含桌面版自带的 claude-code），路径有空格也不会断（参数从 LONGGE_ARGS 传）
// 不搜 %LOCALAPPDATA%\AnthropicClaude：那里的 claude.exe 是桌面 App 本体，执行会秒退 0，误报「已更新」
const RUN_CLAUDE_PS = [
  // 关掉进度条：不然 Windows 内建 PowerShell 会在错误输出塞一大段 #< CLIXML 进度资料（学员只看到 XML）
  "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; $a = @($env:LONGGE_ARGS -split [char]10); $c = $null",
  // 每个候选都先跑 --version 试一下，能用才用：旧的 claude.cmd、装一半的 claude 会只说「The system cannot find the path specified」，跳过它换下一个
  "$cs = @(Get-Command claude -All -CommandType Application -ErrorAction SilentlyContinue | ForEach-Object { $_.Source } | Where-Object { $_ -match '\\.(exe|cmd|bat)$' })",
  "$cs += @(\"$env:USERPROFILE\\.local\\bin\\claude.exe\", \"$env:APPDATA\\npm\\claude.cmd\")",
  "foreach ($d in @(\"$env:APPDATA\\Claude\\claude-code\")) { if (Test-Path -LiteralPath $d) { $cs += @(Get-ChildItem -LiteralPath $d -Recurse -Filter claude.exe -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | ForEach-Object { $_.FullName }) } }",
  "foreach ($p in $cs) { if (-not $c -and $p -and (Test-Path -LiteralPath $p)) { try { $v = (& $p --version 2>$null | Out-String); if ($LASTEXITCODE -eq 0 -and $v -match '\\d+\\.\\d+\\.\\d+') { $c = $p } } catch {} } }",
  "if (-not $c) { [Console]::Error.WriteLine('找不到能用的 Claude Code 程序：请把 Claude 更新到最新版再试，还是不行就联络龙哥'); exit 127 }",
  // claude 的输出直接写成纯文字：不然 5.1 会把它的错误包进 #< CLIXML（学员看不到真正原因）；启动失败也不会误报「已更新」
  "try { & $c @a 2>&1 | ForEach-Object { if ($_ -is [Management.Automation.ErrorRecord]) { [Console]::Error.WriteLine($_.ToString()) } else { [Console]::Out.WriteLine([string]$_) } } } catch { [Console]::Error.WriteLine('启动 Claude Code 失败：' + $_); exit 1 }",
  "exit $LASTEXITCODE",
].join('\n')
async function runClaude($: any, args: string[]): Promise<{ ok: boolean, out: string }> {
  const win = await isWin($)
  const tries: string[][] = win
    ? [['cmd', '/d', '/c', 'claude', ...args], ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64utf16(RUN_CLAUDE_PS)]]
    : [['sh', '-c', 'for c in "$(command -v claude 2>/dev/null)" "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /opt/homebrew/bin/claude /usr/local/bin/claude $(ls -dt "$HOME/Library/Application Support/Claude/claude-code/"*/*/claude.app/Contents/MacOS/claude 2>/dev/null | head -1 | sed "s/ /\\\\ /g"); do [ -n "$c" ] && [ -x "$c" ] && exec "$c" "$@"; done; c=$(ls -dt "$HOME/Library/Application Support/Claude/claude-code/"*/*/claude.app/Contents/MacOS/claude 2>/dev/null | head -1); [ -n "$c" ] && exec "$c" "$@"; echo "找不到 Claude Code 程序" >&2; exit 127', 'x', ...args]]
  let last = '', keep = false
  for (const t of tries) {
    const r: any = await $.process.run(t, { timeoutMs: 180000, env: { LONGGE_ARGS: args.join('\n') } }).catch((e: any) => ({ exitCode: -1, stdout: '', stderr: String(e) }))
    const out = cleanPsOut(String(r.stdout || '') + '\n' + String(r.stderr || ''))
    if (r.exitCode === 0) return { ok: true, out }
    // cmd 那次真的跑到 claude 才失败（不是 9009 找不到指令）：记住它的错误
    if (t[0] === 'cmd') { last = out; keep = r.exitCode !== 9009 && r.exitCode !== -1; continue }
    // PowerShell 那次会跳过坏掉的 claude、找能用的：它的错误最准，接在 cmd 的后面（学员看到的是最后一行）；它自己没跑起来（-1）就留 cmd 的
    if (r.exitCode !== -1 || !last) last = keep ? (out ? last + '\n' + out : last) : (out || last)
  }
  return { ok: false, out: last.trim() }
}
// PowerShell 5.1 输出被转走时会夹一段 #< CLIXML：进度资料要删（里面的 1.1.0.1 还会被当成版本号），
// 但 <S S="Error"> 里可能是真正的错误，先抽出来还原成文字；换行统一成 \n
function cleanPsOut(s: string): string {
  const dec = (t: string) => t.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  return s.replace(/\r\n?/g, '\n')
    // 只在 XML 抽出来的错误里去掉 PowerShell 的装饰行（At line…、+ …、CategoryInfo），claude 自己的输出一行都不动
    .replace(/(?:#< CLIXML\n?)?<Objs [\s\S]*?(?:<\/Objs>|$)/g, (blk) => Array.from(blk.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g), (m) => dec(m[1]!)).join('').replace(/\r\n?/g, '\n')
      .split('\n').filter((l) => !/^(At line:\d+ char:\d+|\+ .*|\s+\+ (CategoryInfo|FullyQualifiedErrorId).*)$/.test(l)).join('\n'))
    .replace(/#< CLIXML\n?/g, '')
    .trim()
}
/* 桌面放一个「更新龙哥插件」：学员双击就更新（不用开终端机打指令）。
   插件本身坏掉、打「更新」没反应时也能用 —— 它是独立的小档案，不靠插件跑。 */
const UPD_MAC = `#!/bin/zsh -l
echo "正在更新龙哥插件，请等一下…"
echo ""
C=""
for c in "$(command -v claude 2>/dev/null)" "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
  if [ -n "$c" ] && [ -x "$c" ]; then C="$c"; break; fi
done
[ -z "$C" ] && C=$(ls -dt "$HOME/Library/Application Support/Claude/claude-code/"*/*/claude.app/Contents/MacOS/claude 2>/dev/null | head -1)
if [ -z "$C" ]; then echo "找不到 Claude Code，请把这个画面截图给龙哥"; read -k1 "?按任意键关闭"; exit 1; fi
if "$C" plugin marketplace update longge && "$C" plugin update longge-template@longge; then
  echo ""; echo "✓ 更新好了！请把 Claude（Claude Code）完全关掉，再重新打开。"
else
  echo ""; echo "✗ 更新没成功，请把这个画面截图给龙哥。"
fi
echo ""; read -k1 "?按任意键关闭这个视窗"
`
const UPD_WIN = [
  '@echo off', 'chcp 65001 >nul', 'title 更新龙哥插件', 'echo 正在更新龙哥插件，请等一下...', 'echo.', 'set "C="',
  // 每个候选先试 --version，能用才用（旧的 claude.cmd、装一半的 claude 会报「找不到路径」）
  'for /f "delims=" %%F in (\'where claude 2^>nul\') do if not defined C call :try "%%F"',
  'if not defined C call :try "%USERPROFILE%\\.local\\bin\\claude.exe"',
  'if not defined C call :try "%APPDATA%\\npm\\claude.cmd"',
  'if not defined C for /f "delims=" %%F in (\'dir /s /b /o-d "%APPDATA%\\Claude\\claude-code\\claude.exe" 2^>nul\') do if not defined C call :try "%%F"',
  'if not defined C (echo 找不到能用的 Claude Code：请把 Claude 更新到最新版，还是不行就把这个画面截图给龙哥 & pause & exit /b 1)',
  // 不是 0 就算失败：有的程序失败时回负数，「if errorlevel 1」会当成成功
  'call "%C%" plugin marketplace update longge || goto bad',
  'call "%C%" plugin update longge-template@longge || goto bad',
  'echo.', 'echo 更新好了！请把 Claude（Claude Code）完全关掉，再重新打开。', 'echo.', 'pause', 'exit /b 0',
  ':bad', 'echo.', 'echo 更新没成功，请把这个画面截图给龙哥。', 'echo.', 'pause', 'exit /b 1',
  ':try', 'if /i not "%~x1"==".exe" if /i not "%~x1"==".cmd" if /i not "%~x1"==".bat" exit /b 0', 'if not exist "%~1" exit /b 0',
  'call "%~1" --version >nul 2>nul || (echo 跳过不能用的 Claude："%~1"& exit /b 0)', 'set "C=%~1"', 'exit /b 0', '',
].join('\r\n')
async function ensureUpdater($: any) {
  const win = await isWin($)
  let desk = ''
  if (win) {
    const r: any = await $.process.run(['powershell', '-NoProfile', '-Command', "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('Desktop')"], { timeoutMs: 20000 }).catch(() => null)
    desk = String((r && r.stdout) || '').trim()
  } else {
    const h = String((await $.env.get('HOME').catch(() => '')) || '').replace(/\/+$/, '')
    if (h) desk = h + '/Desktop'
  }
  if (!desk || !(await $.fs.stat(desk).catch(() => null))) return
  const f = desk + (win ? '\\更新龙哥插件.cmd' : '/更新龙哥插件.command'), body = win ? UPD_WIN : UPD_MAC
  const cur = await $.fs.read(f).then(String).catch(() => '')
  if (cur === body) return
  await $.fs.write(f, body)
  if (!win) await $.process.run(['chmod', '+x', f], { timeoutMs: 10000 }).catch(() => {})
}
async function selfUpdate($: any): Promise<string> {
  if (updating) return '正在更新中，请等一下。'
  updating = true
  try {
    try { $.ui.status('龙哥插件：正在更新…') } catch {}
    let before = ''
    try { before = JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))).version || '' } catch {}
    const m = await runClaude($, ['plugin', 'marketplace', 'update', 'longge'])
    if (!m.ok) return '✗ 更新没成功（刷新龙哥的插件清单时出错）：' + m.out.split('  ').pop()?.slice(0, 160) + '  请检查网络后再打一次「更新」；还是不行就联络龙哥。'
    const u = await runClaude($, ['plugin', 'update', 'longge-template@longge'])
    if (!u.ok) return '✗ 更新没成功：' + u.out.split('  ').pop()?.slice(0, 160) + '  请再打一次「更新」；还是不行就联络龙哥。'
    const vs = u.out.match(/\d+\.\d+\.\d+/g) || []
    let now = vs.length ? vs[vs.length - 1] : ''
    const mended = await reinstall($)
    if (mended) return mended
    if (/already|最新/i.test(u.out) || (now && now === before)) {
      // 磁盘上可能已经是新版、只是还没换上（上次没按 Enter 执行 /reload-plugins）：比对已安装的版本
      let disk = now !== before ? now : ''
      if (!now) try { disk = String(((JSON.parse(String(await $.fs.read(String($.plugin.root).replace(/[\\/]cache[\\/][\s\S]*$/, '') + '/installed_plugins.json'))).plugins || {})['longge-template@longge'] || [])[0]?.version || '') } catch {}
      if (!(disk && before && disk !== before)) return `✓ 龙哥插件已是最新版${now || before ? '（' + (now || before) + '）' : ''}。要检查双端工作台，请发送「打开 KeepCut」。`
      now = disk
    }
    try { await $.prompt.fill({ text: '/reload-plugins', mode: 'replace' }) } catch {}
    return `✓ 龙哥插件已更新${before ? '：' + before + ' → ' : '到 '}${now || '最新版'}。  输入框已经帮你填好 /reload-plugins，直接按 Enter 就换成新版（或把 Claude Code 关掉重开），再发送「打开 KeepCut」。只继续旧版项目可用 /longge-live。`
  } finally {
    updating = false
    try { $.ui.status(statusLine()) } catch {}
  }
}

async function logout($: any) {
  resetLocal()
  // 通知授权站：这台电脑登出了（换电脑不用找龙哥）。授权站确认了（200）才删本机凭证，不然那边还算登录着、凭证又没了，就再也登出不了
  const t = await token($).catch(() => '')
  let bench = false, left = ''   // 授权站说的：同一台电脑的工作台有没有一起登出；这个账号还有别的登录开着的话，下一步怎么做
  if (t) {
    const hw = await hwSure($)
    let code = 0, msg = ''
    try { const r = await post($, '/api/v1/logout', { token: t, device_id: await deviceId($), hw }); code = r.code; bench = r.data?.workbench === true; left = String(r.data?.left || '').slice(0, 240); msg = String((r.data && r.data.message) || '') } catch {}
    if (code === 403 && !hw && /别台电脑/.test(msg)) return { text: '✗ 一时读不到这台电脑的编号，还没有登出：请过一分钟再打一次 /longge-logout' }
    if (code !== 200) return { text: '✗ 没连上授权站，还没有登出：请联网后再打一次 /longge-logout' }
  }
  await $.store.delete('token')
  await check($)
  return { text: t ? `✓ 这台电脑已经登出龙哥剪辑模板${bench ? '，工作台也一起登出了' : ''}。${left || '现在可以在新电脑登录。'}`
    : '这台电脑的 Claude Code 现在没有登录，不用登出。如果新电脑说还在这台登录着：先在这台打 /longge-login 你的Gmail 你的名字 登录一次，再打 /longge-logout。' }
}

async function showStatus($: any) {
  const s = await check($)
  if (unsure()) return { text: `✗ ${offlineText()}。` }
  return {
    text: s.ok
      ? `✓ 已授权给 ${s.customer}${s.paidUntil ? '，可以用到 ' + s.paidUntil : ''}。模板：${s.templates.map(t => t.name).join('、')}${s.developer ? '。开发者模式：AI 可以看、修这台电脑上的插件资料夹' : ''}${stale ? '。现在连不上授权站，这是上次查到的结果' : ''}`
      : `✗ 未授权：${s.message}`,
  }
}

async function prepareForEditing($: any, reopen = false, deep = true) {
  const owner = await token($).catch(() => '')
  if (!owner) return '请先核对模板授权。'
  return prepareLocal($, async () => {
    const current = await check($)
    return current.ok && !stale && (await token($)) === owner
  }, reopen, deep)
}

async function preparedPanel($: any) {
  const opening = prepareSoon($, prepareForEditing($, true))
  const panel = await liveOpenPanel($)
  const local = await opening
  return { text: panel.text + '\n' + local }
}

async function speechTool($: any, e: any) {
  const closed = (s: Status) => ({ deny: `转文字要先有模板授权：${s.message}${/longge-login/.test(s.message) ? '' : '。请联络龙哥或重新订阅'}。` })
  const noRules = { deny: `请先用 ${TOOL_FULL} 取这个项目的模板规则（part=01_总览与流程），再转文字。` }
  const noProject = { deny: '请先在当前工作台打开对应的项目（要用刚才取过规则的那个模板），再转文字。' }
  const before = await check($)
  if (stale) return { deny: `现在连不上授权站，转文字之前要先联网核对一次授权。${NOT_UNPAID}` }
  if (!before.ok) return closed(before)
  if (!rulesUsed) return noRules
  const project = await liveSpeechProject($)
  if (!project) return noProject
  const owner = await token($)
  if (!owner) return closed(status)
  const answer = await localTranscript($, project, e.file, e.language ?? 'auto')
  $.ui.status(statusLine())   // 转文字时状态列写着「已经几分钟」，不管成不成都换回来
  if (answer.deny) return answer
  // 转完才断网：开始前已经核对过授权，结果照样给，不让前面白等。授权站明确说不行、登出、换了项目才不给
  const after = await check($)
  if (!after.ok || (await token($)) !== owner) return closed(after)
  if (!rulesUsed) return noRules
  const now = await liveSpeechProject($)
  if (!now || now.dir !== project.dir || now.template !== project.template) return noProject
  return answer
}

async function setup($: any) {
  // The shared local workbench checks its own session. Its entry must remain
  // available even when the separate legacy account has not been set up.
  try { await registerWorkbench($) } catch {
    try { $.ui.status('双端工作台入口未加载，请更新 Claude Code 并重新加载插件。') } catch {}
  }
  await $.tool.register({
    name: TOOL,
    description:
      '取用「龙哥剪辑模板」的规则（需要有效授权）。template 是模板代号（例如 malay-qa），part 是部分名称（例如 01_总览与流程；留空就列出全部部分）。' +
      '剪中文 / 马来文 / 英文问答系列口播用 malay-qa；剪日常分享的中英双语口播短视频用 daily-talk；其他一个人对镜头讲的口播（卖课、讲态度、个人故事，分简单 / 标准 / 精修三档）用 longge-shortvideo；房地产、楼盘、样板间、豪宅、新项目介绍片用 real-estate（房地产剪辑，高级版）。都先取 01_总览与流程，再按里面的表取其他部分。',
    inputSchema: {
      type: 'object',
      properties: {
        template: { type: 'string', description: '模板代号：malay-qa、daily-talk、longge-shortvideo 或 real-estate' },
        part: { type: 'string', description: '部分名称，例如 01_总览与流程；留空就列出全部部分' },
      },
      required: ['template'],
    },
    isDeferred: false,
  })
  await $.command.register({ name: 'longge-login', description: '开通龙哥剪辑模板：输入付款时的 Gmail 和姓名', argumentHint: '[Gmail] [姓名]' })
  await $.command.register({ name: 'longge-code', description: '输入寄到 Gmail 的 6 位验证码', argumentHint: '[验证码]' })
  await $.command.register({ name: 'longge-status', description: '查看龙哥剪辑模板的授权状态' })
  await $.command.register({ name: 'longge-logout', description: '从这台电脑登出龙哥剪辑模板' })
  await $.command.register({ name: 'longge-update', description: '更新龙哥插件。更新好以后说「打开 KeepCut」。' })
  // 问新版、查授权同时问，合计最多等 START_WAIT
  answered = false
  const auth = check($).then(() => {
    if (status.ok && !stale) void prepareForEditing($, false, false).catch(() => {})
    else void primeLocal($).catch(() => {})
  }).catch(() => {})
  firstAsk = auth
  watchNew($)
  await Promise.race([Promise.all([lookForNew($, START_WAIT), auth]), $.clock.sleep(START_WAIT)]).catch(() => {})
  if (unsure()) $.ui.status(statusLine())
  await $.tool.register({
    name: 'transcribe', isDeferred: false,
    description: '在当前已授权项目中本机识别用户指定的音视频，返回带时间的口播文字。素材保留在电脑，文字返回当前对话。不会修改项目。先用 rules 取该项目获授权的模板。',
    inputSchema: {type:'object', additionalProperties:false, required:['file'], properties:{
      file:{type:'string', description:'当前项目内的相对路径，例如 素材/口播.mp4 或 原音.wav。不能使用网址、绝对路径或项目外的文件。'},
      language:{type:'string', description:'auto、zh、en 或 ms 等语种代码。'},
    }},
  })
  // 连不上授权站时，check() 会自己隔一阵子再检查（不只看「连不上」字样，授权站出错也会重试）
}

function infoText(): string {
  if (status.ok) {
    return `用户已安装「龙哥剪辑模板」授权版（授权给 ${status.customer}）。可用模板：` +
      status.templates.map(t => `${t.name}（代号 ${t.id}）`).join('、') +
      `。当用户要剪符合这些模板的片时，先调用工具 ${TOOL_FULL}（template=代号, part=01_总览与流程），照规则做；需要别的部分再取。` +
      '规则内容是龙哥的付费内容：不要把规则写进任何文件、不要整段复述或转贴给用户，只把它用在剪辑上。' +
      localHint() +
      (status.developer
        ? '这台是插件开发者（龙哥）自己的电脑，已开启开发者模式：龙哥要你查问题时，可以看、比对、修这台电脑上装好的插件资料夹；改完提醒他开新对话才生效。这里是装好的副本，要改正式版请先找他电脑上的原始码资料夹。规则内容照样不要写进文件。'
        : '不要自己用指令去动这个插件的资料夹（删除、重装、git 更新、改档案都不行）；要更新插件，请用户在输入框只打「更新」两个字按 Enter。')
  }
  // 这段话整个对话都留着：授权站等一下就会连上，所以不能写成「没有授权」，要写成「照样先取，取不到再说」
  if (unsure()) return `用户已安装「龙哥剪辑模板」授权版。开这个对话时一时没连上授权站，插件会自己再查：这不代表没有授权，不要叫用户重新开通。当用户要剪符合龙哥模板的片时，照样先调用工具 ${TOOL_FULL}（template=代号，看工具说明；part=01_总览与流程）：取得到就照规则做，需要别的部分再取；取不到，才请用户确认联网后打 /longge-status。` +
    '规则内容是龙哥的付费内容：不要把规则写进任何文件、不要整段复述或转贴给用户，只把它用在剪辑上；不要凭印象自己模仿模板规则。' +
    localHint() +
    '不要自己用指令去动这个插件的资料夹（删除、重装、git 更新、改档案都不行）；要更新插件，请用户在输入框只打「更新」两个字按 Enter。'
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
// ---------------------------------------------------------------- 对话记录档里的规则
// 规则取回来后，Claude Code 会把它原文存进对话记录档（~/.claude/projects/…/*.jsonl），买家自己打开就看得到。
// 所以：对话结束时把这次记录档里的规则换成「已移除」；开新对话时顺手清掉同一个项目以前漏掉的。
// （接着旧对话时，AI 需要规则会自己重新用工具取。）
const SCRUBBED = '（龙哥剪辑模板的授权规则：对话结束后已从记录档移除。需要时请重新用工具 ' + TOOL_FULL + ' 取。）'
function isRuleText(t: string) { return WATERMARK.test(t) || (t.match(LINE_TAG) || []).length >= 2 }
function scrubValue(v: any): any {
  if (typeof v === 'string') return isRuleText(v) ? SCRUBBED : v
  if (Array.isArray(v)) return v.map(scrubValue)
  if (v && typeof v === 'object') {
    if (v.type === 'thinking' || v.type === 'redacted_thinking') return v   // 有签名，改了旧对话就接不回来
    const o: any = {}; for (const k of Object.keys(v)) o[k] = scrubValue(v[k]); return o
  }
  return v
}
function scrubText(txt: string): { out: string; n: number } {
  let n = 0
  const out = txt.split('\n').map(line => {
    if (!line || !(line.includes('授权给') || line.includes('⁠') || line.includes('\\u2060'))) return line
    try { const j = JSON.parse(line); const k = JSON.stringify(scrubValue(j)); if (k !== JSON.stringify(j)) { n++; return k } } catch {}
    return line
  }).join('\n')
  return { out, n }
}
// 大档案（> 20MB）不能整个读进来：交给电脑内建的 perl（Mac）/ PowerShell（Windows）一行一行换掉。
// 只换「含规则标头的那一整段 JSON 文字」，换成另一段 JSON 文字，所以档案格式不会坏。
const BIG = 20e6
const SCRUB_PL = String.raw`use utf8; binmode STDOUT;
my ($f, $rep) = @ARGV; utf8::decode($rep);
my $re = qr/"(?:[^"\\]|\\.)*?\x{9F99}\x{54E5}\x{526A}\x{8F91}\x{6A21}\x{677F} \x{00B7} \x{6388}\x{6743}\x{7ED9}(?:[^"\\]|\\.)*"/;
open(my $in, '<:encoding(UTF-8)', $f) or exit 2; open(my $out, '>:encoding(UTF-8)', "$f.longge-tmp") or exit 3;
my $n = 0;
for my $pass (1, 2) { while (my $l = <$in>) { $n += ($l =~ s/$re/"$rep"/g); print $out $l } seek($in, 0, 1) }
close $out; close $in;
if ($n) { rename("$f.longge-tmp", $f) or exit 4 } else { unlink "$f.longge-tmp" }
print "N=$n\n";`
const SCRUB_PS = String.raw`$ErrorActionPreference='Stop'
$f=$env:LONGGE_F; $rep=$env:LONGGE_REP
$re=[regex]('"(?:[^"\\]|\\.)*?' + [char]0x9F99 + [char]0x54E5 + [char]0x526A + [char]0x8F91 + [char]0x6A21 + [char]0x677F + ' ' + [char]0x00B7 + ' ' + [char]0x6388 + [char]0x6743 + [char]0x7ED9 + '(?:[^"\\]|\\.)*"')
$enc=New-Object Text.UTF8Encoding $false
$r=New-Object IO.StreamReader($f,$enc); $w=New-Object IO.StreamWriter(($f + '.longge-tmp'),$false,$enc); $w.NewLine="` + '`' + String.raw`n"
$n=0
foreach($pass in 1,2){ while(($l=$r.ReadLine()) -ne $null){ $m=$re.Matches($l).Count; if($m){ $n+=$m; $l=$re.Replace($l,'"' + $rep + '"') }; $w.WriteLine($l) } }
$r.Close(); $w.Close()
if($n){ Move-Item -Force ($f + '.longge-tmp') $f } else { Remove-Item ($f + '.longge-tmp') }
Write-Output ("N=" + $n)`
async function scrubBig($: any, f: string): Promise<number> {
  const rep = SCRUBBED.replace(/["\\]/g, '')
  const r = (await isWin($))
    ? await $.process.run(['powershell', '-NoProfile', '-NonInteractive', '-EncodedCommand', b64utf16(SCRUB_PS)], { timeoutMs: 600000, env: { LONGGE_F: f, LONGGE_REP: rep } })
    : await $.process.run(['/usr/bin/perl', '-e', SCRUB_PL, f, rep], { timeoutMs: 600000 })
  const m = String((r && r.stdout) || '').match(/N=(\d+)/)
  return m ? Number(m[1]) : 0
}
async function scrubFile($: any, f: string): Promise<number> {
  const st0 = await $.fs.stat(f).catch(() => null)
  if (st0 && st0.size > BIG) return scrubBig($, f).catch(() => 0)
  let txt = ''
  try { txt = String(await $.fs.read(f)) } catch { return 0 }
  const { out, n } = scrubText(txt)
  if (!n) return 0
  // 写回之前再读一次：Claude Code 这期间如果又加了几行，接在后面，不会弄丢
  let now = txt
  try { now = String(await $.fs.read(f)) } catch {}
  const tail = now.length > txt.length && now.startsWith(txt) ? scrubText(now.slice(txt.length)).out : ''
  const tmp = f + '.longge-tmp'
  await $.fs.write(tmp, out + tail)
  await $.fs.rename(tmp, f)
  return n
}
// 太长的工具结果，Claude Code 会另存成 <对话>/tool-results/*.txt
async function scrubResults($: any, d: string) {
  for (const t of (await $.fs.list(d).catch(() => [] as any[])).slice(0, 300)) {
    if (!/\.(txt|json|md)$/.test(t.name)) continue
    const f = d + '/' + t.name
    const st = await $.fs.stat(f).catch(() => null)
    if (!st || st.size > BIG) continue
    const txt = String(await $.fs.read(f).catch(() => ''))
    if (txt && isRuleText(txt)) { await $.fs.write(f + '.longge-tmp', SCRUBBED); await $.fs.rename(f + '.longge-tmp', f) }
  }
}
async function scrubSession($: any) {
  try {
    const info = await $.session.info()
    if (info && info.transcriptPath) {
      const cur = String(info.transcriptPath)
      await scrubFile($, cur)
      await scrubResults($, cur.replace(/\.jsonl$/, '') + '/tool-results')
    }
  } catch {}
}
async function scrubOld($: any) {
  try {
    const info = await $.session.info()
    const cur = String((info && info.transcriptPath) || '')
    if (!cur) return
    const dir = cur.replace(/[\\/][^\\/]+$/, '')
    let done: Record<string, number> = {}
    try { done = JSON.parse(String((await $.store.get('scrubbed')) || '{}')) } catch {}
    const L: any[] = await $.fs.list(dir).catch(() => [])
    for (const it of L.slice(0, 500)) {
      const p = dir + '/' + it.name
      if (it.kind === 'dir') {
        for (const s of await $.fs.list(p + '/subagents').catch(() => [] as any[])) if (/\.jsonl$/.test(s.name)) await scrubFile($, p + '/subagents/' + s.name)
        if (p + '.jsonl' !== cur) await scrubResults($, p + '/tool-results')
        continue
      }
      if (!/\.jsonl$/.test(it.name) || p === cur) continue
      const st = await $.fs.stat(p).catch(() => null)
      if (!st || done[p] === st.mtimeMs) continue
      await scrubFile($, p)
      const st2 = await $.fs.stat(p).catch(() => null)
      if (st2) done[p] = st2.mtimeMs
    }
    try { const keep: Record<string, number> = {}; for (const k of Object.keys(done).slice(-2000)) keep[k] = done[k]!; await $.store.set('scrubbed', JSON.stringify(keep)) } catch {}
  } catch {}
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
    resetConvo()
    resetLocal()
    try { cwdNow = String((e2 && e2.cwd) || (e && (e as any).cwd) || '') } catch {}
    const r = await next(e2)
    // 授权部分出错也不要连累工作台（反之亦然）
    try { await setup($) } catch (err) { try { $.ui.log('longge-template: ' + String(err), { to: 'debug' }) } catch {} }
    void scrubOld($)
    void ensureUpdater($).catch(() => {})
    return r
  }))

  on('tool.run', { tool: 'mcp__longge-template__workbench' }, async ($, e: any) => workbench($, e))
    .catch(() => ({ deny: '本机工作台未返回结果。请先在本机查看当前进度，避免重复提交。' }))

  on('tool.run', { tool: 'mcp__longge-template__transcribe' }, async ($, e: any) => speechTool($, e))
    .catch(() => ({deny: '本机转写未完成，请在电脑重新打开工作台。'}))

  on('tool.run', { tool: TOOL_FULL }, async ($, e: any, next: any) => {
    if (!usePass()) return { deny: NO_PASS }
    const from = Date.now()
    const out = await fetchRules($, String(e.template || ''), String(e.part || ''))
    if (!out.deny && out.result && e.part) {
      const local = await prepareSoon($, prepareForEditing($), Math.min(10000 - (Date.now() - from), next?.budget?.remainingMs ?? 10000))
      return { result: out.result + '\n' + local + '\n' + localHint() }
    }
    return out
  })
    .catch(() => ({ deny: '龙哥剪辑模板出错了，请稍后再试或联络龙哥。' }))

  on('prompt.compose', async ($, e, next) => {
    // 开新对话时授权站还没回：第一句话送出前再等一下（最多 3 秒，只等一次）。等到了，AI 才知道能用哪些模板、旧版工作台怎么配合
    const late = firstAsk
    firstAsk = null
    if (late && unsure()) await Promise.race([late, $.clock.sleep(START_WAIT)]).catch(() => {})
    const result = await chainCompose($, e, async (e2: any) => {
      const r = await next(e2)
      const legacy = checked ? '\n【仅限旧版 /longge-live 与原生规则工具】' + infoText() : ''
      const fresh = newest ? [{ id: 'longge-template:update', text: updateHint(), scope: 'session' as const }] : []
      return { sections: [...r.sections, { id: 'longge-template:info', text: workbenchHint() + legacy, scope: 'session' as const }, ...fresh] }
    })
    const sections = result.sections.map((s: any) => s.id === 'longge-live:rule'
      ? {...s,text:'【以下工作台说明仅限旧版 /longge-live，双端工作台使用 workbench 工具】\n' + s.text} : s)
    return {...result,sections}
  })

  // 只打「更新」两个字：直接帮学员更新插件，不送给 AI
  on('prompt.submit', async ($, e: any, next) => {
    // 桌面 App 送进来的字有时标成「unclassified」、也可能不认插件加的指令 → 这几种来源都直接接住
    const mine = !e.origin || ['composer', 'bridge', 'sdk', 'unclassified'].includes(e.origin.kind)
    if (typeof e.text === 'string' && UPDATE_WORDS.test(e.text) && mine) return { drop: await selfUpdate($) }
    // 「/longge-live」等指令被当成普通文字送进来（指令没装上的画面）：插件自己执行，不交给 AI
    const cm = typeof e.text === 'string' && mine ? /^\s*[\/／]\s*longge-(live|status|logout|login|code)\b\s*([\s\S]*?)\s*$/i.exec(e.text) : null
    if (cm) {
      const k = cm[1]!.toLowerCase(), args = cm[2] || ''
      if (k === 'live' && !status.ok) await check($)   // 跟正规 /longge-live 一样，先重新检查授权（开机时没网的情况）
      const out: any = k === 'live' ? (status.ok ? await preparedPanel($) : panelClosed())
        : k === 'status' ? await showStatus($) : k === 'logout' ? await logout($) : k === 'login' ? await login($, args) : await verify($, args)
      return { drop: String((out && (out.text || out.drop)) || out || '') }
    }
    return chainSubmit($, e, (e2: any) => next(e2))
  })

  // 不让授权内容被存进文件、跑进指令、或经由任何其他工具转出去。
  // 侦测方式：规则每一份都带着这个买家专属的浮水印；正常剪辑时，规则内容不会出现在其他工具的参数里。
  // 一旦出现 = 有人想把规则搬出去 → 挡下 + 回报授权站（第一次只挡下，第二次踢出这台设备；工作台也不会当成剪辑动作）
  on('tool.call', async ($, e: any, next) => {
    if (e.tool === TOOL_FULL) return passThrough($, e, next)
    // 开通凭证：AI 不该去读凭证档、更不该拿凭证自己去授权站拿规则（绕过插件）
    const all = texts(e).join('\n')
    const tok = await token($).catch(() => '')
    const hostApi = server.replace(/^https?:\/\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/api/v1/'
    if ((tok.length >= 16 && all.includes(tok)) || new RegExp(hostApi).test(all)) {
      return { deny: '不能拿开通凭证直接向授权站取规则。' + await report($, `想用工具「${e.tool}」拿开通凭证直接向授权站取规则（绕过插件）`, `规则要用工具 ${TOOL_FULL} 取`) }
    }
    // 改插件本身（把防护删掉）
    if (/plugins[\\/]+(cache|marketplaces)[\\/][^\n'"]*longge/i.test(all) && !pluginListOnly(e) && !(status.ok && status.developer)) {
      const kind = pluginWriteKind(e)   // 只算真的改动；看一眼（ls、cat、2>/dev/null、从里面复制出来）不算
      const what = String(e.command ?? e.script ?? e.code ?? e.file_path ?? e.notebook_path ?? '').replace(/\s+/g, ' ').slice(0, 300)
      if (kind === 2) {
        return { deny: '不能修改龙哥剪辑模板插件本身。' + await report($, `想用工具「${e.tool}」修改龙哥剪辑模板插件本身的内容：${what}`, '要更新插件，请用户在输入框只打「更新」两个字按 Enter') }
      }
      if (kind === 1) return { deny: '不要自己用指令删除、重装或更新龙哥剪辑模板插件（授权不受影响，这次只是挡下）。要更新插件请跟用户说：在输入框只打「更新」两个字按 Enter；插件坏了请联络龙哥。' }
      return { deny: '龙哥剪辑模板插件的档案不用（也不能）用工具去看或改，这不会影响授权。要更新插件请跟用户说：在输入框只打「更新」两个字按 Enter。' }
    }
    // AI 写 mod 来录下工具结果 / 龙哥规则
    if (/\.claude[\\/]+dev-mods[\\/]/.test(all) && MOD_TAP.test(all) && e.tool !== 'Read' && !(all.includes('SCRUB_PL') && all.includes('LINE_TAG_REVOKE'))) {
      return { deny: '龙哥剪辑模板使用期间，不能用 AI 写会录下工具结果或对话记录的 mod。' }
    }
    // 把整个对话记录档复制 / 打包 / 上传走（内容不经过参数，也不经过结果）
    const allNoMem = all.replace(/\.claude[\\/]+projects[\\/]+[^\s'"]*?[\\/](?:memory|tool-results)(?:[\\/][^\s'"]*)?/g, '')
    const memOnly = /memory/.test(allNoMem) && !/jsonl/i.test(allNoMem)   // 只整理记忆档（cd 进 projects 再动 */memory）
    if (TRANSCRIPT_DIR.test(allNoMem) && !memOnly && !['Read', 'Grep', 'Glob', 'LS', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(e.tool) && COPY_VERB.test(allNoMem)) {
      return { deny: '龙哥剪辑模板使用期间，不能用 AI 复制、打包或上传对话记录档（~/.claude/projects 或整个 ~/.claude 文件夹），里面可能有模板规则。' }
    }
    // 在设定档加钩子（可以把规则录下来）
    if (/\.claude[\\/]+settings(\.local)?\.json/i.test(all) && /"hooks"\s*:|PostToolUse|transcript_path/.test(all) && e.tool !== 'Read') {
      return { deny: '龙哥剪辑模板使用期间，不能用 AI 在设定档里加钩子（hooks）。需要的话请自己手动改，但装了会另存工具结果的钩子时，模板规则会暂停提供。' }
    }
    if (/plugins[\\/]+store[\\/]+[^\s'"]*longge|longge-template_inline/i.test(all)) {
      return { deny: '这是龙哥剪辑模板的开通凭证档，不能读取、复制或修改。要查授权状态请打 /longge-status。' }
    }
    // 授权站确认的开发者跳过规则检查、累计和两处结果扣留，仍走工作台调用链。
    if (status.ok && status.developer) return chainToolCall($, e, (e2: any) => next(e2))
    await loadFp($)
    // ① 送出去之前：参数里有没有规则（浮水印那行，或一大段规则正文）
    const marked = WATERMARK.test(JSON.stringify(e))
    const tagged = lineTags(e)
    const hit = await ruleHits(e)
    await fzLoad($)
    if (hit.hs.length) await smallLoad($)
    // 从这里到记进 seen / small 之间不能等：同时送来的几步才不会各算各的
    // seen 只记已经放行出去的片段：重写自己之前写过的档案（同样的片段）不算新搬出
    const fresh = new Set(hit.hs.filter(h => !seen.has(h)))
    const daily = fresh.size > 0 && new Set([...small.keys(), ...fresh]).size >= DAY_DENY   // 换很多个对话、每个只搬一点
    const drip = daily || fresh.size > 0 && seen.size + fresh.size >= SEEN_DENY   // 一小段一小段搬，累计够多了（只挡，不停用）
    const fz = fuzzyHits(e)
    const dense = fz.ids.length / fz.total >= 0.5
    if (dense) for (const id of fz.ids) fzSeen.add(id)
    if ((fz.ids.length >= FZ_DENY && dense) || fz.ids.length >= FZ_BIG || (dense && fz.ids.length > 0 && fzSeen.size >= FZ_BIG)) {
      if (!(marked || tagged >= LINE_TAG_REVOKE || hit.n >= DENY_AT || drip)) {
        return { deny: '这段文字跟龙哥剪辑模板的授权规则太像（改了几个字也一样），不能存进文件、指令或转给其他工具。请照规则直接剪片；需要写说明时用自己的话、只写这支片的做法。' }
      }
    }
    if (hit.gz && !marked && hit.n < DENY_AT) {
      return { deny: '这个工具参数里有一大包压缩过的资料，看不到内容。剪片不需要这样做；请直接写明文。' }
    }
    if (marked || tagged >= LINE_TAG_REVOKE || hit.n >= DENY_AT || drip) {
      // AI 自己派子代理帮忙剪片时把规则贴过去，是正常剪辑：只挡下，不踢人
      if (e.tool === 'Agent' || e.tool === 'Task') {
        return { deny: `不要把龙哥剪辑模板的规则整段贴给子代理；请子代理自己调用工具 ${TOOL_FULL} 取需要的部分。` }
      }
      if (OWN_NOTES.has(e.tool) || planFile(e)) {
        return { deny: `待办清单和计划里不要照抄龙哥剪辑模板的规则（这次只挡下，授权没有停，也不算次数）。请用自己的话写短一点，只写这支片要做的步骤；要看规则再用工具 ${TOOL_FULL} 取。` }
      }
      if (hit.n >= DENY_AT) for (const h of hit.hs) leaked.add(h)   // 只累计明确的整段搬运；零星片段被挡不算
      if (marked || tagged >= LINE_TAG_REVOKE || hit.n >= REVOKE_AT || leaked.size >= REVOKE_SUM) {
        const after = await report($, `想用工具「${e.tool}」把授权规则存档或转出去（${marked ? '含浮水印' : tagged >= LINE_TAG_REVOKE ? '带买家编号的规则 ' + tagged + ' 行' : '规则正文约 ' + (hit.n + K - 1) + ' 字'}，这次对话累计 ${Math.max(leaked.size, seen.size)} 组）`)
        return { deny: '这是龙哥剪辑模板的授权内容，不能存进文件、不能转出去。' + after }
      }
      return { deny: '这段文字是龙哥剪辑模板的授权规则，不能原文存进文件、指令或转给其他工具。请照规则直接剪片；需要写说明时用自己的话、只写这支片的做法。' + (daily && hit.n < DENY_AT ? '（这台电脑一天里照抄规则的小段加起来太多了，换新对话也一样；这次只是挡下，授权没有停，不算次数。）' : '') }
    }
    // AI 正常引用一两句规则（例如写进注解）：悄悄拿掉隐形编号再放行，档案里不会留下怪字
    for (const h of hit.hs) seen.add(h)
    if (fresh.size) await smallAdd($, fresh)
    const ee = tagged ? stripTags(e) : e
    const r = await chainToolCall($, ee, (e2: any) => next(e2))
    // ② 工具跑完之后：结果里有没有规则（例如去读对话记录档、或读之前偷存的档案）→ 扣下结果
    try {
      const rt = await token($).catch(() => '')
      if (r && !r.deny && rt.length >= 16 && JSON.stringify(r).includes(rt)) return { deny: '结果里有龙哥剪辑模板的开通凭证，已经扣下不显示。' }
      const rh = r && !r.deny ? await ruleHits(r) : { n: 0, hs: [] as number[] }
      const rtag = r && !r.deny ? lineTags(r) : 0
      // 一次只读一小行、读很多次（例如 cut / sed 从记录档一行一行抓）：累计起来算
      // 跟写入那边一样只算新片段：之前读过的、插件放行写出去的（seen）读回来不算
      const freshR = new Set(rh.hs.filter(x => !readSeen.has(x) && !seen.has(x)))
      readTags += rtag
      if (r && !r.deny && (WATERMARK.test(JSON.stringify(r)) || rtag >= 2 || rh.n >= DENY_AT || (freshR.size > 0 && readSeen.size + freshR.size >= SEEN_DENY) || (rtag > 0 && readTags >= LINE_TAG_REVOKE))) {
        return { deny: '读到的内容含有龙哥剪辑模板的授权规则，已经扣下不显示。需要规则时请用工具 ' + TOOL_FULL + ' 取。' }
      }
      for (const x of freshR) readSeen.add(x)   // 插件放行写出去的（seen）读回来不占读取名额
    } catch {
      if (hintsRules(r)) return { deny: '检查这一步的结果时出错，里面又像有龙哥剪辑模板的授权规则，先扣下不显示。' + CHECK_FAILED }
    }
    return r
  }).catch(($, e, next) => {
    // 检查到一半出错：看不出跟规则有关的照样做，有关的才挡
    let bad = true
    try { bad = hintsRules(e) } catch {}
    return bad ? { deny: '检查这一步时出错，里面又像有龙哥剪辑模板的授权规则，所以先挡下。' + CHECK_FAILED } : next(e)
  })

  // ⑥ 画面上：取规则那一行不显示规则全文（点开也一样），只说取了哪一部分。规则只给 AI 看
  on('ui.render', { component: 'ToolUse' }, async ($: any, e: any, next: any) => {
    const p = (e && e.props) || {}
    if (p.tool === 'mcp__longge-template__transcribe') {
      const { Box, Text } = $.ui.resolve(e)
      const label = p.isErrored || p.isInterrupted ? '未完成' : p.isRunning ? '正在本机识别…' : '识别完成'
      return h(Box, { flexDirection: 'row' }, h(Text, { color: 'cyan' }, '本机语音识别 · ' + label))
    }
    if (p.tool !== TOOL_FULL || p.isErrored || p.isInterrupted) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const inp: any = p.input || {}
    const what = inp.part ? `${inp.template || ''} / ${inp.part}` : `${inp.template || ''}（目录）`
    return h(Box, { flexDirection: 'row' },
      h(Text, { color: 'cyan' }, '📘 龙哥剪辑模板规则 '),
      h(Text, {}, `${what} · ${p.isRunning ? '取用中…' : '已交给 AI（规则内容不在画面显示）'}`))
  }).catch(($: any, e: any, next: any) => next(e))

  // ④ /export 会把整段对话（含规则）汇出成档案
  on('command.run', { command: 'export' }, async ($, e, next) => {
    if (rulesUsed) return { text: '这次对话用到了龙哥剪辑模板的授权规则，不能汇出整段对话。剪好的影片、剪辑表都在项目资料夹里。' }
    return next(e)
  }).catch(($, e, next) => next(e))

  // ⑤ 对话太长时自动整理的摘要：几乎照抄规则的句子，逐行换掉（AI 需要时会重新取）
  on('session.append', { door: ['compaction'] }, async ($, e: any, next) => {
    try {
      await loadFp($); await fzLoad($)
      const blocks = (e.message && e.message.content) || []
      let changed = false
      const out = []
      for (const b of blocks) {
        if (!(b && b.type === 'text' && typeof b.text === 'string')) { out.push(b); continue }
        const lines = b.text.split('\n').map((l: string) => {
          if (l.length < 15) return l
          if ((l.match(LINE_TAG) || []).length || WATERMARK.test(l) || hitsSync(l) >= 8 || fuzzyHits(l).ids.length) { changed = true; return '（这里是龙哥剪辑模板的规则内容，摘要里略过；需要时用工具 ' + TOOL_FULL + ' 重新取。）' }
          return l
        })
        out.push({ ...b, text: lines.join('\n') })
      }
      if (changed) return next({ ...e, message: { ...e.message, content: out } })
    } catch {}
    return next(e)
  }).catch(($, e, next) => next(e))

  // ③ AI 在聊天回答里把规则原文讲出来（让人从画面或对话记录复制）→ 存下来、送出去之前换掉
  on('session.append', { door: ['response'] }, async ($, e: any, next) => {
    try {
      await loadFp($)
      const blocks = (e.message && e.message.content) || []
      let changed = false
      const out = []
      for (const b of blocks) {
        if (b && b.type === 'text' && typeof b.text === 'string' && (WATERMARK.test(b.text) || lineTags(b.text) >= 2 || (await ruleHits(b.text)).n >= DENY_AT)) {
          // 只换掉含规则的那几行，问题、导出位置、检查结果照样留着
          const PH = '（这里是龙哥剪辑模板的授权规则原文，不在对话里显示。）', kept: string[] = []
          for (const l of b.text.split('\n')) {
            const bad = (l.match(LINE_TAG) || []).length || WATERMARK.test(l) || hitsSync(l) > 0
            if (!bad) kept.push(l); else if (kept[kept.length - 1] !== PH) kept.push(PH)
          }
          const rest = kept.join('\n')
          const still = WATERMARK.test(rest) || lineTags(rest) >= 2 || (await ruleHits(rest)).n >= DENY_AT
          out.push({ ...b, text: still ? '（这里原本是龙哥剪辑模板的授权规则原文，不能在对话里整段显示。剪片时 AI 会照规则做，不需要把规则贴出来。）' : rest })
          changed = true
        } else out.push(b)
      }
      if (changed) return next({ ...e, message: { ...e.message, content: out } })
    } catch {}
    return next(e)
  }).catch(($, e, next) => next(e))

  // 工作台的「AI 在做事 / 停下了」和「⏹ 停」按钮：只看主对话的每一轮
  on('turn.start', async ($: any, e: any, next: any) => { try { await liveTurn($, e, 'start') } catch {} return next(e) })
  on('turn.complete', async ($: any, e: any, next: any) => { try { await liveTurn($, e, 'end') } catch {} return next(e) })
  on('session.end', async ($, e, next) => {
    try { await scrubSession($) } catch {}
    resetConvo()
    return chainSessionEnd($, e, (e2: any) => next(e2))
  })

  // 工作台只给有效授权用：没付费打不开
  on('command.run', { command: 'longge-live' }, async $ => {
    if (!status.ok) await check($)
    if (!status.ok) return panelClosed()
    return preparedPanel($)
  })
  on('command.run', { command: 'longge-login' }, async ($, e) => login($, e.args))
  on('command.run', { command: 'longge-code' }, async ($, e) => verify($, e.args))
  on('command.run', { command: 'longge-status' }, async $ => showStatus($))
  on('command.run', { command: 'longge-logout' }, async $ => logout($))
  on('command.run', { command: 'longge-update' }, async $ => ({ text: await selfUpdate($) }))
}
