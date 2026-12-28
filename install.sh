#!/bin/sh
set -eu
cd "$(dirname "$0")"
if ! command -v python3 >/dev/null 2>&1; then
  echo '请先安装 Python 3.9 或更新版本。' >&2
  exit 1
fi
python3 -I -B -c 'import sys; sys.exit(0 if sys.version_info >= (3,9) else "请升级至 Python 3.9 或更新版本。")'
python3 -I -B tools/install.py "$@"
case "${1:-}" in --remove|--path|-h|--help) exit 0 ;; esac
python3 -I -B tools/doctor.py
echo '在 chrome://extensions/ 加载上方 extension 文件夹。若已加载，点击该扩展的重新加载按钮。'
