# API VibeCoding 人民币费用显示（油猴脚本）

[apiclaude.cc](https://apiclaude.cc) 中转站的油猴脚本：把页面上的 **USD 价格/余额/用量一键换算成真实人民币费用**，免去手动「官方价 × 分组倍率 ÷ 汇率」的心算。

## 换算规则

- 充值：**1 CNY = 12.00 USD**（余额以 USD 计，可在面板里改）
- 海外模型（Claude/OpenAI/Gemini/Grok）：`官方 USD 价 × 分组倍率 ÷ 12 = 真实人民币`
- 国产模型（已标 ¥）：`官方 CNY 价 × 分组倍率 = 真实人民币`
- 图片/视频模型自动使用分组的独立倍率（image/video multiplier）
- 分组倍率、用户自定义倍率全部从站点接口实时读取

## 功能

| 页面 | 效果 |
|---|---|
| `/available-channels` 可用模型 | 模型 chip 直接挂 `≈¥` 徽标；悬停 tooltip 每行价格（输入/输出/缓存/阶梯价）都追加 `≈¥`；底部「实际费用」列出该平台**全部分组**的费用（×1 / ×2.8 / ×18 …），**点击某行即切换分组**，所有标注实时重算 |
| `/model-plaza` 模型广场 | 每张模型卡的价格标注 `≈¥`，底部同样有可点击的多分组「实际费用」汇总 |
| `/dashboard` 仪表盘 | 余额、消费金额追加 `≈¥` |
| `/usage` `/key-usage` | 用量明细、费用列追加 `≈¥` |
| `/keys` 密钥管理 | 密钥卡的配额/已用/今日/总计追加 `≈¥` |

右下角悬浮 **¥** 按钮可配置：汇率（1 CNY = ? USD）、每个平台使用的分组、启用/停用标注。

## 安装

1. 浏览器安装 [Tampermonkey（油猴）](https://www.tampermonkey.net/)
2. 点击安装：**[apiclaude-cny.user.js](https://raw.githubusercontent.com/chasezhang1999/apiclaude-cny-userscript/main/apiclaude-cny.user.js)**
3. 刷新 apiclaude.cc 任意页面生效

之后脚本更新会自动通过 `@updateURL` 检查（Tampermonkey 默认每天检查一次，也可以在脚本页手动「检查更新」）。

## 截图

![模型广场](assets/cny_plaza.png)

![可用模型 tooltip](assets/cny_channels_tooltip.png)

![密钥页](assets/cny_keys.png)

![仪表盘](assets/cny_dashboard.png)

## 说明

- 脚本不包含任何账号凭据：token 运行时从页面 `localStorage` 读取，仅用于拉取分组/价格接口。
- 汇率和分组倍率来自站点接口，若站点改版导致标注失效，欢迎提 [Issue](https://github.com/chasezhang1999/apiclaude-cny-userscript/issues)。

## License

MIT
