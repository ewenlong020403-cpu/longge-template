"""Plan or explicitly approve just the missing local ASR dependencies.

Importing this module and plan() are read-only, offline operations. All local
model inference is in speech_engine.py. This installer never reads any media.
"""
import argparse
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile

_sibling = Path(__file__).resolve().with_name("speech_engine.py")
if _sibling.is_symlink() or not _sibling.is_file():
    raise ImportError("缺少同目录的受信任语音识别模块。")
_spec = importlib.util.spec_from_file_location("_keepcut_speech", _sibling)
speech_engine = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(speech_engine)

MIB = 1024 * 1024
MODEL = dict(name="model", label="Whisper small 多语言模型", method="file",
             file="ggml-small.bin", bytes=487601967,
             sha256="1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
             url="https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small.bin")
WIN = dict(name="whisper", label="Windows x64 离线语音识别程序", method="zip",
           file="whisper-bin-x64.zip", bytes=9168428, version="1.9.6 / b5907",
           sha256="ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
           url="https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip")
MAC = dict(name="whisper", label="Mac 本机离线语音识别框架（macOS 13.3 或更新）", method="framework",
           file="whisper-b5907-xcframework.zip", bytes=67242929, version="b5907",
           sha256="2482ad38f3c8f25a0521d284c9ad3e5838aaa812f57c936f32624b9b7b1bc36c",
           url="https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-b5907-xcframework.zip")
BREW = dict(name="whisper", label="Mac 离线语音识别程序（Homebrew 官方源）",
            method="brew", package="homebrew/core/whisper.cpp", bytes=None,
            url="https://formulae.brew.sh/formula/whisper.cpp")
_HOSTS = frozenset({"github.com", "codeload.github.com", "release-assets.githubusercontent.com",
                    "objects.githubusercontent.com", "huggingface.co", "cdn-lfs.huggingface.co",
                    "cdn-lfs.hf.co", "cas-bridge.xethub.hf.co", "us.aws.cdn.hf.co"})


class InstallError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _trusted(url):
    u = urlsplit(url)
    name = u.hostname or ""
    if (u.scheme != "https" or u.username is not None or u.password is not None or
            u.port not in (None, 443) or not (name in _HOSTS or name.endswith(".cdn.hf.co")
            or re.fullmatch(r"cdn-lfs-[a-z0-9-]+\.hf\.co", name))):
        raise InstallError("source", "下载来源未列入官方清单，未继续。")
    return url


class _OnlyHTTPS(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, _trusted(newurl))


def _commit(temp, dest):
    # Hard-link a complete verified file when available. Never overwrite an
    # existing user file, including if another installer wins the same race.
    try:
        os.link(temp, dest)
    except FileExistsError:
        raise InstallError("exists", "已有同名组件，原文件已保留。") from None
    except OSError:
        with temp.open("rb") as src, dest.open("xb") as out:
            try:
                shutil.copyfileobj(src, out, 1024 * 1024)
            except BaseException:
                out.close()
                dest.unlink()
                raise


def download_verified(url, sha256, destination, size=None, *, limit=1024*1024*1024):
    """Only for use after explicit user approval, including by the FFmpeg installer."""
    try:
        _trusted(url)
        if not re.fullmatch("[a-fA-F0-9]{64}", sha256):
            raise InstallError("checksum", "缺少可信的安装文件校验值。")
        if size is not None and not 0 < size <= limit:
            raise InstallError("size", "安装文件超过允许的下载大小。")
        dest = Path(destination)
        if dest.exists() or dest.is_symlink():
            raise InstallError("exists", "同名文件已存在，未覆盖。")
        h = hashlib.sha256()
        length = 0
        with tempfile.TemporaryDirectory(prefix=".verify-", dir=dest.parent) as hold:
            tmp = Path(hold) / "partial"
            req = Request(url, headers={"User-Agent": "KeepCut-Setup/1", "Accept-Encoding": "identity"})
            with build_opener(_OnlyHTTPS()).open(req, timeout=60) as response, tmp.open("xb") as f:
                _trusted(response.geturl())
                if response.status != 200:
                    raise InstallError("http", "下载未返回完整文件，请重试。")
                declared = response.headers.get("Content-Length")
                if declared is not None and (int(declared) > limit or (size and int(declared) != size)):
                    raise InstallError("size", "安装包容量与官方记录不符。")
                while True:
                    chunk = response.read(MIB)
                    if not chunk:
                        break
                    length += len(chunk)
                    if length > (size or limit):
                        raise InstallError("size", "下载超出预期大小，未使用。")
                    f.write(chunk)
                    h.update(chunk)
            if not length or (size is not None and length != size) or h.hexdigest() != sha256.lower():
                raise InstallError("checksum", "安装文件校验失败，未安装。")
            _commit(tmp, dest)
        return dest
    except InstallError:
        raise
    except (OSError, ValueError, EOFError, http.client.HTTPException) as exc:
        raise InstallError("network", "无法完成官方文件下载，请检查网络和可用空间。") from exc


