# goeat v2.0 云服务器部署指南（无域名 + 微信云函数代理）

## 架构口径（先读）

- 五个零依赖 Node 后端服务部署在云服务器，**监听 0.0.0.0**，由 systemd 托管。
- **后端不直接暴露给小程序**：小程序只调用微信云函数，云函数经**公网 IP:端口**代理到后端。
- 服务器**无域名**，因此不做 HTTPS 域名白名单；对外 HTTPS 由微信云函数的官方 HTTPS 通道提供，云函数内部用 HTTP 访问后端公网 IP:端口。
- 因此务必在云开发控制台为每个云函数配置 `BACKEND_*_URL=http://<公网IP>:<端口>`（见下文）。

| 服务 | 端口 | systemd 单元 | 关键接口 |
|---|---|---|---|
| price | 3101 | goeat-price.service | `/health` `/api/quotes` `/api/compare` `/api/channels/*` |
| merchant | 3102 | goeat-merchant.service | `/health` `/api/merchants` `/api/search` `/api/merchants/resolve` |
| auth | 3201 | goeat-auth.service | `/health` `/api/phone/*` `/api/profile` |
| geo | 3202 | goeat-geo.service | `/health` `/api/reverse-geocode` |
| ops | 3203 | goeat-ops.service | `/health` `/api/track` `/api/analytics` `/api/content/check` |

## 前置准备

