#!/bin/sh
# goeat v2.0 ops-service 启动脚本（零依赖）
# 用法: sh backend/ops-service/start.sh   （可用 PORT 环境变量覆盖端口）
exec node "$(dirname "$0")/server.js"
