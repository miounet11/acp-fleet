#!/usr/bin/env bash
# ACP Fleet bootstrap.
# Works both inside a local checkout and as a zero-clone one-liner:
#   curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --no-service
#   curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --start-ui
#   curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --with-domain
#   curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --no-open
set -euo pipefail

REPO_URL="${ACP_FLEET_REPO_URL:-https://github.com/miounet11/acp-fleet.git}"
INSTALL_DIR="${ACP_FLEET_DIR:-$HOME/src/acp-fleet}"
ROOT=""
RUN_SERVICE=1
WANT_START_UI=0
WANT_SETUP_ALL=0
WANT_WITH_DOMAIN=0
WANT_NO_OPEN=0

info() { printf '==> %s\n' "$*"; }
warn() { printf '警告: %s\n' "$*" >&2; }
fail() { printf '错误: %s\n' "$*" >&2; exit 1; }

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "未找到 $1，请先安装后再运行 bootstrap。"
}

usage() {
  cat <<'EOF'
ACP Fleet bootstrap

用法:
  ./scripts/bootstrap.sh
  ./scripts/bootstrap.sh --no-service
  ./scripts/bootstrap.sh --start-ui
  ./scripts/bootstrap.sh --setup-all
  ./scripts/bootstrap.sh --with-domain
  ./scripts/bootstrap.sh --no-open
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --no-service
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --start-ui
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --setup-all
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --with-domain
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash -s -- --no-open

选项:
  --service     兼容旧参数；默认就会安装并启用后台面板服务
  --no-service  跳过后台服务安装
  --start-ui    安装完成后前台启动 acp-fleet ui（此时跳过后台服务，避免端口冲突）
  --setup-all   安装完成后执行 acp-fleet setup --all
  --with-domain 安装完成后启用 http://clavue 免端口直达（需要 root 时会提示 sudo）
  --no-open     安装或启动后不自动打开浏览器
  -h, --help    显示帮助

环境变量:
  ACP_FLEET_DIR        零 clone 安装目录，默认 $HOME/src/acp-fleet
  ACP_FLEET_REPO_URL   覆盖默认 GitHub 仓库地址
EOF
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --service) RUN_SERVICE=1 ;;
      --no-service) RUN_SERVICE=0 ;;
      --start-ui) WANT_START_UI=1 ;;
      --setup-all) WANT_SETUP_ALL=1 ;;
      --with-domain) WANT_WITH_DOMAIN=1 ;;
      --no-open) WANT_NO_OPEN=1 ;;
      -h|--help) usage; exit 0 ;;
      *) fail "未知参数: $1（可用 --service / --no-service / --start-ui / --setup-all / --with-domain / --no-open / --help）" ;;
    esac
    shift
  done
}

is_acp_fleet_checkout() {
  local dir="$1"
  [[ -f "$dir/package.json" && -f "$dir/config/fleet.default.yaml" && -f "$dir/scripts/bootstrap.sh" ]] || return 1
  grep -q '"name": "acp-fleet"' "$dir/package.json"
}

script_checkout_root() {
  local src="${BASH_SOURCE[0]-}"
  # curl | bash: BASH_SOURCE is empty, "bash", or a non-file such as /dev/stdin
  if [[ -z "$src" || "$src" == "bash" || "$src" == "-bash" || "$src" == "/dev/stdin" || ! -f "$src" ]]; then
    return 1
  fi
  local dir
  dir="$(cd "$(dirname "$src")" && pwd)"
  if is_acp_fleet_checkout "$dir/.."; then
    (cd "$dir/.." && pwd)
    return 0
  fi
  return 1
}

ensure_checkout() {
  local detected=""
  if detected="$(script_checkout_root)"; then
    ROOT="$detected"
    info "检测到本地仓库: $ROOT"
    return
  fi
  if is_acp_fleet_checkout "$PWD"; then
    ROOT="$PWD"
    info "检测到当前目录仓库: $ROOT"
    return
  fi

  info "未在本地仓库中运行，准备安装到 $INSTALL_DIR"
  mkdir -p "$(dirname "$INSTALL_DIR")"
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    info "已存在 clone，执行 git pull --ff-only"
    git -C "$INSTALL_DIR" remote get-url origin >/dev/null 2>&1 || fail "$INSTALL_DIR 不是有效的 git clone"
    GIT_TERMINAL_PROMPT=0 git -C "$INSTALL_DIR" pull --ff-only
  elif [[ -e "$INSTALL_DIR" ]]; then
    fail "$INSTALL_DIR 已存在但不是 git 仓库。请移走该目录，或设置 ACP_FLEET_DIR 指向其他路径。"
  else
    info "克隆 $REPO_URL"
    GIT_TERMINAL_PROMPT=0 git clone "$REPO_URL" "$INSTALL_DIR"
  fi
  is_acp_fleet_checkout "$INSTALL_DIR" || fail "clone 完成，但 $INSTALL_DIR 不是完整的 ACP Fleet 仓库"
  ROOT="$INSTALL_DIR"
}