def extract_win_tools(archive, target_bin, names, *, include_dll=False):
    """Extract selected flat executables and optional sibling libraries. Refuse collisions."""
    want = [str(n).lower() for n in names]
    if not want or any(not re.fullmatch(r"[a-z0-9_+.-]+\.exe", n) for n in want):
        raise InstallError("name", "缺少有效的程序文件名。")
    folder = Path(target_bin)
    created = []
    try:
        if folder.is_symlink():
            raise InstallError("path", "组件目录不能是符号链接。")
        folder.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive) as z, tempfile.TemporaryDirectory(prefix=".unpack-", dir=folder) as td:
            entries, parents = {}, set()
            if len(z.infolist()) > 6000:
                raise InstallError("archive", "安装包文件过多。")
            for entry in z.infolist():
                parts = entry.filename.replace("\\", "/").split("/")
                if entry.is_dir():
                    continue
                if (any(v in ("", ".", "..") or ":" in v for v in parts) or
                        stat.S_ISLNK(entry.external_attr >> 16) or entry.flag_bits & 1):
                    raise InstallError("archive", "压缩包含不安全路径或链接，未继续。")
                key = parts[-1].lower()
                if key in want:
                    if key in entries:
                        raise InstallError("archive", "压缩包含重复程序，未继续。")
                    entries[key] = entry
                    parents.add(tuple(parts[:-1]))
            if set(entries) != set(want):
                raise InstallError("archive", "安装包缺少预期的程序。")
            if include_dll:
                for entry in z.infolist():
                    parts = entry.filename.replace("\\", "/").split("/")
                    key = parts[-1].lower()
                    if tuple(parts[:-1]) in parents and re.fullmatch(r"[a-z0-9_+.-]+\.dll", key):
                        if key in entries:
                            raise InstallError("archive", "压缩包动态库重名。")
                        entries[key] = entry
            if sum(item.file_size for item in entries.values()) > 1600 * MIB:
                raise InstallError("size", "解包容量超过上限。")
            for name, entry in entries.items():
                target = folder / name
                if target.exists() or target.is_symlink():
                    raise InstallError("exists", "已有同名组件，未覆盖。")
                with z.open(entry) as s, (Path(td) / name).open("xb") as o:
                    shutil.copyfileobj(s, o, MIB)
            for name in sorted(entries, key=lambda v: v.endswith(".exe")):
                target = folder / name
                _commit(Path(td) / name, target)
                created.append(target)
        return [p.name for p in created]
    except BaseException as exc:
        for p in reversed(created):
            p.unlink(missing_ok=True)
        if isinstance(exc, (OSError, ValueError, zipfile.BadZipFile, EOFError)):
            raise InstallError("archive", "本机解包失败，现有组件保留。") from exc
        raise



def _brew():
    # Never run a brew from the project/current directory or bootstrap Homebrew.
    for name in ("/opt/homebrew/bin/brew", "/usr/local/bin/brew"):
        if Path(name).is_file() and os.access(name, os.X_OK):
            return name
    return None


