#!/bin/sh
# goeat v2.0 price-service 启动脚本（零依赖）
# 用法: PORT=3101 HOST=0.0.0.0 sh backend/price-service/start.sh
# 默认端口 3101、默认监听 0.0.0.0（公网可达），均可用环境变量覆盖。
exec node "$(dirname "$0")/server.js"
