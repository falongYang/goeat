#!/usr/bin/env bash
# goeat 商家体系服务启动脚本（零依赖）
# 用法：PORT=3102 PRICE_SERVICE_URL=http://127.0.0.1:3101 ./start.sh
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$DIR/server.js"
