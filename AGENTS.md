# dsh-plan-md 项目指令

## 最高优先级前置阅读

每次开始任何任务前，必须先阅读：

docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md

该设计稿是当前重构的最高优先级依据。若与旧 README / ARCHITECTURE / CHANGELOG 冲突，以设计稿为准；旧文档描述的是 dsh-agent-md 历史状态。

## 工作约定

- 始终使用简体中文回复用户（代码、命令、专有名词除外）。
- 先讨论和设计确认，再实现；不要重做已完成工作。
- 原子小 commit；每版 tag + npm publish；GitHub Release 只发里程碑。
- git 推送遇 502 重试，并核对远端与本地一致。
- 修改设计稿后需自审，并提示用户评审。
