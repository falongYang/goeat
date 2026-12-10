#!/usr/bin/env bash
# goeat v2.0 七服务 systemd 一键部署脚本（零依赖，幂等可重复执行）
#
# 用法：sudo bash deploy.sh
# 写域：仅安装/更新 systemd unit 与 /etc/goeat/goeat.env，并把 backend/ 与 data/fixtures
#       拷贝到 INSTALL_ROOT；不修改仓库内任何 server.js / 云函数 / 契约 / 测试。
#
# 设计选择：unit 模板中的 __WORKDIR__ / __SERVER__ / __PORT__ 占位符由本脚本在
#           安装时用 sed 注入真实值；EnvironmentFile=/etc/goeat/goeat.env 为固定
#           路径（自定义 env 目录时由 sed 替换整行），见 README「路径注入约定」。
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd -- "${BACKEND_ROOT}/.." && pwd)"

INSTALL_ROOT="${GOEAT_INSTALL_ROOT:-/opt/goeat}"
ENV_DIR="${GOEAT_ENV_DIR:-/etc/goeat}"
ENV_FILE="${ENV_DIR}/goeat.env"
UNIT_DIR="${GOEAT_UNIT_DIR:-/etc/systemd/system}"
UNIT_SRC_DIR="${SCRIPT_DIR}/units"

# 顺序有意义：data(3204)/consent(3205) 为权威账本，排在 auth 之前启动，
# 让 auth 的 DATA_SERVICE_URL 首启即可连上权威绑定账本（不可达时 auth 仍回退 Map）。
SERVICES="data consent price merchant auth geo ops"

log() { printf '[goeat-deploy] %s\n' "$*"; }
die() { printf '[goeat-deploy] ERROR: %s\n' "$*" >&2; exit 1; }

# ---- 前置检查 ---------------------------------------------------------------
log "脚本目录: ${SCRIPT_DIR}"
log "backend 根: ${BACKEND_ROOT}（由脚本所在路径相对定位）"

[[ "$(id -u)" -eq 0 ]] || die "请以 root 运行：sudo bash deploy.sh"
command -v systemctl >/dev/null 2>&1 || die "未找到 systemctl，本脚本仅适用于 systemd Linux 主机"

if ! command -v node >/dev/null 2>&1; then
  die "未找到 node。请先安装 Node.js 18+（本服务零依赖，仅需 node 运行时）"
fi
NODE_VER="$(node --version 2>/dev/null || true)"
NODE_MAJOR="${NODE_VER#v}"
NODE_MAJOR="${NODE_MAJOR%%.*}"
[[ "$NODE_MAJOR" =~ ^[0-9]+$ ]] || die "无法解析 node 版本：${NODE_VER}"
(( NODE_MAJOR >= 18 )) || die "Node.js >= 18 必需，当前为 ${NODE_VER}"
log "node 版本: ${NODE_VER} (>=18 OK)"

[[ -f "${SCRIPT_DIR}/env.example" ]] || die "缺少 ${SCRIPT_DIR}/env.example"
[[ -d "${UNIT_SRC_DIR}" ]] || die "缺少 unit 模板目录 ${UNIT_SRC_DIR}"

# ---- 读取 env（首次从 env.example 生成，不覆盖已有凭据）--------------------
mkdir -p "$ENV_DIR"
if [[ ! -f "$ENV_FILE" ]]; then
  cp "${SCRIPT_DIR}/env.example" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  log "已创建 ${ENV_FILE}（源自 env.example, 权限 600）"
  log "请编辑该文件并填入真实凭据；当前为占位假值，服务会按契约降级运行"
else
  log "保留已有 ${ENV_FILE}（不覆盖，避免破坏已配置凭据）"
fi

read_env() {
  local key="$1" default="$2" raw
  raw="$(grep -m1 "^${key}=" "$ENV_FILE" 2>/dev/null || true)"
  raw="${raw#${key}=}"
  raw="${raw%\"}"; raw="${raw#\"}"
  raw="${raw%\'}"; raw="${raw#\'}"
  if [[ -z "$raw" ]]; then printf '%s' "$default"; else printf '%s' "$raw"; fi
}

