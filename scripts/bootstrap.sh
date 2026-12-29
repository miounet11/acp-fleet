#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

info() { printf '==> %s\n' "$*"; }
fail() { printf '错误: %s\n' "$*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "未找到 $1，请先安装后再运行 bootstrap。"
}

info "ACP Fleet bootstrap  ($ROOT)"
need_cmd git
need_cmd node
need_cmd npm

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "$NODE_MAJOR" -lt 20 ]]; then
  fail "需要 Node.js 20+，当前为 $(node -v)"
fi

info "安装依赖并构建"
npm install
npm run build

info "全局链接 acp-fleet"
chmod +x "$ROOT/dist/cli.js"
mkdir -p "$HOME/.local/bin"
if npm install -g . >/dev/null 2>&1 && command -v acp-fleet >/dev/null 2>&1; then
  info "已通过 npm install -g . 安装"
elif npm install -g --prefix "$HOME/.local" . >/dev/null 2>&1; then
  info "已安装到 $HOME/.local/bin/acp-fleet"
elif npm link >/dev/null 2>&1 && command -v acp-fleet >/dev/null 2>&1; then
  info "已通过 npm link 安装"
else
  ln -sfn "$ROOT/dist/cli.js" "$HOME/.local/bin/acp-fleet"
  info "已链接到 $HOME/.local/bin/acp-fleet"
fi

export PATH="$HOME/.local/bin:$ROOT/node_modules/.bin:$PATH"
if ! command -v acp-fleet >/dev/null 2>&1; then
  fail "acp-fleet 未进入 PATH。请把 $HOME/.local/bin 加入 PATH 后重试。"
fi
if [[ ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
  info "提示: 请把 $HOME/.local/bin 加入 PATH，以便新开终端也能直接运行 acp-fleet"
fi

info "初始化 ~/.acp-fleet"
acp-fleet init

info "探测本机资源"
acp-fleet probe || true

info "安装全局 Skill"
acp-fleet install-skill

chmod +x "$ROOT/scripts/bootstrap.sh" "$ROOT/dist/cli.js" || true

cat <<EOF

ACP Fleet 已就绪。

打开管理面板:
  acp-fleet ui

后台常驻（重启后仍可用）:
  acp-fleet service install

其他机器复用:
  git clone <本仓库> ~/src/acp-fleet && cd ~/src/acp-fleet && ./scripts/bootstrap.sh

本机路径或并发差异只改:
  ~/.acp-fleet/fleet.local.yaml
EOF
