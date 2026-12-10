#!/bin/sh
# goeat v2.0 consent-service 启动脚本（零依赖）
# 用法: PORT=3205 HOST=0.0.0.0 GOEAT_DB_PATH=/opt/goeat/data/goeat-consent.db sh backend/consent-service/start.sh
# 默认端口 3205、默认监听 0.0.0.0（公网可达），均可用环境变量覆盖。
# GOEAT_DB_PATH 默认 ./data/goeat-consent.db；Node22 走 sqlite，Node20 自动降级 JSON/内存。
exec node "$(dirname "$0")/server.js"