install_cli() {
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
}

maybe_persist_path_hint() {
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) info "提示: 请把 $HOME/.local/bin 加入 PATH，以便新开终端也能直接运行 acp-fleet" ;;
  esac
}

service_backend_available() {
  if [[ "$(uname -s)" == "Darwin" ]]; then
    command -v launchctl >/dev/null 2>&1
    return
  fi
  command -v systemctl >/dev/null 2>&1 || return 1
  systemctl --user show-environment >/dev/null 2>&1
}

install_background_service() {
  if ! service_backend_available; then
    warn "当前环境无法启用后台服务（未检测到可用的 launchctl 或 systemctl --user）。安装已完成，请改用: acp-fleet ui"
    return 0
  fi
  info "安装并启动后台面板服务"
  local install_args=(service install)
  if [[ "$WANT_NO_OPEN" -eq 1 ]]; then
    install_args+=(--no-open)
  fi
  if ! acp-fleet "${install_args[@]}"; then
    warn "后台服务安装失败。安装已完成，请改用: acp-fleet ui"
    return 0
  fi
}

hosts_has_clavue() {
  [[ -f /etc/hosts ]] && grep -Eq '(^|[[:space:]])clavue([[:space:]]|$)' /etc/hosts
}

maybe_install_domain() {
  if hosts_has_clavue; then
    info "已检测到本地域名 clavue，可直接打开 http://clavue"
    return 0
  fi
  if [[ "$(id -u)" -eq 0 || "$WANT_WITH_DOMAIN" -eq 1 ]]; then
    info "安装本地域名 http://clavue"
    if ! acp-fleet domain install; then
      warn "本地域名安装未完成。可稍后运行: sudo acp-fleet domain install"
    fi
    return 0
  fi
  printf '%s\n' "sudo acp-fleet domain install  # 开启 http://clavue 免端口直达"
}

main() {
  parse_args "$@"

  info "ACP Fleet bootstrap"
  need_cmd git
  need_cmd node
  need_cmd npm

  local node_major
  node_major="$(node -p "process.versions.node.split('.')[0]")"
  if [[ "$node_major" -lt 20 ]]; then
    fail "需要 Node.js 20+，当前为 $(node -v)"
  fi

  ensure_checkout
  cd "$ROOT"
  info "工作目录: $ROOT"

  info "安装依赖并构建"
  npm install
  npm run build

  install_cli
  maybe_persist_path_hint

  info "初始化 ~/.acp-fleet"
  acp-fleet init

  info "探测本机资源"
  acp-fleet probe || true

  info "安装全局 Skill"
  acp-fleet install-skill

  if [[ "$WANT_SETUP_ALL" -eq 1 ]]; then
    info "执行矩阵装机 acp-fleet setup --all"
    acp-fleet setup --all
  fi

  chmod +x "$ROOT/scripts/bootstrap.sh" "$ROOT/dist/cli.js" || true

  if [[ "$RUN_SERVICE" -eq 1 && "$WANT_START_UI" -eq 0 ]]; then
    install_background_service
  elif [[ "$RUN_SERVICE" -eq 0 ]]; then
    info "已按 --no-service 跳过后台服务"
  fi

  maybe_install_domain

  cat <<EOF

ACP Fleet 已就绪。
仓库: https://github.com/miounet11/acp-fleet
安装目录: $ROOT

管理面板:
  http://clavue
  http://127.0.0.1:4310

如需前台打开面板:
  acp-fleet ui
  acp-fleet open

开启免端口直达:
  sudo acp-fleet domain install

跳过默认后台服务:
  ./scripts/bootstrap.sh --no-service

其他机器一键安装（无需密码）:
  curl -fsSL https://raw.githubusercontent.com/miounet11/acp-fleet/main/scripts/bootstrap.sh | bash

矩阵装机与 6 宿主 MCP 接线:
  acp-fleet setup --all
  acp-fleet setup --all --dry-run

本机路径或并发差异只改:
  ~/.acp-fleet/fleet.local.yaml
EOF

  if [[ "$WANT_START_UI" -eq 1 ]]; then
    info "启动管理面板"
    if [[ "$WANT_NO_OPEN" -eq 1 ]]; then
      acp-fleet ui --no-open
    else
      acp-fleet ui
    fi
  fi
}

main "$@"
