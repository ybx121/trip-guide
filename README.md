# Trip Guide · 旅行指南

**本分支**　[codex/test-synthetic-ledger · 本地发布 v0.8.0-beta.10](docs/releases/v0.8.0-beta.10-history.md#deployment) · [对应的 Pages 构建清单 v0.8.0-beta.10](https://3842ab64.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json)

- **[正式版 v0.7.0 · main](https://ybx121.github.io/trip-guide/)**
- **[Pages 同步测试版 v0.8.0-beta.10 · codex/offline-connectivity](https://trip-guide-test-ybx121.pages.dev/trip-guide/)** · 电脑和 iPad 共用此入口，当前部署来自 [codex/test-synthetic-ledger · 本地 v0.8.0-beta.10](docs/releases/v0.8.0-beta.10-history.md#deployment)
- [原静态测试版 v0.6.0 · Workers](https://trip-guide-web-test.ybx121.workers.dev/trip-guide/) · 保留原安装和资料，供网络对照
- [测试 Worker v0.8.0-beta.10 · 认证、清单与合成账本](docs/releases/v0.8.0-beta.10-history.md#deployment) · Cloudflare 版本 `624a4438`，沿用测试密钥及 D1 `trip-guide-data-test`。真实账本与备份恢复未接入

本轮从「首页 → 设置 → 个人同步 → 打开合成历史账本」进入，按[双设备验收步骤](docs/manual-acceptance-checklist.md#test-history)操作。上一轮「打开合成账本」仍单独保留。

在同一应用中阅读多份旅行攻略，离线勾选清单、记账、计算 AA 分账并导出 A4 PDF。

**已有安装**　用原来的正式版图标联网打开，看到「点击更新」后点一下。若行程提示「需补充资源」，点「重试缺失项」，等到「✓ 已离线」后再断网。正式站与测试站的资料分别保存在各自的设备和浏览器中。

[跨设备同步设计方案 v0.3.0](design/trip-guide-sync-design-v0.3.0.md) 记录了本地开发成果和[原测试前端方案](design/trip-guide-sync-design-v0.3.0.md#test-frontend)。当前测试入口已固定为 Pages，详见[真实登录验收 v0.8.0-beta.5](docs/manual-acceptance-checklist.md#test-device-sessions)和[旅行清单联调记录 v0.8.0-beta.7](docs/releases/v0.8.0-beta.7-trip-checklists.md)。正式版继续使用 GitHub Pages，等跨设备同步和备份恢复均验证通过后再迁移到 Cloudflare。

**设计评审 · 2026-12-18**　[跨设备同步设计 v0.4.0 · 账本专题](design/trip-guide-sync-design-v0.4.0.md) 补充金额精度、重复记账、编辑冲突、删除和 AA 结清的处理规则与验收用例。设计版本独立于应用版本，测试站仅开启预设合成账本同步。

<a id="branch-versions"></a>

## 分支与版本

在线入口按实际部署标注版本，源码分支按该分支的版本标注。测试 Pages 直接上传构建，沿用同一个发布分支名。真机验收请用页首的在线入口。历史记录中标为「当时」的版本只说明验收时的状态，固定域名始终打开当前部署。

| 分支与版本 | 链接指向 | 说明 |
|---|---|---|
| [main · v0.7.0](https://github.com/ybx121/trip-guide/tree/main) | GitHub 源码 | 正式版 |
| [codex/test-synthetic-ledger · v0.8.0-beta.9](https://github.com/ybx121/trip-guide/tree/codex/test-synthetic-ledger) | GitHub 源码 | 本地测试部署见 [v0.8.0-beta.10](docs/releases/v0.8.0-beta.10-history.md)。 [合成账本联调 v0.8.0-beta.9](docs/releases/v0.8.0-beta.9-synthetic-ledger-pages.md)。[v0.8.0-beta.8](docs/releases/v0.8.0-beta.8-synthetic-ledger.md) 仅更新了 Worker 和 D1 |
| [codex/test-trip-checklists · v0.8.0-beta.7](https://github.com/ybx121/trip-guide/tree/codex/test-trip-checklists) | GitHub 源码 | 旅行清单 |
| [codex/test-checklist-sync · v0.8.0-beta.6](https://github.com/ybx121/trip-guide/tree/codex/test-checklist-sync) | GitHub 源码 | 合成清单 |
| [codex/test-github-login · v0.8.0-beta.5](docs/releases/v0.8.0-beta.5-github-callback.md) | 本地分支的发布记录 | 回调修复，沿用 [Worker v0.8.0-beta.4](docs/releases/v0.8.0-beta.4-github-login.md) |
| [codex/test-pages-oauth · v0.8.0-beta.3](https://github.com/ybx121/trip-guide/tree/codex/test-pages-oauth) | GitHub 源码 | 测试 Pages 认证转发 |
| [codex/test-auth-d1 · Worker v0.8.0-beta.2](docs/releases/v0.8.0-beta.2-auth-d1.md) | 本地分支的发布记录 | 绑定测试 D1，前端沿用 v0.8.0-beta.1 |
| [codex/pages-auth-link · v0.8.0-beta.1](docs/releases/v0.8.0-beta.1-pages-auth.md) | 本地分支的发布记录 | 测试 Pages 与独立 Worker 连通 |
| [codex/expense-keypad · v0.7.0](https://github.com/ybx121/trip-guide/tree/codex/expense-keypad) | GitHub 源码 | 金额键盘，含 [v0.7.0-beta.1 测试提交](https://github.com/ybx121/trip-guide/commit/f9b2a9d) |
| [codex/offline-connectivity · v0.6.0](https://github.com/ybx121/trip-guide/tree/codex/offline-connectivity) | GitHub 源码 | [离线修复构建 v0.6.0](https://8360bb2e.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json)。同名的 [Pages 测试入口 v0.8.0-beta.10](https://trip-guide-test-ybx121.pages.dev/trip-guide/) 使用独立上传的构建 |

## 本地预览

需要 Node.js 20.19 或更新版本。首次生成字体时还需 Python 3.10 或更新版本（含 `venv`），以及能访问 GitHub 和 PyPI 的网络。后续构建复用本地缓存。

```bash
npm ci
npm run dev -- --host
```

让 iPad 和开发电脑连接同一个局域网，在 Safari 打开终端输出的 `Network` 地址。选中济州岛，点击顶部「⬇︎ PDF」选择范围，生成预览后点「打印 / 存为 PDF」。也可以从 Safari 的分享菜单添加到主屏幕，再从主屏幕打开并重复打印测试。

## 本机模拟身份验证

运行 `npm run dev:auth`，打开 [本机模拟预览](http://127.0.0.1:5174/)，进入「首页 → 设置 → 个人同步」。可模拟本人授权、其他账号、取消和配对码登录，也可用独立浏览器配置创建第二台合成设备，验证撤销授权。

模拟预览使用隔离的浏览器存储及进程内会话，适合用合成资料测试。普通预览沿用 v0.5.0 的本机账本、清单和队列。结束模拟服务后可运行 `npm run test:auth:browser`，由测试临时启动回环预览并用 Chromium 和 WebKit 验证授权流程。

## 账本同步本地验证

装好项目依赖和 Playwright 的 Chromium、WebKit 后运行 `npm run test:ledger:local`，可复测[账本设计的前三个阶段](design/trip-guide-sync-design-v0.4.0.md#acceptance)及[首次合并](design/trip-guide-sync-design-v0.3.0.md#cloud-migration)。只用合成数据、临时浏览器配置和本地 D1 模拟器，无需登录、启动站点或配置云端凭据。旅行页的本机账本不参与这组测试。

- [金额与历史兼容测试](tests/ledger-amount.test.ts)核对格式 1、2 的人民币、韩元、日元、逐笔舍入、历史汇率、成员余额和结清中间值。未知币种或不能无损转换的金额会暂停处理。
- [双设备重放测试](tests/ledger-replay.test.ts)使用[本地模拟端](scripts/support/ledger-lab.ts)和两个独立设备库。覆盖回执丢失后重发 10 次、写入中断、同一预付项目重复转记和删除后的旧编辑。发生分歧时保留待核对操作及其后续修改。
- [第三阶段并发测试](tests/ledger-concurrency.test.ts)交换两端提交顺序，核对独立字段合并、金额和分摊冲突、删除与编辑、冲突解决、重复结清与撤销、过期建议、平账后补传及事务回滚。只运行这一组可用 `npm test -- tests/ledger-concurrency.test.ts`。
- [浏览器验证](scripts/test-ledger-browser.ts)在每个引擎中重启四次，通过 IndexedDB 核对离线队列、回执丢失、删除冲突、另建新记录、并发结清与撤销、旧建议重放及历史副本重复导入。浏览器页面由测试脚本在本地提供，未验证 iPad 真机或线上网络。

**第四阶段第三步 · 2026-12-19 · 本地验证**　[两份合成历史副本](src/sync/ledger/history-samples.ts)分别含 20 笔格式 1 支出和 10 笔格式 2 支出。先[预览并确认成员对应关系](src/sync/ledger/historical.ts)，再核对金额和记录。相同 ID 且内容一致的 3 笔支出和 1 笔结清各保留一次。两笔不同 ID 的 0.10 日元消费分别舍入到人民币 1 分，提示疑似重复，两笔都保留。

| [首次合并验收](tests/ledger-historical.test.ts) | 预期与实测 |
|---|---|
| 原币支出 | 人民币 39.29 元、韩元 51,111.05、日元 12,111.26 |
| 逐笔按历史汇率折算 | 27 笔合计 898.64 元。乙转给我的 1.00 元结清单列 |
| AA 净余额 | 我应收 848.76 元，乙应付 400.13 元，丙应付 448.63 元。调换导入顺序结果相同 |
| 再次提交 | 丢失回执后重发 10 次、换来源重复导入，均仍为版本 2。后续删除不会被旧副本恢复 |

同名异 ID 须明确映射或选择保留为不同成员。已有账本沿用当前默认汇率和 AA 开关，保留原有归档及删除信息。金额、汇率、结清或删除发生冲突时整批暂停，原始副本和确认账本均不改动。版本变化须重新预览。

[本地 D1 验证](scripts/test-ledger-history-d1.ts)只在临时库的独立表里模拟回执写入失败、事务回滚和重启复查。未新增线上接口、数据库迁移或导入入口。该阶段测试站当时仍为 v0.8.0-beta.9。

**第三阶段 · 2026-12-18**　[并发合并](src/sync/ledger/merge.ts)比较共同原值和两端修改。候选记录不参与合计。保留已删除记录的修改时须另建新 ID。模拟设备在联网且本机无待上传时才能提交[冲突选择、结清或撤销](src/sync/ledger/decisions.ts)。结清和撤销还要求 AA 开启、没有未决冲突，提交时再次核对账本版本。同一建议只可使用一次，撤销后再次结清须重新确认新建议。合成旧账的历史转账只参与计算，撤销仅覆盖实验中新确认的结清。

已平账的样例中，甲先替乙支付 2.00 元，乙转给甲 2.00 元后所有余额为零。补传乙替丙垫付的 0.75 元后，原转账保留，旅行支出为 2.75 元，只需丙向乙支付 0.75 元。本地模拟端不能获知另一台设备尚未上传的消费。真实账本及备份恢复仍未接入。

## 独立测试站与 Worker 验证

**账本第四阶段第四步**　[测试前端与 Worker v0.8.0-beta.10](docs/releases/v0.8.0-beta.10-history.md)使用单独的历史副本表。请查看[电脑与 iPad 验收进度](docs/manual-acceptance-checklist.md#test-history)。

**账本第四阶段第二步**　[测试前端与 Worker v0.8.0-beta.9](docs/releases/v0.8.0-beta.9-synthetic-ledger-pages.md)已通过[电脑与 iPad 的七项合成账本验收](docs/manual-acceptance-checklist.md#test-synthetic-ledgers)，覆盖双向同步、离线重开补传、两类冲突、模拟 AA 结清与撤销及旅行隔离。当时济州岛版本 10、日本版本 1。真实账本和备份恢复仍未接入。

**账本第四阶段第一步**　[测试 D1 与 Worker 验收 v0.8.0-beta.8](docs/releases/v0.8.0-beta.8-synthetic-ledger.md#verify)已通过。运行 `npm run check:test-ledger` 可只读复查两趟合成账本。仅使用 Cloudflare 私有验收绑定，登录设备分区独立，未开放真实账本和备份恢复。

使用 Node.js 22.19 或更新版本及 Playwright Chromium、WebKit。运行 `npm run test:phase2` 可检查正式构建、两种测试构建、Workers 入口和 D1 本地持久化，最后用两个独立浏览器验证双向同步、离线补传、冲突处理和回执丢失重试。测试只用合成资料和本地 GitHub 替身，无需云端凭据。

在[测试站 · v0.8.0-beta.10](https://trip-guide-test-ybx121.pages.dev/trip-guide/)的「首页 → 设置 → 个人同步」选「使用 GitHub 登录」。只认可本人账号。iPad 可用「使用配对码登录」。旧测试版先联网点「点击更新」。首页设置中的[四项合成清单](docs/manual-acceptance-checklist.md#test-checklist-sync)继续独立运行。

从首页进入[济州岛行前准备 · v0.8.0-beta.10](https://trip-guide-test-ybx121.pages.dev/trip-guide/#/jeju/prep)或[日本计划页 · v0.8.0-beta.10](https://trip-guide-test-ybx121.pages.dev/trip-guide/#/japan)。先核对「仅本机 · 已操作」数量，确认都是测试数据后，在每台设备上分别点「开启本次旅行清单同步」。首次使用等到显示「已同步」再断网。详见[操作步骤](docs/releases/v0.8.0-beta.7-trip-checklists.md#acceptance)及[真机验收进度](docs/manual-acceptance-checklist.md#test-trip-checklists)。

`npm run build:web-test:auth` 生成实际发布包 `.local-build/web-test-auth/`，与 [Pages Functions 配置](cloudflare/pages-test/wrangler.json)配套。`npm run build:web-test` 仍生成独立的关闭登录包 `.local-build/pages-test/`，用于回归对照。两者都不含 Worker 密钥。

[健康检查 · v0.8.0-beta.10](https://trip-guide-test-ybx121.pages.dev/health)只验证服务可达。`npm run check:test-link` 验证线上版本、来源限制、未登录拒绝、回调清理、测试清单与合成账本的接口边界，以及真实账本和备份路径关闭。已获 Cloudflare 测试资源访问权限时，`npm run check:test-d1` 只读验证迁移、表结构及环境标记。登录开放期间禁用 `--exercise` 写入演练。详见[验证及回退步骤](docs/releases/v0.8.0-beta.10-history.md#verify)。

## 本机资料升级

在原浏览器或原主屏幕安装实例打开旅行，v0.5.0 会读取旧账本和清单，把已确认的旧清单键转换为稳定事项 ID。旧数据源保留供核对。迁移遇到读取错误时可重试，早先写入的清单如果无法匹配，会显示在旅行「设置 → 待核对资料」。请在原设备核对笔数、金额和勾选状态，并保留原备份。

正式版各旅行的清单与账本仍只保存在本机。测试版在旅行「设置」中保留本机操作记录，清单待上传条数以本次旅行页面顶部为准。旧的私人手写保留在原设备，v0.5.0 暂停手写功能。

## 离线安装

线上 HTTPS 或本机生产预览支持离线功能。本机可运行 `npm run build` 与 `npm run preview`，再打开预览地址。

首页显示「基础阅读已就绪」后，可断网打开应用和文字章节。在 iPad 或 iPhone 的 Safari 分享菜单选择「添加到主屏幕」，从主屏幕打开旅行指南，再点旅行卡片上的「下载离线包」。「✓ 已离线」表示图片、阅读字体与本机 PDF 程序均已保存。若提示缺项，联网后可以续传。首页「设置 → 离线与存储」可查看接管进度、复查和复制诊断。iOS 的清单、记账和导入可从主屏幕应用使用。图片请放入旅行的 `images/`，并在 Markdown 里用相对路径引用。在线地图和远程图片需要联网。

正式站的标准 PDF 可以在导出面板下载。下载离线包时勾选「包含标准 PDF」，可一并保存目录和文件。目录暂不可用时可先下载普通包。静态测试站提供本机生成 PDF 的功能。

下载后，旅行卡片会在「移除」旁显示该离线包的资源大小，供清理前参考。首页的「封面照片来源」可查看原图和许可。

### 离线复测与候选入口

**键盘复测**　从 [Pages 测试版 · v0.8.0-beta.10](https://trip-guide-test-ybx121.pages.dev/trip-guide/) 打开「济州岛 → 账本 → ＋ 记一笔」。iPad 请先用 Safari [安装测试版](docs/manual-acceptance-checklist.md#static-test-site)，从测试版图标打开。快速连点五次 `1`，再按 `.`、`0`、`5`。应显示 `KRW 11,111.05`，页面保持原比例。填写测试汇率 `0.0052`，保存后重开「明细」，再点「编辑」核对小数。换到「日本」用 JPY 重复测试。测试站仅用虚构数据。

构建并生成标准 PDF 后，运行 `npm run test:offline:browser`，用 Chromium 和 WebKit 复测慢请求、断网重开、缓存缺项、标准 PDF 分段与本机 PDF。各构建的 `offline-resources.json` 记录构建标识、核心文件、字体、PDF 程序和公开图片的大小与摘要。

`npm run check:connectivity` 从当前网络取样两处线上入口。也可在 `--` 后传入任意数量的 HTTPS `/trip-guide/` 地址。输出包含解析、连接、证书协商、首字节、状态、类型、体积及摘要。测试国内外直连时，各自在当地网络运行并记录设备与时区。

`npm run check:connectivity -- --make-probe` 从正式构建生成公开静态样本，输出到 `.local-build/network-probe`。候选站取得固定 HTTPS 来源后，用 `npm run build:web-test -- --candidate-origin https://你的候选站点` 生成独立静态包，输出到 `.local-build/web-test-candidate`。以输出目录为托管根目录，验证 `/trip-guide/` 下的页面、资源类型与 404。候选包只在指定来源启动，使用合成资料。访问与旧资料迁移的放行条件见[离线修复与国内外访问方案](fix/trip-guide-offline-and-connectivity-plan-v0.1.0.md#acceptance)。

## 账本、AA 分账与 PDF

- 打开旅行末尾的「账本」，用「＋ 记一笔」录入支出。使用当地货币时，先在「账本 → 设置」填写折算 CNY 的汇率。每笔支出会保存当时的汇率。可在同一设置页开启「始终在日程显示『记一笔』」。
- 韩元、日元支持最多两位小数。键盘左下角是小数点，下方保留 `000` 快捷键。原有整数账目保持原值。首次保存带非零小数的韩元或日元后，账本格式升级为 2。请先更新所有使用该账本的设备，旧版无法导入新格式备份。
- 在「账本 → 设置」启用「多人分账（AA）」并添加成员。记账时可选付款人和参与人，转账后可在「AA 结算」标记已结清。关闭 AA 后会保留成员及历史记录。
- 打开与「账本」并列的「设置」页签，可导出账本 JSON 和 CSV，或用「全部备份」导出账本、清单和待核对资料。导入时先查看差异，再确认合并。含笔迹的旧旅行 JSON 仍可导入，应用会提示跳过笔迹。
- 本机 PDF 可导出完整攻略、当前章节或自选章节，可加入预算和 AA 附录。标准版采用旅行默认字体及公开攻略内容。v0.5.0 生成的 PDF 跳过笔迹，旧版本已经发布或另存的 PDF 可能含历史公开笔迹。

本地生成标准 PDF 需要安装 Playwright Chromium 和 Poppler（macOS 可用 `brew install poppler`）。构建后运行 `npm run pdf`，文件和清单会写入 `dist/`。

```bash
npx playwright install chromium
npm run build
npm run pdf
npm run preview
```

## GitHub Pages 部署

在仓库的「Settings → Pages → Build and deployment」中将发布来源设为「GitHub Actions」。推送到 `main` 后，部署工作流执行提交检查、内容检查、测试和构建，生成 A4 标准 PDF，再发布 `dist/` 到 `/trip-guide/`。也可在 Actions 中手动运行该工作流。 [部署工作流](.github/workflows/deploy.yml) · [GitHub Pages 配置说明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

`annotations/` 保留历史笔迹资料，其既有提交规则继续适用。

## 内容维护

- 用 `npm run new` 创建旅行、日程或其他章节。
- 用 `npm run check -- --fix` 补齐块和清单事项 ID，用 `npm run check` 检查内容。
- 用 `npm run check:annotations` 检查笔迹提交，用 `npm test` 运行测试，用 `npm run build` 构建。构建后运行 `npm run test:browser`，使用 Playwright Chromium 和 WebKit 测试迁移、离线和备份流程。
- 组件格式、地图和预算写法见 [内容语法](docs/content-syntax.md)。

## 版本记录

- 2026-12-19 · [v0.8.0-beta.10 合成历史账本](docs/releases/v0.8.0-beta.10-history.md) · 测试 Pages 和 Worker 配套发布，测试 D1 新增迁移 0005。沿用之前的登录入口，联网点「点击更新」。[构建清单 · v0.8.0-beta.10](https://3842ab64.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `e0f4c59c3c900970`
- 2026-12-18 · [v0.8.0-beta.9 测试前端合成账本](docs/releases/v0.8.0-beta.9-synthetic-ledger-pages.md) · Pages 与 Worker 配套发布。原测试版联网点「点击更新」，沿用登录和测试 D1，无需迁移。[构建清单 · v0.8.0-beta.9](https://e17f23a2.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `ec338753be0f19ea`
- 2026-12-18 · [v0.8.0-beta.8 测试 Worker 合成账本](docs/releases/v0.8.0-beta.8-synthetic-ledger.md) · 测试 D1 迁移 0004，验证操作与回执原子写入、重复提交、持久化及跨旅行同 ID 隔离。前端继续使用 v0.8.0-beta.7。
- 2026-12-18 · [v0.8.0-beta.7 测试旅行清单](docs/releases/v0.8.0-beta.7-trip-checklists.md) · 济州岛 23 项和日本 2 项隔离测试，支持明确选择后合并历史状态、离线重启、补传与去重。账本和备份恢复未接入。[构建清单 · v0.8.0-beta.7](https://6ee3025f.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `df9bc170799d6f63`
- 2026-12-17 · [v0.8.0-beta.6 合成清单同步](docs/releases/v0.8.0-beta.6-checklist-sync.md) · 测试 Pages 和 Worker 支持四项清单双向同步、离线补传和冲突确认。原旅行、账本和云端备份未接入。[构建清单 · v0.8.0-beta.6](https://5146bb39.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `37ddd544d8812307`
- 2026-12-17 · [v0.8.0-beta.5 测试站回调修复](docs/releases/v0.8.0-beta.5-github-callback.md) · Pages 校验 GitHub 签发方。首台设备真实登录及刷新续期通过，沿用测试 Worker v0.8.0-beta.4，内容同步关闭。[构建清单 · v0.8.0-beta.5](https://bc71e2bb.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `33fd5ec0ccf74ded`
- 2026-12-17 · [v0.8.0-beta.4 真实 GitHub 登录验收](docs/releases/v0.8.0-beta.4-github-login.md) · 测试 Pages 与 Worker 仅开放本人登录和设备会话管理，内容同步关闭。[构建清单 · v0.8.0-beta.4](https://068849d2.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `f86142bffe7dd8cc`
- 2026-12-17 · [v0.8.0-beta.3 测试 Pages 认证转发](docs/releases/v0.8.0-beta.3-pages-oauth.md) · 测试 Worker 已部署两项密钥。Pages 接入认证、设备管理和回调路径，两个登录开关均关闭。[测试构建清单 · v0.8.0-beta.3](https://2b3e30b4.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `073d28f7375d0124`
- 2026-12-17 · [v0.8.0-beta.2 测试认证 Worker](docs/releases/v0.8.0-beta.2-auth-d1.md) · 独立 D1 已验证跨连接持久化、重放撤销与环境隔离。沿用 Pages v0.8.0-beta.1，登录关闭。
- 2026-12-17 · [v0.8.0-beta.1 测试链路](docs/releases/v0.8.0-beta.1-pages-auth.md) · Pages 可访问独立测试 Worker，登录和资料同步保持关闭。[测试构建清单 · v0.8.0-beta.1](https://5c6dd2a4.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `775b1c06a6167518`
- 2026-12-16 · [v0.7.0 正式版源码](https://github.com/ybx121/trip-guide/tree/v0.7.0) · 修复金额键盘快速连点放大，支持韩元、日元小数记账、换算、分账及导出。含这类小数的账本备份需要 v0.7.0 或更高正式版导入。[双端验收记录 · v0.7.0](https://github.com/ybx121/trip-guide/pull/2) · [正式站构建清单 · v0.7.0](https://ybx121.github.io/trip-guide/offline-resources.json)
- 2026-12-16 · [v0.7.0-beta.1 记账键盘测试版](https://github.com/ybx121/trip-guide/commit/f9b2a9d) · 限制金额键盘双击放大，支持韩元、日元小数录入、换算和导出。[Pages 构建清单 · v0.7.0-beta.1](https://8fdefaf7.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json) · `2a69da8ad12837ca`
- v0.6.0 · [第二阶段测试站和持久化认证](docs/releases/v0.6.0-auth-phase-2-local.md) · [第一阶段本地身份验证](docs/releases/v0.6.0-auth-local.md)
- [v0.5.0 · 本地存储升级](docs/releases/v0.5.0-local.md)
- [v0.4.0 · P3 账本、AA 分账与 PDF](docs/releases/v0.4.0-p3.md)
- [v0.3.0 · P2 离线与部署](docs/releases/v0.3.0-p2.md)
- [v0.2.0 · P1 Apple Pencil 手写](docs/releases/v0.2.0-p1.md)
- [v0.1.0 · P0 骨架与模板](docs/releases/v0.1.0-p0.md)
