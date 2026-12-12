---
id: day-{{n}}
tab: D{{n}}
title: # 当日主题，例如：东线 · 日出与海岸
date: {{date}}
city: # 区域
cover:                             # optional ../images/d{{n}}-cover.jpg
---

::: summary {#d{{n}}-summary}
<!-- 路线：A → B → C；关键时间；当日注意事项 -->
:::

## 上午 {#d{{n}}-am}
::: spot {#d{{n}}-am-1 time="" place="" local="" addr="" map="" cost="" hours=""}
<!-- 介绍 / 亮点 / 注意事项 -->
:::
::: transit {#d{{n}}-am-t1 mode=bus route="" from="" to="" dur="" price=""}
:::

## 下午 {#d{{n}}-pm}
::: spot {#d{{n}}-pm-1 time="" place="" local="" addr="" map=""}
:::
::: transit {#d{{n}}-pm-t1 mode=taxi dur="" price=""}
:::

## 晚上 {#d{{n}}-eve}
::: food {#d{{n}}-dinner place="" local="" addr="" map="" price=""}
:::

## 住宿 {#d{{n}}-stay-h}
::: stay {#d{{n}}-stay place="" local="" addr=""}
:::

## 当日预算 {#d{{n}}-budget-h}
::: budget {#d{{n}}-budget day=day-{{n}}}
:::

::: notes {#d{{n}}-notes lines=8}
:::
