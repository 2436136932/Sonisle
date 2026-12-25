# 云端网页层来源

最初的网页层来自 https://github.com/2436136932/Sonisle-web （commit `00a835be4bdb83b2093422ba1cd0b0e35f51f3bf`）。

之后仓库按端拆分为 `Android/`、`PC/`、`web/` 三个独立目录：

- `PC/web/`：Windows 便携版内置的网页层，随 PC 打包
- `web/`：云服务器网页端，独立部署到 `/opt/sonisle-web`

云端的官方登录窗口（`lib/browser-login.js`、`/api/login/browser/*` 及相关页面）只存在于本目录，不会进入 PC 或 Android 构建。

本目录依赖使用 npm 扁平安装：

```bash
cd web
npm install --omit=dev
```
