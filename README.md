# 龙哥剪辑模板（授权版）

这个 Claude Code 插件让你在剪片时使用龙哥的剪辑模板和剪辑规则。目前提供「问答系列口播（中文 / 马来文 / 英文）」模板，适合一问一答的系列口播，例如贷款、保险、法律问答。

## 安装
在 Claude Code 里输入（终端机版本）：

```
/plugin install longge-template --marketplace ewenlong020403-cpu/longge-template
```

问你要不要加入 marketplace 时打 `y`，范围选第一个（user）。

也可以在终端机直接打：

```bash
claude plugin install longge-template --marketplace ewenlong020403-cpu/longge-template
```

## 怎么开通
1. 先在龙哥的付款页订阅（每月）：https://longge-license.ewenlong020403.workers.dev ，付款时填你的 Gmail 和名字。
2. 在 Claude Code 里输入：`/longge-login 你的Gmail 你的名字`（跟付款时填的一样）。
3. 验证码会寄到你的 Gmail，输入：`/longge-code 验证码`。
4. 看到「✓ 开通成功」就可以跟 Claude 说：「用龙哥的问答模板帮我剪这支片」。

其他指令：`/longge-status` 查看授权和到期日；`/longge-logout` 从这台电脑登出。

## 需要知道
- 使用时要联网：每次开新对话和取用规则时，插件会向龙哥的授权站确认订阅。
- 授权站会记录：你的 Gmail、你输入的名字、这台电脑的编号和名称（用户名、系统）、使用时间和次数，只用来确认授权。
- 模板规则只在剪辑时取用，不会存进你的电脑；请不要储存或转发规则内容，每份内容都带有你的专属编号。
- 取消订阅、扣款失败或授权被停用后，模板就不能再使用；你已经剪好的影片不受影响。
