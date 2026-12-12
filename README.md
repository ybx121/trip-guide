# Trip Guide · 旅行指南

**[打开旅行指南（正式站点）](https://ybx121.github.io/trip-guide/)**

在同一应用中阅读多份旅行攻略。济州岛包含五天的空白攻略模板，支持 Apple Pencil 手写、本机账本、AA 分账和 A4 PDF 导出。

## 本地预览

需要 Node.js 20.19 或更新版本。首次生成字体时还需 Python 3.10 或更新版本（含 `venv`），以及能访问 GitHub 和 PyPI 的网络。后续构建复用本地缓存。

```bash
npm ci
npm run dev -- --host
```

让 iPad 和开发电脑连接同一个局域网，在 Safari 打开终端输出的 `Network` 地址。选中济州岛，点击顶部「⬇︎ PDF」选择范围，生成预览后点「打印 / 存为 PDF」。也可以从 Safari 的分享菜单添加到主屏幕，再从主屏幕打开并重复打印测试。

## Apple Pencil 手写

首页「设置 → Apple Pencil 手写」可开启或暂停手写功能。开关默认关闭，保存在当前浏览器。关闭时已有笔迹仍保存在本机，重新开启后可继续查看和书写。

开启后，在 iPad 打开任意济州岛章节，点右上角「✍️」进入手写模式。用 Apple Pencil 在纸面或页边书写，用手指滚动。工具栏可切换笔、荧光笔和橡皮，也可撤销、重做，或拖动手柄调整停靠位置。

点右上角「⋯」可导出或导入整趟旅行的手写备份、切换笔迹显示、清空当前章节，或处理失去锚点的笔迹。浏览器、网站地址和主屏幕应用可能各自保存数据，换设备或换访问方式时可通过备份转移。

## 离线安装

线上 HTTPS 或本机生产预览支持离线功能。本机可运行 `npm run build` 与 `npm run preview`，再打开预览地址。

在 iPad 或 iPhone 的 Safari 分享菜单选择「添加到主屏幕」，从主屏幕打开旅行指南，再点旅行卡片上的「下载离线包」。看到「✓ 已离线」后即可断网打开攻略。iOS 的正式版本应从主屏幕打开后再书写、导入或修改笔迹。图片请放入旅行的 `images/`，并在 Markdown 里用相对路径引用。在线地图和远程图片需要联网。

发布版本的标准 PDF 可以在导出面板下载。下载离线包时勾选「包含标准 PDF」，即可一并保存。

下载后，旅行卡片会在「移除」旁显示该离线包的资源大小，供清理前参考。首页的「封面照片来源」可查看原图和许可。

## 账本、AA 分账与 PDF

- 打开旅行末尾的「账本」，用「＋ 记一笔」录入支出。使用当地货币时，先在「账本 → 设置」填写折算 CNY 的汇率。每笔支出会保存当时的汇率。可在同一设置页开启「始终在日程显示『记一笔』」。
- 在「账本 → 设置」启用「多人分账（AA）」并添加成员。记账时可选付款人和参与人，转账后可在「AA 结算」标记已结清。关闭 AA 后会保留成员及历史记录。
- 账本保存在当前设备。通过 JSON 合并不同设备的账本，或用「全部备份」迁移账本、笔迹和清单。iPad 或 iPhone 的正式版本从主屏幕打开后可记账和导入。
- 本机 PDF 可导出完整攻略、当前章节或自选章节。打开手写功能后可勾选笔迹，也可加入预算和 AA 附录。标准版采用旅行默认字体，只使用公开攻略内容与已发布的笔迹。

本地生成标准 PDF 需要安装 Playwright Chromium 和 Poppler（macOS 可用 `brew install poppler`）。构建后运行 `npm run pdf`，文件和清单会写入 `dist/`。

```bash
npx playwright install chromium
npm run build
npm run pdf
npm run preview
```

## GitHub Pages 部署

在仓库的「Settings → Pages → Build and deployment」中将发布来源设为「GitHub Actions」。推送到 `main` 后，部署工作流执行提交检查、内容检查、测试和构建，生成 A4 标准 PDF，再发布 `dist/` 到 `/trip-guide/`。也可在 Actions 中手动运行该工作流。 [部署工作流](.github/workflows/deploy.yml) · [GitHub Pages 配置说明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

`annotations/` 内的每个改动均须使用 `ink:` 提交前缀，首次纳入该目录的 README 也适用。构建只发布当前 Git 提交中与已知旅行对应的 `annotations/<旅行标识>/ink.json`。已发布的笔迹可公开访问。

## 内容维护

- 用 `npm run new` 创建旅行、日程或其他章节。
- 用 `npm run check -- --fix` 补齐块 ID，用 `npm run check` 检查内容。
- 用 `npm run check:annotations` 检查笔迹提交，用 `npm test` 运行测试，用 `npm run build` 构建。
- 组件格式、地图和预算写法见 [内容语法](docs/content-syntax.md)。

## 版本记录

- [v0.4.0 · P3 账本、AA 分账与 PDF](docs/releases/v0.4.0-p3.md)
- [v0.3.0 · P2 离线与部署](docs/releases/v0.3.0-p2.md)
- [v0.2.0 · P1 Apple Pencil 手写](docs/releases/v0.2.0-p1.md)
- [v0.1.0 · P0 骨架与模板](docs/releases/v0.1.0-p0.md)
