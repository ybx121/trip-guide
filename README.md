# Trip Guide · 旅行指南

**本分支**　[codex/offline-connectivity · 源码 v0.6.0](https://github.com/ybx121/trip-guide/tree/codex/offline-connectivity) · [对应的 Pages 构建清单 v0.6.0](https://8360bb2e.trip-guide-test-ybx121.pages.dev/trip-guide/offline-resources.json)

- **[正式版 v0.7.0 · main](https://ybx121.github.io/trip-guide/)**
- **[Pages 同步测试版 v0.8.0-beta.9 · codex/offline-connectivity](https://trip-guide-test-ybx121.pages.dev/trip-guide/)** · 电脑和 iPad 共用此入口，当前部署来自 [codex/test-synthetic-ledger · v0.8.0-beta.9](https://github.com/ybx121/trip-guide/tree/codex/test-synthetic-ledger)
- [原静态测试版 v0.6.0 · Workers](https://trip-guide-web-test.ybx121.workers.dev/trip-guide/) · 保留原安装和资料，供网络对照

上方链接打开当前部署，切换 Git 分支不会切换网站版本。以下说明保留本分支开发时的功能范围。

此前在 iPad Safari 和 Windows Edge 验收的是 Pages v0.6.0 离线修复版。看到「测试环境 · 仅用合成资料」和「基础阅读已就绪」后，另装测试版，从新图标打开并下载济州岛离线包。旧图标仍指向原站，两个测试域名的数据各自保存。详见[本轮入口与安装步骤](docs/manual-acceptance-checklist.md#static-test-site)和[离线修复后续测试方案 v0.1.0](fix/trip-guide-offline-test-plan-v0.1.0.md)。

在同一应用中阅读多份旅行攻略，离线勾选清单、记账、计算 AA 分账并导出 A4 PDF。当前工作区已完成 [v0.6.0 第二阶段本地身份验证开发](docs/releases/v0.6.0-auth-phase-2-local.md)。

[跨设备同步设计方案 v0.3.0](design/trip-guide-sync-design-v0.3.0.md) 记录了本地开发成果、[Cloudflare Workers Static Assets 测试前端方案](design/trip-guide-sync-design-v0.3.0.md#test-frontend)和[历次设计版本](design/trip-guide-sync-design-v0.3.0.md#record)。该分支的 v0.6.0 未开放自动同步。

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

## 独立测试站与 Worker 本地验证

使用 Node.js 22.19 或更新版本及 Playwright Chromium、WebKit。运行 `npm run test:phase2` 可检查正式构建、两种测试构建、Workers 入口和 D1 本地持久化。测试只用合成资料和本地 GitHub 替身，无需云端凭据。

`npm run build:web-test` 生成关闭登录的 Workers 静态测试包。`npm run build:web-test:auth` 单独生成身份联调候选包。两个包都要求固定测试来源。Pages 使用[独立候选构建](docs/manual-acceptance-checklist.md#offline-connectivity)。本机身份验证演示使用上方回环预览。详见[构建和复测记录](docs/releases/v0.6.0-auth-phase-2-local.md#verification)。

## 本机资料升级

在原浏览器或原主屏幕安装实例打开旅行，v0.5.0 会读取旧账本和清单，把已确认的旧清单键转换为稳定事项 ID。旧数据源保留供核对。迁移遇到读取错误时可重试，早先写入的清单如果无法匹配，会显示在旅行「设置 → 待核对资料」。请在原设备核对笔数、金额和勾选状态，并保留原备份。

清单与账本修改在本机事务提交后生效，旅行设置显示待上传条数。该分支的 v0.6.0 未开放自动同步。旧的私人手写保留在原设备，v0.5.0 暂停手写功能。

## 离线安装

线上 HTTPS 或本机生产预览支持离线功能。本机可运行 `npm run build` 与 `npm run preview`，再打开预览地址。

首页显示「基础阅读已就绪」后，可断网打开应用和文字章节。在 iPad 或 iPhone 的 Safari 分享菜单选择「添加到主屏幕」，从主屏幕打开旅行指南，再点旅行卡片上的「下载离线包」。「✓ 已离线」表示图片、阅读字体与本机 PDF 程序均已保存。若提示缺项，联网后可以续传。首页「设置 → 离线与存储」可查看接管进度、复查和复制诊断。iOS 的清单、记账和导入可从主屏幕应用使用。图片请放入旅行的 `images/`，并在 Markdown 里用相对路径引用。在线地图和远程图片需要联网。

正式站的标准 PDF 可以在导出面板下载。下载离线包时勾选「包含标准 PDF」，可一并保存目录和文件。目录暂不可用时可先下载普通包。静态测试站提供本机生成 PDF 的功能。

下载后，旅行卡片会在「移除」旁显示该离线包的资源大小，供清理前参考。首页的「封面照片来源」可查看原图和许可。

### 离线复测与候选入口

构建并生成标准 PDF 后，运行 `npm run test:offline:browser`，用 Chromium 和 WebKit 复测慢请求、断网重开、缓存缺项、标准 PDF 分段与本机 PDF。各构建的 `offline-resources.json` 记录构建标识、核心文件、字体、PDF 程序和公开图片的大小与摘要。

`npm run check:connectivity` 从当前网络取样两处线上入口。也可在 `--` 后传入任意数量的 HTTPS `/trip-guide/` 地址。输出包含解析、连接、证书协商、首字节、状态、类型、体积及摘要。测试国内外直连时，各自在当地网络运行并记录设备与时区。

`npm run check:connectivity -- --make-probe` 从正式构建生成公开静态样本，输出到 `.local-build/network-probe`。候选站取得固定 HTTPS 来源后，用 `npm run build:web-test -- --candidate-origin https://你的候选站点` 生成独立静态包，输出到 `.local-build/web-test-candidate`。以输出目录为托管根目录，验证 `/trip-guide/` 下的页面、资源类型与 404。候选包只在指定来源启动，使用合成资料。访问与旧资料迁移的放行条件见[离线修复与国内外访问方案](fix/trip-guide-offline-and-connectivity-plan-v0.1.0.md#acceptance)。

## 账本、AA 分账与 PDF

- 打开旅行末尾的「账本」，用「＋ 记一笔」录入支出。使用当地货币时，先在「账本 → 设置」填写折算 CNY 的汇率。每笔支出会保存当时的汇率。可在同一设置页开启「始终在日程显示『记一笔』」。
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

- v0.6.0 · [第二阶段测试站和持久化认证](docs/releases/v0.6.0-auth-phase-2-local.md) · [第一阶段本地身份验证](docs/releases/v0.6.0-auth-local.md)
- [v0.5.0 · 本地存储升级](docs/releases/v0.5.0-local.md)
- [v0.4.0 · P3 账本、AA 分账与 PDF](docs/releases/v0.4.0-p3.md)
- [v0.3.0 · P2 离线与部署](docs/releases/v0.3.0-p2.md)
- [v0.2.0 · P1 Apple Pencil 手写](docs/releases/v0.2.0-p1.md)
- [v0.1.0 · P0 骨架与模板](docs/releases/v0.1.0-p0.md)