def _engine_item():
    machine = platform.machine().lower()
    if sys.platform == "darwin" and machine in ("arm64", "x86_64"):
        parts = platform.mac_ver()[0].split(".")
        if len(parts) >= 2 and all(v.isdigit() for v in parts[:2]) and tuple(map(int, parts[:2])) >= (13, 3):
            return MAC
        if _brew():
            return BREW
        raise InstallError("mac_version", "需 macOS 13.3 或更新版本，或使用已有的 Homebrew 安装 whisper.cpp。")
    if sys.platform == "win32" and machine in ("amd64", "x86_64"):
        return WIN
    raise InstallError("unsupported", "此平台暂未提供自动安装。可指定本机已有的 whisper-cli 和多语言模型。")


def plan(needs, root=None):
    """Return deterministic download details. No network, subprocess or changes."""
    info = dict(ok=False, needs=[], code="invalid", items=[], bytes=0,
                requires_approval=False, message="语音组件指定不正确。")
    if not isinstance(needs, (list, tuple, set)) or any(n not in ("whisper", "model") for n in needs):
        return info
    requested = [n for n in ("whisper", "model") if n in needs]
    info["needs"] = requested
    try:
        location = speech_engine.runtime_root(root)
        if location.is_symlink():
            raise InstallError("path", "语音组件目录不能是符号链接。")
        for n in requested:
            item = dict(_engine_item() if n == "whisper" else MODEL)
            item["automatic"] = True
            info["items"].append(item)
            info["bytes"] += item["bytes"] or 0
        pending = bool(requested)
        message = "无需补装语音组件。"
        if pending:
            names = "、".join(p["label"] for p in info["items"])
            message = "待安装" + names + "。"
            if info["bytes"]:
                message += "下载约 %.1f MB。" % (info["bytes"] / 1000000)
            if any(item["method"] == "brew" for item in info["items"]):
                message += "现有 Homebrew 会另行安装官方软件包及其依赖，容量由本机决定。"
            message += "须确认才会下载，不上传音视频。"
        info.update(ok=True, code="approval_required" if pending else "ready",
                    requires_approval=pending, message=message)
    except InstallError as exc:
        info.update(code=exc.code, message=str(exc))
    except (OSError, TypeError, ValueError):
        info.update(code="path", message="无法检查语音组件目录。")
    return info


def _mac_library(archive, target):
    # The official XCFramework includes symlinks, dSYMs and iOS binaries.
    # Consume just the single macOS versioned dylib, under our own fixed filename.
    with zipfile.ZipFile(archive) as z:
        files = [f for f in z.infolist() if re.fullmatch(
            r"(?:[A-Za-z0-9.+_-]+/)*whisper\.xcframework/macos-(?:arm64_x86_64|x86_64_arm64)"
            r"/whisper\.framework/Versions/A/whisper", f.filename)]
        if (len(files) != 1 or stat.S_ISLNK(files[0].external_attr >> 16) or
                not (100000 < files[0].file_size <= 128 * MIB)):
            raise InstallError("archive", "未找到所需的官方 macOS 通用语音框架。")
        with z.open(files[0]) as src, target.open("xb") as dst:
            shutil.copyfileobj(src, dst, MIB)
    target.chmod(0o755)


def _brew_install():
    brew = _brew()
    if not brew:
        raise InstallError("missing_brew", "未检测到 Homebrew，请重新检查语音组件。")
    env = dict(os.environ, HOMEBREW_NO_AUTO_UPDATE="1", HOMEBREW_NO_ANALYTICS="1",
               HOMEBREW_NO_INSTALL_CLEANUP="1", HOMEBREW_NO_INSTALL_UPGRADE="1",
               HOMEBREW_NO_INSTALL_FROM_API="0")
    env.pop("HOMEBREW_NO_INSTALL_FROM_API")
    run = subprocess.run([brew, "install", BREW["package"]], cwd=str(Path.home()),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, env=env, timeout=2400)
    if run.returncode != 0 or not speech_engine._cli_usable(speech_engine._components()[0]):
        raise InstallError("brew", "现有 Homebrew 未能安装可运行的 whisper.cpp，请检查系统兼容性。")


