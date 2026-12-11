#!/usr/bin/env bash
# 安装 Sonisle Web 到 /opt/sonisle-web 并注册 systemd 服务。
# 用法：sudo ./deploy/install.sh [安装目录]
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-/opt/sonisle-web}"
SERVICE=sonisle-web.service

if [[ $EUID -ne 0 ]]; then
  echo "需要 root 权限：sudo $0" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 node，请先安装 Node.js 18+" >&2
  exit 1
fi

echo "==> 安装到 ${TARGET}"
mkdir -p "${TARGET}"
# 保留已有的 data/（登录态），只覆盖代码
cp -f  "${SRC_DIR}/server.js"        "${TARGET}/"
cp -f  "${SRC_DIR}/package.json"     "${TARGET}/"
cp -f  "${SRC_DIR}/package-lock.json" "${TARGET}/" 2>/dev/null || true
cp -rf "${SRC_DIR}/lib"              "${TARGET}/"
cp -rf "${SRC_DIR}/public"           "${TARGET}/"
mkdir -p "${TARGET}/data"
chmod 700 "${TARGET}/data" 2>/dev/null || true

echo "==> 安装依赖"
cd "${TARGET}"
npm install --omit=dev --no-audit --no-fund

echo "==> 注册 systemd 服务"
install -m 644 "${SRC_DIR}/deploy/${SERVICE}" "/etc/systemd/system/${SERVICE}"
systemctl daemon-reload
systemctl enable "${SERVICE}" >/dev/null 2>&1 || true
systemctl restart "${SERVICE}"
sleep 2

if systemctl is-active --quiet "${SERVICE}"; then
  echo "==> 已启动：http://127.0.0.1:$(grep -oP 'PORT=\K[0-9]+' "/etc/systemd/system/${SERVICE}" || echo 8091)"
  echo "    日志：tail -f /var/log/sonisle-web.log"
else
  echo "==> 启动失败，请查看：journalctl -u ${SERVICE} -n 50 --no-pager" >&2
  exit 1
fi
