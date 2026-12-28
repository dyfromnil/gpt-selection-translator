#!/usr/bin/env python3
"""Check installed files, launcher, Chrome registration and Codex login. No model call by default."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / 'tools'))
sys.path.insert(0, str(BASE / 'host'))
import install
import translate


def check_files():
    install.guard()
    if not install.REGISTRATION.is_file() or not (install.DEST / install.RECEIPT).is_file():
        raise ValueError('未找到本机助手或注册文件，请先运行安装程序。')
    if install.WIN and install.registry_path() != install.REGISTRATION:
        raise ValueError('未找到 Chrome 用户注册表项，请重新安装。')
    reg = install.load(install.REGISTRATION)
    if reg != install.registration() or reg['allowed_origins'] != [translate.ORIGIN]:
        raise ValueError('扩展和本机助手的 ID 不匹配。')
    receipt = install.load(install.DEST / install.RECEIPT)
    for name in install.FILES + install.GENERATED:
        path = install.DEST / name
        if not path.is_file() or install.digest(path.read_bytes()) != receipt['files'].get(name):
            raise ValueError('安装文件缺失或已改动，请修复安装。')
        if name in install.FILES and (BASE / name).read_bytes() != path.read_bytes():
            raise ValueError('安装内容与当前源码不同，请重新安装并在 Chrome 重新加载。')
    print('✓ 已安装的扩展与本机助手和当前源码一致，版本 ' + receipt['version'])
    print('✓ Chrome 本机助手注册与扩展 ID 匹配')
    return reg


def exchange(reg, message):
    seconds = 102 if message['type'] == 'translate' else 15
    start = time.monotonic()
    with subprocess.Popen([reg['path'], translate.ORIGIN], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          cwd=Path(reg['path']).parent, stderr=subprocess.DEVNULL) as process, \
            ThreadPoolExecutor(max_workers=1) as executor:
        try:
            def communicate():
                process.stdin.write(translate.encode_message(message))
                process.stdin.flush()
                return translate.read_message(process.stdout)
            # Keep stdin open until we receive a reply, as Chrome does.
            result = executor.submit(communicate).result(timeout=seconds)
            if process.wait(timeout=4) != 0:
                raise ValueError('本机助手退出异常，请修复安装。')
        except (TimeoutError, subprocess.TimeoutExpired, translate.Disconnected):
            raise ValueError('助手超时或提前退出，请检查 Python、Codex 和安装路径。') from None
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
    if result.get('ok') is not True:
        raise ValueError(result.get('error') or '助手未返回结果。')
    print('✓ 助手响应 %.2f 秒' % (time.monotonic() - start))
    return result


def check_options():
    runtime = install.load(install.DEST / 'host/runtime.json')
    path = runtime['codex']
    # Run --help with the actual flags. No translation text or authentication data is passed.
    env = translate.environment(path)
    if runtime.get('node'):
        import os
        env['PATH'] = str(Path(runtime['node']).parent) + os.pathsep + env['PATH']
    with tempfile.TemporaryDirectory() as temp:
        help_args = translate.command(path)[:-1] + ['--help']
        check = subprocess.run(help_args, capture_output=True, env=env, cwd=temp,
                               stdin=subprocess.DEVNULL, timeout=12)
    if check.returncode != 0 or b'--ephemeral' not in check.stdout:
        raise ValueError('当前 CLI 不支持本版所需的 codex exec 选项，请升级后重新安装。')
    print('✓ Codex CLI 支持翻译命令参数')


def main():
    parser = argparse.ArgumentParser(description='检查本机助手与登录，不读取密钥，不自动发送翻译。')
    parser.add_argument('--translate', metavar='TEXT', help='可选，发送一段测试英文，消耗本机账号的 Codex 额度')
    args = parser.parse_args()
    try:
        reg = check_files()
        exchange(reg, {'type': 'status'})
        print('✓ Codex 已使用 ChatGPT 登录')
        check_options()
        if args.translate is not None:
            answer = exchange(reg, {'type': 'translate', 'text': args.translate})
            if not re.search(r'[\u3400-\u9fff]', answer.get('translation', '')):
                raise ValueError('没有收到中文译文。')
            print(json.dumps(answer, ensure_ascii=False))
        print('请用 Chrome 核对扩展已加载并启用。此检查不会修改浏览器。')
    except (KeyError, OSError, ValueError, subprocess.SubprocessError, translate.UserError) as exc:
        message = str(exc) if isinstance(exc, (ValueError, translate.UserError)) else '无法启动检查，请确认 Python、Codex 及安装路径。'
        sys.exit('检查失败：' + message)


if __name__ == '__main__':
    main()