def _mkdir(folder):
    if folder.is_symlink():
        raise InstallError("path", "组件目录不能是符号链接。")
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)


def _apply(item, root):
    method = item["method"]
    if method == "brew":
        _brew_install()
        return
    folder = root / {"zip": "bin", "framework": "lib", "file": "models"}[method]
    name = {"zip": "whisper-cli.exe", "framework": "whisper-b5907.dylib", "file": "ggml-small.bin"}[method]
    _mkdir(folder)
    target = folder / name
    if target.exists() or target.is_symlink():
        raise InstallError("exists", "检测到同名组件，未覆盖。请先检查组件完整性。")
    reserve = {"zip": 100, "framework": 140, "file": 520}[method] * MIB
    if shutil.disk_usage(root).free < item["bytes"] + reserve:
        raise InstallError("space", "可用磁盘空间不足，未开始下载。")
    with tempfile.TemporaryDirectory(prefix=".speech-", dir=root) as td:
        archive = download_verified(item["url"], item["sha256"], Path(td) / item["file"], item["bytes"])
        if method == "file":
            if not speech_engine._valid_model(archive):
                raise InstallError("model", "多语言模型格式验证失败，未安装。")
            _commit(archive, target)
            return
        if method == "framework":
            program = Path(td) / name
            _mac_library(archive, program)
            if not speech_engine._cli_usable(program):
                raise InstallError("incompatible", "Mac 未能加载官方语音框架。可用已安装的 Homebrew 补装 whisper.cpp。")
            _commit(program, target)
            return
        stage = Path(td) / "bin"
        members = extract_win_tools(archive, stage, [name], include_dll=True)
        if not speech_engine._cli_usable(stage / name):
            raise InstallError("incompatible", "Windows 无法启动识别程序，请检查架构及 Microsoft C++ 运行库。")
        saved = []
        try:
            for filename in members:
                _commit(stage / filename, folder / filename)
                saved.append(folder / filename)
        except BaseException:
            for new in reversed(saved):
                new.unlink(missing_ok=True)
            raise


def install(needs, root=None, *, approved=False):
    """Install selected items only. No writes at all without explicit approval."""
    result = plan(needs, root)
    result.update(installed=[], skipped=[])
    if not result["ok"] or not result["needs"]:
        return result
    if approved is not True:
        result.update(ok=False, code="approval_required")
        return result
    result["requires_approval"] = False
    try:
        root = speech_engine.runtime_root(root)
        for item in result["items"]:
            name = item["name"]
            cli, model = speech_engine._components(root)
            if name == "whisper" and cli and speech_engine._cli_usable(cli):
                result["skipped"].append(name)
                continue
            if name == "model" and model:
                if not cli or speech_engine.probe(root)["ready"]:
                    result["skipped"].append(name)
                    continue
            if os.environ.get("KEEPCUT_WHISPER_" + ("CLI" if name == "whisper" else "MODEL")):
                raise InstallError("override", "自定义语音组件路径无效，修正路径后再试，不会覆盖原设置。")
            _mkdir(root)
            _apply(item, root)
            result["installed"].append(name)
        result.update(code="installed" if result["installed"] else "ready",
                      message="指定的语音组件已就绪，请运行本机语音自检。")
    except InstallError as exc:
        result.update(ok=False, code=exc.code, message=str(exc))
    except (OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile, EOFError):
        result.update(ok=False, code="install", message="语音组件安装未完成，请查看目录权限、网络和可用空间。")
    return result


def main(argv=None):
    p = argparse.ArgumentParser(description="KeepCut 本机语音组件")
    p.add_argument("action", choices=("plan", "install"))
    p.add_argument("needs", nargs="+", choices=("whisper", "model"))
    p.add_argument("--root", help="指定共享语音组件目录")
    p.add_argument("--approve", action="store_true", help="明确同意所列语音组件的下载与安装")
    args = p.parse_args(argv)
    report = (plan(args.needs, args.root) if args.action == "plan"
              else install(args.needs, args.root, approved=args.approve))
    print(json.dumps(report, ensure_ascii=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

