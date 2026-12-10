#!/bin/sh
# goeat v2.0 auth-service 启动脚本（零依赖）
# 用法: sh backend/auth-service/start.sh   （可用 PORT 环境变量覆盖端口）
exec node "$(dirname "$0")/server.js"
