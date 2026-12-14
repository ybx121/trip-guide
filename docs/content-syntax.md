# 旅行内容语法

## 文件和脚手架

```bash
npm run new -- trip <slug> <名称> --days <天数> --start <YYYY-MM-DD> --locale <语言> --currency <货币>
npm run new -- day <slug> <天数序号>
npm run new -- section <slug> <id> <标题>
```

使用小写 ASCII 短标识，例如 `jeju` 或 `food-list`。在 `content/<slug>/trip.yaml` 配置日期、地图、阅读字体和可选封面。默认按章节文件名排序，也可在 `sections` 列出优先显示的章节 ID。每章的 Markdown 头部需要 `id` 和 `tab`，可提供 `title`、`date`、`city`、`cover`。

只确定出行月份时，可设置 `plannedMonth: "2026-12"` 并省略 `dates` 与日程的 `date`。首页会显示「2026/12」和「计划中」。

## 块、链接和图片

```markdown
## 上午 {#d1-am}

[重点]{.c-blue .bold}。详情见[行前准备](00-prep.md#prep-docs)。
也可直接使用站内路由 [D1 上午](#/jeju/day-1#d1-am)。

![图片描述](../images/example.jpg)
```

每个二级标题、三级标题和组件使用旅行内唯一的块 ID。编辑内容时保留已有块 ID 和章节 ID。可用 `npm run check -- --fix` 补齐 Markdown 标题、组件的缺失 ID。若使用原生 HTML 的 `<h2>` 或 `<h3>`，请直接填写 `id` 属性。

图片建议存入该旅行的 `images/`。章节照片使用相对于 Markdown 的路径，旅行封面使用相对于 `trip.yaml` 的路径。栅格图片在构建时转换为 WebP，最大生成 800 和 1600 像素的两个档位，小图保留原宽。原生 Markdown 可用粗体、表格等，也支持原生 HTML。配色、字号、高亮和字体使用 `.c-*`、`.fs-*`、`.hl-*`、`.f-sans`、`.f-song`、`.f-kai`（或 `.f-hand`）。

## 组件

```markdown
::: spot {#d1-stop time="" place="" local="" addr="" map="" cost="" hours=""}
<!-- 在此填写说明 -->
:::
```

用引号包住带空格的属性值。模板中的空属性和只有 HTML 注释的占位内容会自动隐去，原有锚点仍可访问。组件和属性拼写错误会产生构建警告。嵌套组件时，外层围栏的冒号数量应多于内层。

| 组件 | 属性和内容 |
|---|---|
| `summary` | 可填 `route="甲 → 乙"`、`times`、`weather`、`day`。从当天预算自动读取金额，可写正文。 |
| `spot` | `time`、`place`、`local`、`addr`、`map`、`cost`、`hours`。当地名称、地址会进入司机卡片。 |
| `transit` | `mode` 为 `bus`、`taxi`、`walk`、`ferry` 或 `flight`。可填 `route`、`from`、`to`、`dur`、`price`。 |
| `food` | `place`、`local`、`addr`、`map`、`price`。 |
| `stay` | `place`、`local`、`addr`、`map`、`checkin`、`checkout`。 |
| `card` | 可填 `title`，使用 `collapsed` 生成默认折叠的详情区。 |
| `tip`、`warn`、`note` | 三种提示块。在围栏内填写正文。 |
| `gallery`、`columns` | 双列图片或内容。窄屏的文字双列会堆叠。 |
| `checklist` | 输入 `- [ ]` 或 `- [x]`，并给每个事项加稳定 ID。勾选状态保存在当前浏览器。 |
| `phrases` | 三列表格，按「中文、当地语、发音」排列。点击当地语可全屏显示。 |
| `budget` | 读取 `budget.yaml`，可用 `cat`、`day` 筛选。 |
| `notes` | `lines=8` 设置横线行数，范围 1–100。 |

地图使用 `trip.yaml` 中的 `maps`（`naver`、`kakao`、`google`、`apple`）。地点组件的 `map` 可填搜索词或完整的 HTTPS 链接。未填时依次使用地址、当地名称或中文名称。使用 `local` 和 `addr` 保存当地语言文字，页面会按旅行的 `locale` 标注语言。

## 清单事项 ID

```markdown
::: checklist {#prep-packing-list}
- [ ] 折叠伞 <!-- check:prep-check-umbrella -->
- [x] 转换插头 <!-- check:prep-check-adapter -->
:::
```

清单 ID 在整趟旅行内唯一。改名、移动或重排事项时，保留事项首行的 `<!-- check:… -->`。新增事项可用 `npm run check -- --fix` 补齐 ID。仅含注释的模板占位行会隐藏，可在填写实际内容后分配 ID。

`content/<slug>/checklist-aliases.json` 保存从旧版清单键到稳定 ID 的已核对映射。编辑当前文字时保留映射中的原始文字与次序。映射中的 ID 为历史事项保留，无法确认归属的旧键会留在应用的待核对资料中。

## 计划预算

在 `budget.yaml` 的 `items` 中填写明细，`amount` 使用该货币的主要单位。例如 1500 韩元填写 `1500`，15.50 元填写 `15.50`。各笔可覆写默认货币。日程引用采用 `day-1` 等章节 ID。分类可选 `transport`、`lodging`、`food`、`tickets`、`shopping`、`other`。

用 `trip.yaml` 的 `fx` 设定换算，例如 `KRW_CNY` 表示 1 韩元折合多少人民币。缺少所需汇率时，受影响的合计显示「—」。保留 `prepaid: true` 可在表格标记预付项目。

## 字体

「设置 → 阅读字体」分别设置正文与标题，也可沿用旅行默认配置。应用自托管思源宋体和霞鹜文楷的 WOFF2 子集。霞鹜文楷使用上游 Medium 作为粗字重。思源宋体派生字体的内部家族名为 Trip Guide Song。构建产物 `fonts/` 包含两份 SIL OFL 授权文本。

基础字符集使用《通用规范汉字表》一级字。 [教育部发布页](https://www.moe.gov.cn/jyb_xwfb/moe_2082/siju/yywzxxgls/ztzl_yywzgfbz/201306/t20130601_186002.html) · [字表文本](https://zh.wikisource.org/wiki/通用规范汉字表#一级字表)