port_for() {
  case "$1" in
    price)    read_env PORT_PRICE 3101 ;;
    merchant) read_env PORT_MERCHANT 3102 ;;
    auth)     read_env PORT_AUTH 3201 ;;
    geo)      read_env PORT_GEO 3202 ;;
    ops)      read_env PORT_OPS 3203 ;;
    data)     read_env PORT_DATA 3204 ;;
    consent)  read_env PORT_CONSENT 3205 ;;
    *)        die "未知服务: $1" ;;
  esac
}

# ---- 拷贝代码到部署根（price/merchant 依赖 data/fixtures）-------------------
copy_tree() {
  local src="$1" dst="$2"
  local src_real dst_real
  src_real="$(cd "$src" && pwd -P)"
  if [[ -d "$dst" ]]; then
    dst_real="$(cd "$dst" && pwd -P)"
  else
    dst_real="__missing__"
  fi
  if [[ "$src_real" == "$dst_real" ]]; then
    log "源码已在目标位置，跳过拷贝: ${dst}"
    return 0
  fi
  mkdir -p "$dst"
  cp -a "${src}/." "${dst}/"
  log "已同步 ${src} -> ${dst}"
}

copy_tree "$BACKEND_ROOT" "${INSTALL_ROOT}/backend"
copy_tree "${REPO_ROOT}/data" "${INSTALL_ROOT}/data"

# ---- 安装 unit 模板（sed 注入真实路径与端口）-------------------------------
install_unit() {
  local svc="$1" port workdir server tpl out
  port="$(port_for "$svc")"
  [[ "$port" =~ ^[0-9]+$ ]] && (( port >= 1 && port <= 65535 )) \
    || die "服务 ${svc} 端口非法: ${port}（检查 ENV_FILE 中 PORT_*）"
  workdir="${INSTALL_ROOT}/backend/${svc}-service"
  server="${workdir}/server.js"
  [[ -f "$server" ]] || die "缺少服务入口文件: ${server}"
  tpl="${UNIT_SRC_DIR}/goeat-${svc}.service"
  [[ -f "$tpl" ]] || die "缺少 unit 模板: ${tpl}"
  out="${UNIT_DIR}/goeat-${svc}.service"
  sed -e "s|__PORT__|${port}|g" \
      -e "s|__WORKDIR__|${workdir}|g" \
      -e "s|__SERVER__|${server}|g" \
      -e "s|EnvironmentFile=/etc/goeat/goeat.env|EnvironmentFile=${ENV_FILE}|g" \
      "$tpl" > "$out"
  chmod 644 "$out"
  log "已安装 ${out} (PORT=${port}, WorkingDirectory=${workdir})"
}

for svc in $SERVICES; do install_unit "$svc"; done

# ---- daemon-reload / enable --now / restart（重启以加载新代码与新 env）------
systemctl daemon-reload
log "systemctl daemon-reload 完成"

for svc in $SERVICES; do
  systemctl enable --now "goeat-${svc}.service"
  systemctl restart "goeat-${svc}.service"
done
log "七服务已 enable --now 并 restart"

# ---- 打印状态与健康检查 ----------------------------------------------------
echo
echo "=== goeat 服务状态 ==="
for svc in $SERVICES; do
  state="$(systemctl is-active "goeat-${svc}.service" 2>/dev/null || true)"
  printf '  %-24s %s\n' "goeat-${svc}.service" "$state"
done

echo
echo "=== 本机 /health 自检 ==="
if command -v curl >/dev/null 2>&1; then
  for svc in $SERVICES; do
    port="$(port_for "$svc")"
    body="$(curl -fsS --max-time 3 "http://127.0.0.1:${port}/health" 2>/dev/null || true)"
    printf '  %-8s port=%-5s %s\n' "$svc" "$port" "${body:-(未就绪或不可达)}"
  done
else
  log "未安装 curl，跳过本机 /health 自检"
fi

echo
log "部署完成。公网验证请从本机执行：curl http://<公网IP>:<端口>/health"
log "提醒：后端不直连小程序，云函数侧需在微信云开发控制台配置 BACKEND_*_URL"