1. 一台云服务器（有公网 IP），一个具有 sudo 的账户；操作系统需为 systemd（Ubuntu/Debian/CentOS 7+ 等）。
2. 安装 Node.js **18+**（五服务零依赖，仅需 node 运行时；`node --version` 确认）。
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
   sudo apt-get install -y nodejs
   ```
3. 安装 curl（用于健康检查，可选）：`sudo apt-get install -y curl`。

## 上传代码

把整个仓库（至少 `backend/` 与 `data/` 两个目录）上传到服务器。部署脚本默认安装根为 `/opt/goeat`，脚本会把 `backend/` 与 `data/fixtures/` 同步到 `/opt/goeat/` 下。

> 为什么必须带 `data/`：`price-service` 与 `merchant-service` 的降级夹具从项目根 `data/fixtures/*.json` 读取，缺失会导致接口取不到夹具数据（契约 §9.2）。脚本已自动复制 `data/` 到安装根。

可用 `scp -r` 或 `rsync` 上传，例如：

```bash
scp -r backend data <user>@<公网IP>:/tmp/goeat-src/
sudo mkdir -p /opt/goeat
sudo cp -a /tmp/goeat-src/backend /tmp/goeat-src/data /opt/goeat/
```

## 配置环境变量

1. 首次运行部署脚本会从 `backend/deploy/env.example` 生成 `/etc/goeat/goeat.env`（权限 600）。
2. 编辑该文件填入真实值：

   ```bash
   sudo vi /etc/goeat/goeat.env
   ```

   - 端口一般保持默认（3101/3102/3201/3202/3203）。
   - `PRICE_SERVICE_URL` 保持 `http://127.0.0.1:3101`（服务器本机回环）。
   - 凭据字段均为明显占位假值（`YOUR_*`）；**未取得真实凭据前保持占位，服务会按契约降级运行，绝不伪造真实数据**。取得后替换即可，无需改代码。
   - `WECHAT_AUTH_ENABLED` 保持 `false` 直到微信认证与解密链路就绪。

## 开放安全组端口

在云服务器控制台的安全组/防火墙入站规则中，放行以下 TCP 端口（来源可先限定为微信云函数出口，或 0.0.0.0/0 视安全策略而定）：

- **3101 / 3102 / 3201 / 3202 / 3203**

主机防火墙如启用也需放行，例如 UFW：

```bash
sudo ufw allow 3101/tcp
sudo ufw allow 3102/tcp
sudo ufw allow 3201/tcp
sudo ufw allow 3202/tcp
sudo ufw allow 3203/tcp
```

## 一键部署

在服务器 `backend/deploy/` 目录下执行：

```bash
cd /opt/goeat/backend/deploy
sudo bash deploy.sh
```

脚本会：检查 root/Node>=18 → 生成或保留 env → 同步 `backend/` 与 `data/` 到安装根 → 把 5 个 unit 模板用 `sed` 注入真实路径/端口后安装到 `/etc/systemd/system/` → `daemon-reload` → `enable --now` 并 `restart` 五服务 → 打印状态与本机 `/health` 自检。脚本**幂等**，可重复执行；不会覆盖已配置的 `/etc/goeat/goeat.env`。

### 路径与端口注入约定

unit 模板保留占位符 `__WORKDIR__` / `__SERVER__` / `__PORT__`，由 `deploy.sh` 在 Install 时用 `sed` 注入：

- `__WORKDIR__` → `${INSTALL_ROOT}/backend/<svc>-service`
- `__SERVER__` → `${INSTALL_ROOT}/backend/<svc>-service/server.js`
- `__PORT__` → env 中的 `PORT_*`（缺省 3101/3102/3201/3202/3203）
- `EnvironmentFile=/etc/goeat/goeat.env` 为固定路径；如用 `GOEAT_ENV_DIR` 改了 env 目录，脚本会同步替换该行。

自定义安装根：`GOEAT_INSTALL_ROOT=/your/path sudo bash deploy.sh`；自定义 env 目录：`GOEAT_ENV_DIR=/your/dir sudo bash deploy.sh`。

## 无域名如何用公网 IP 验证

从任意可访问公网的机器执行（`curl http://<公网IP>:<端口>/health`）：

```bash
curl http://<公网IP>:3101/health   # {"code":0,"data":{"ok":true,"service":"price",...}}
curl http://<公网IP>:3102/health   # merchant
curl http://<公网IP>:3201/health   # auth
curl http://<公网IP>:3202/health   # geo
curl http://<公网IP>:3203/health   # ops
```

- 能拿到 `{"code":0,"data":{"ok":true,...}}` 即表示端口与安全组、服务监听均正常。
- 若超时：优先检查**安全组入站规则**，再查 `systemctl status` 与 `ss -lntp | grep <端口>`。
- 业务接口的降级态（`source:'fixture'`、`degraded:true`）是**预期行为**，不是故障，见各服务 README。

## 云函数侧配置（关键）

后端不直连小程序，只经云函数转发。在**微信云开发控制台 → 云函数 → 各函数 → 环境变量**配置：

```
BACKEND_PRICE_URL=http://<公网IP>:3101
BACKEND_MERCHANT_URL=http://<公网IP>:3102
BACKEND_AUTH_URL=http://<公网IP>:3201
BACKEND_GEO_URL=http://<公网IP>:3202
BACKEND_OPS_URL=http://<公网IP>:3203
```

注意：这些值只在云函数容器内使用，**不能写 localhost/127.0.0.1**（容器与后端不在同一台机器）。字段映射（例如 `getPhoneNumber` 的 `auth_required` → `{code:503}`）由云函数侧实现，本部署包不涉及。

## systemd 常用命令

```bash
sudo systemctl status goeat-price.service          # 查看状态
sudo systemctl restart goeat-price.service         # 重启（改完代码/env 后用）
sudo systemctl stop goeat-price.service            # 停止
sudo journalctl -u goeat-price.service -f          # 实时日志
sudo journalctl -u goeat-price.service --since today  # 当日日志
sudo systemctl is-active goeat-*.service           # 批量状态（shell 通配符展开）
```

把 `goeat-price` 换成 `goeat-merchant` / `goeat-auth` / `goeat-geo` / `goeat-ops` 即可。五服务均为 `Restart=always`，异常退出会自动拉起。

## 回滚

1. **配置回滚**：保留 `/etc/goeat/goeat.env` 备份，恢复后 `sudo systemctl restart 'goeat-*.service'`。
   ```bash
   sudo cp /etc/goeat/goeat.env /etc/goeat/goeat.env.bak
   # 需要时：sudo cp /etc/goeat/goeat.env.bak /etc/goeat/goeat.env && sudo systemctl restart goeat-price.service ...
   ```
2. **代码回滚**：`/opt/goeat/backend/` 与 `/opt/goeat/data/` 为脚本拷贝的目标，恢复旧版本文件后重启对应服务：
   ```bash
   sudo systemctl restart goeat-price.service goeat-merchant.service goeat-auth.service goeat-geo.service goeat-ops.service
   ```
3. **unit 回滚**：旧 unit 备份后放回 `/etc/systemd/system/`，`sudo systemctl daemon-reload` 并重启。
4. **彻底卸载**：`sudo systemctl disable --now goeat-{price,merchant,auth,geo,ops}.service`，删除 `/etc/systemd/system/goeat-*.service` 与 `/etc/goeat/goeat.env`，`sudo systemctl daemon-reload`。

## 门禁与验证

- `bash -n backend/deploy/deploy.sh`：语法通过。
- 凭据检查：除 `YOUR_*` 占位符外无任何真实密钥；占位假值不会被服务用于发起真实请求。
- 写域核对：`git status` 仅新增 `backend/deploy/` 下文件，未改任何 `server.js` / 云函数 / 契约 / 测试。

> 本部署包交付的是“可部署工具包”，并非已完成远端部署。真实上线仍需在目标云服务器执行脚本并核对公网 IP、安全组与云函数环境变量。
