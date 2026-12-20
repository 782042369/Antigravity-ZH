#!/bin/bash
set -uo pipefail

# 切换到脚本所在目录，确保双击启动时相对路径正确
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

TARGET_SCRIPT="tools/uninstall-zh-mac.mjs"

# 检查命令行参数中是否包含 --no-pause、-h 或 --help（这些场景下结束时不暂停）
should_skip_pause() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --no-pause|-h|--help)
        return 0
        ;;
    esac
    shift
  done
  return 1
}

# 检查命令行参数中是否已显式传入 --no-pause
has_no_pause_flag() {
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--no-pause" ]; then
      return 0
    fi
    shift
  done
  return 1
}

# 从命令行参数中提取 --app-dir <path> 或 --app-dir=<path>
extract_app_dir_arg() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --app-dir)
        if [ "$#" -ge 2 ]; then
          printf '%s\n' "$2"
          return 0
        fi
        ;;
      --app-dir=*)
        printf '%s\n' "${1#--app-dir=}"
        return 0
        ;;
    esac
    shift
  done
  return 1
}

# 在交互终端且未指定 --no-pause 时等待回车，避免双击运行时窗口闪退
pause_if_needed() {
  local no_pause="$1"
  if [ "$no_pause" -eq 0 ] && [ -t 0 ]; then
    printf '\n'
    read -r -p "按回车键退出..." _ || true
  fi
}

# 校验指定 node 可执行文件存在且主版本 >= 18
is_valid_node() {
  local node_bin="$1"
  local version_str
  local major_ver

  [ -n "$node_bin" ] && [ -x "$node_bin" ] || return 1
  version_str="$("$node_bin" -v 2>/dev/null)" || return 1
  major_ver="${version_str#v}"
  major_ver="${major_ver%%.*}"

  case "$major_ver" in
    ''|*[!0-9]*)
      return 1
      ;;
  esac

  [ "$major_ver" -ge 18 ]
}

# 查找主版本 >= 18 的系统 node（PATH、Homebrew、/usr/local）
# 设置 ANTIGRAVITY_ZH_USE_ELECTRON_NODE=1 时跳过系统 node，强制回退到客户端内置运行时
find_system_node() {
  if [ "${ANTIGRAVITY_ZH_USE_ELECTRON_NODE:-}" = "1" ]; then
    return 1
  fi

  local path_node=""
  path_node="$(command -v node 2>/dev/null || true)"

  local candidate
  for candidate in "$path_node" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
    if is_valid_node "$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

# 检查指定 .app 目录中是否存在可执行的 Antigravity 主程序
check_app_binary() {
  local app_dir="$1"
  [ -n "$app_dir" ] || return 1
  app_dir="${app_dir%/}"

  local bin_path="$app_dir/Contents/MacOS/Antigravity"
  if [ -x "$bin_path" ]; then
    printf '%s\n' "$bin_path"
    return 0
  fi
  return 1
}

# 查找 Antigravity.app 自带的 Electron 可执行文件（以 ELECTRON_RUN_AS_NODE=1 运行）
find_electron_binary() {
  local arg_app_dir="${1:-}"
  local bin_path=""

  # 1. 优先检查命令行 --app-dir 指定的目录
  if bin_path="$(check_app_binary "$arg_app_dir")"; then
    printf '%s\n' "$bin_path"
    return 0
  fi

  # 2. 检查常见安装目录（含 sudo 场景下的原用户目录）
  local sudo_user_app=""
  if [ -n "${SUDO_USER:-}" ]; then
    sudo_user_app="/Users/${SUDO_USER}/Applications/Antigravity.app"
  fi

  local default_dir
  for default_dir in "/Applications/Antigravity.app" "$HOME/Applications/Antigravity.app" "$sudo_user_app"; do
    if bin_path="$(check_app_binary "$default_dir")"; then
      printf '%s\n' "$bin_path"
      return 0
    fi
  done

  # 3. 通过 Spotlight (mdfind) 按 Bundle ID 查找
  if command -v mdfind >/dev/null 2>&1; then
    local found_dir
    while IFS= read -r found_dir; do
      if bin_path="$(check_app_binary "$found_dir")"; then
        printf '%s\n' "$bin_path"
        return 0
      fi
    done < <(mdfind "kMDItemCFBundleIdentifier == 'com.google.antigravity'" 2>/dev/null || true)
  fi

  return 1
}

# 脚本主入口：检查核心脚本、解析可用运行时并透传全部参数执行
main() {
  local no_pause=0
  if should_skip_pause ${1+"$@"}; then
    no_pause=1
  fi

  local has_explicit_no_pause=0
  if has_no_pause_flag ${1+"$@"}; then
    has_explicit_no_pause=1
  fi

  if [ ! -f "$TARGET_SCRIPT" ]; then
    printf '[失败] 未找到核心脚本：%s\n' "$TARGET_SCRIPT" >&2
    printf '请确认已完整解压压缩包，不要单独移动 .command 文件。\n' >&2
    pause_if_needed "$no_pause"
    exit 1
  fi

  local arg_app_dir=""
  arg_app_dir="$(extract_app_dir_arg ${1+"$@"} || true)"

  local node_bin=""
  local electron_bin=""
  node_bin="$(find_system_node || true)"

  if [ -z "$node_bin" ]; then
    electron_bin="$(find_electron_binary "$arg_app_dir" || true)"
  fi

  if [ -z "$node_bin" ] && [ -z "$electron_bin" ]; then
    printf '[失败] 未找到可用的 Node.js（需要版本 >= 18），也未找到 Antigravity.app 内置运行时。\n' >&2
    printf '请确认已安装 Antigravity 到 /Applications/Antigravity.app，或通过 --app-dir 指定安装路径。\n' >&2
    pause_if_needed "$no_pause"
    exit 1
  fi

  # 统一由 .command 接管结束暂停，向核心脚本前置 --no-pause 避免出错或正常结束时重复等待回车
  local exit_code=0
  if [ -n "$node_bin" ]; then
    if [ "$has_explicit_no_pause" -eq 1 ]; then
      "$node_bin" "$TARGET_SCRIPT" ${1+"$@"} || exit_code=$?
    else
      "$node_bin" "$TARGET_SCRIPT" --no-pause ${1+"$@"} || exit_code=$?
    fi
  else
    if [ "$has_explicit_no_pause" -eq 1 ]; then
      ELECTRON_RUN_AS_NODE=1 "$electron_bin" "$TARGET_SCRIPT" ${1+"$@"} || exit_code=$?
    else
      ELECTRON_RUN_AS_NODE=1 "$electron_bin" "$TARGET_SCRIPT" --no-pause ${1+"$@"} || exit_code=$?
    fi
  fi

  pause_if_needed "$no_pause"
  exit "$exit_code"
}

main ${1+"$@"}
