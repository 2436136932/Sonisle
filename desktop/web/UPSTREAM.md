# 网页层来源

repo: https://github.com/2436136932/Sonisle-web
commit: 00a835be4bdb83b2093422ba1cd0b0e35f51f3bf

这个目录原本是独立仓库 Sonisle-web，2026-12 并入主仓库 Sonisle。

## 为什么并入

1. **构建必须联网**：原先打包前要浅克隆上游，断网或 GitHub 不可达就打不出包。
2. **改动会互相覆盖**：本地克隆落后时，按文件上传会覆盖别人刚推的提交。
   这条是真实踩过的坑，`server.js` 与 `public/app.js` 曾被回退过。

并入后只有一个源：改这里，构建读这里。

## 已知取舍

- **提交历史没有一并导入**：跨仓库保留历史的合并需要能正常推送的 git，
  而这个环境里 `git push` 长期不稳定（TLS 中断），只能按文件迁移。
  内容完整保留，但 Sonisle-web 的逐次提交记录留在原仓库。
- 原仓库 Sonisle-web 建议改为只读归档，并在 README 指向本仓库。
- 授权与第三方声明见 `LICENSE`、`NOTICE`，随包一起分发。

## 依赖安装方式（重要）

这个目录的 `node_modules` **必须用 npm 扁平安装**：

```bash
cd desktop/web
npm install --omit=dev
```

不要用 pnpm。pnpm 默认把依赖做成 junction（重解析点），而便携包会把 `resources/web`
打进 ZIP、用户机器上再解压——重解析点在这个过程中会退化成普通文件，`require` 直接失败。

**这个坑真实发生过**：`qrcode` 正是通过 junction 链接的，结果桌面端所有登录二维码都
显示「二维码渲染失败」，而其他功能完全正常，很难联想到依赖布局。
`scripts/make-portable.mjs` 现在会在打包前扫描重解析点并直接报错，避免再发出去。

## 后续改动

直接改这个目录，跟主仓库其他代码一起提交。不要再从 Sonisle-web 克隆覆盖。
