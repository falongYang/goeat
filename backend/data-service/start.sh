#!/bin/sh
# goeat v2.0 data-service 启动脚本（零依赖）
# 用法: sh backend/data-service/start.sh
#   PORT=3399 GOEAT_DB_PATH=/opt/goeat/data/goeat.db sh backend/data-service/start.sh
exec node "$(dirname "$0")/server.js"
