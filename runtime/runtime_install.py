"""Plan or explicitly approve just the missing local ASR dependencies.

Importing this module and plan() are read-only, offline operations. All local
model inference is in speech_engine.py. This installer never reads any media.
"""
import argparse
import contextlib
import errno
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
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import uuid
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


# While no new data arrives, wait this long before each further request: about four minutes once a download
# is under way, the first five waits if it never began. A connection that keeps breaking but brings
# something each time may go on: the largest file here is 488 MB. _ASKS only ends a loop.
_WAITS = (2, 5, 10, 20, 30, 45, 60, 60)
_ASKS = 1500
# Windows: a file still in use, one that a protection program or policy refuses, and a full disk.
_GUARDED = frozenset((5, 32, 33, 225, 226, 1260, *range(4550, 4561)))
_FULL = frozenset((39, 112))


class InstallError(RuntimeError):
    def __init__(self, code, message, number="", got=0, short=0):
        self.code = code
        self.number = str(number or "")  # system or HTTP number, only for the support code
        self.got = got  # bytes that had arrived
        self.short = short  # bytes of disk space missing
        super().__init__(message)


class _Cut(Exception):
    """The connection failed. Whatever has arrived so far is kept."""


def _disk_trouble(exc):
    """(code, number) of an error that comes from this computer, not from the network."""
    win, number = getattr(exc, "winerror", None), getattr(exc, "errno", None)
    if win in _FULL or number in (errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)):
        return "space", win or number
    # For "contains a virus" open() knows no better number than errno 22.
    if win in _GUARDED or platform.system() == "Windows" and (
            isinstance(exc, (PermissionError, FileNotFoundError)) or win is None and number == errno.EINVAL):
        return "guarded", win or number
    return "disk", win or number


def _net_trouble(exc):
    """(code, number, weight) of a failed request. Weight 3 means asking again hardly helps."""
    status = exc.code if isinstance(exc, HTTPError) else None
    while isinstance(getattr(exc, "reason", None), BaseException):
        exc = exc.reason
    tunnel = re.search(r"Tunnel connection failed: (\d{3})", str(exc))
    status = status or (int(tunnel[1]) if tunnel else None)
    if status in (401, 403, 407, 451):
        return "blocked", status, 3
    if status is not None:
        return "http", status, 1 if status in (408, 416, 425, 429) or status >= 500 else 3
    if type(exc).__name__ == "SSLCertVerificationError":
        return "blocked", "SSL", 3
    number = getattr(exc, "winerror", None) or getattr(exc, "errno", None)
    if number == 10013 or isinstance(exc, PermissionError):
        return "blocked", number, 3
    return "network", number, 1


def _in_use(exc):
    """Windows refused because another program still has the file. open() tells no more than errno 13."""
    win = getattr(exc, "winerror", None)
    return win in (5, 32, 33) or win is None and exc.errno == errno.EACCES and platform.system() == "Windows"


def _held(action):
    """Do `action`, again for about half a minute while Windows says another program still has the file."""
    for wait in (.5, 1, 2, 4, 8, 15, None):
        try:
            return action()
        except OSError as exc:
            if wait is None or not _in_use(exc):
                raise
        time.sleep(wait)


@contextlib.contextmanager
def _scratch(prefix, where):
    """A private working folder. An antivirus may still be reading a file in it when it is cleared:
    ask a few times, then leave it. That must never turn a finished step into a failed one.

    On Windows it takes the ordinary rights of its parent. tempfile's folders are closed to everyone
    but their owner on newer Pythons, and a program moved out of one would keep that.
    """
    hold = Path(where) / (prefix + uuid.uuid4().hex[:12])
    hold.mkdir(mode=0o777 if os.name == "nt" else 0o700)
    try:
        yield hold
    finally:
        for wait in (.3, 1, 3, 0):
            try:
                shutil.rmtree(hold)
                break
            except FileNotFoundError:
                break
            except OSError:
                time.sleep(wait)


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


# What has arrived stays next to the tools as ".half-" and the start of its SHA-256, so that the next try
# goes on from there, even after the computer was switched off. While a try works on it the name is longer.
_HALF = r"\.half-[0-9a-f]{16}(?:-[0-9a-f]{12})?"
# Seconds without a change: nobody is working on it any more. Windows refuses to rename a file in use anyway.
_QUIET = 5 if os.name == "nt" else 180


def _halves(keep, sha256, size):
    """Unfinished files of this very download that nobody is using, the largest first."""
    name, found = ".half-" + sha256[:16].lower(), []
    with contextlib.suppress(OSError):
        for p in Path(keep).glob(name + "*"):
            with contextlib.suppress(OSError):
                info = p.lstat()
                if (re.fullmatch(_HALF, p.name) and stat.S_ISREG(info.st_mode) and 0 < info.st_size <= size
                        and (p.name == name or time.time() - info.st_mtime > _QUIET)):
                    found.append((info.st_size, p))
    return sorted(found, key=lambda row: -row[0])


def kept(keep, sha256, size):
    """Bytes of this download that an earlier try has left behind."""
    return (_halves(keep, sha256, size) or [(0, None)])[0][0]


def forget(keep, sha256, size):
    """The download is no longer needed."""
    for _, p in _halves(keep, sha256, size):
        with contextlib.suppress(OSError):
            p.unlink()


def _claim(keep, sha256, size):
    """The file to work on. Only one of two installers can take over what an earlier try has left."""
    mine = Path(keep) / (".half-" + sha256[:16].lower() + "-" + uuid.uuid4().hex[:12])
    for _, p in _halves(keep, sha256, size):
        try:
            p.rename(mine)
            os.utime(mine)
            break
        except OSError:
            continue
    return mine


def _leave(mine, good):
    """Keep it for the next try, unless it was wrong."""
    with contextlib.suppress(OSError):
        if good and mine.stat().st_size:
            mine.replace(mine.with_name(mine.name[:22]))
        else:
            mine.unlink()


def _open(url, have, size, limit):
    """Ask the original address for everything after the first `have` bytes.

    Returns (answer, first byte it holds). The signed address behind a redirect
    expires, so it is never kept: every request starts from the pinned one.
    """
    headers = {"User-Agent": "KeepCut-Setup/1", "Accept-Encoding": "identity"}
    if have:
        headers["Range"] = "bytes=%d-%d" % (have, size - 1)
    try:
        response = build_opener(_OnlyHTTPS()).open(Request(url, headers=headers), timeout=45)
    except (OSError, ValueError, http.client.HTTPException) as exc:
        raise _Cut from exc
    try:
        _trusted(response.geturl())
        if response.status == 200:
            have = 0  # a site that will not continue sends the whole file again
        elif not have or response.status != 206:
            raise InstallError("http", "下载未返回完整文件，请重试。", response.status)
        elif response.headers.get("Content-Range") != "bytes %d-%d/%d" % (have, size - 1, size):
            raise _Cut
        declared = response.headers.get("Content-Length")
        if declared is not None and (int(declared) > limit or (size and int(declared) != size - have)):
            raise InstallError("size", "安装包容量与官方记录不符。")
    except BaseException:
        response.close()
        raise
    return response, have


def _read(response, out, size, limit, progress):
    while True:
        try:
            chunk = response.read1(65536)  # what is there now: nothing is lost when the connection breaks
        except (OSError, ValueError, http.client.HTTPException) as exc:
            raise _Cut from exc
        if not chunk:
            return
        if out.tell() + len(chunk) > (size or limit):
            raise InstallError("size", "下载超出预期大小，未使用。")
        out.write(chunk)
        if progress is not None:
            progress(out.tell(), size or 0, False)


def _fetch(url, out, size, limit, progress):
    """Fill `out`, going on from what it holds. True: it came in one piece."""
    have, idle, starts, moved = out.seek(0, 2), 0, 0, False
    if size and have == size:
        return False
    for _ in range(_ASKS):
        code, number, weight, now = "network", "", 1, have
        try:
            response, first = _open(url, have, size, limit)
            with response:
                starts += not first
                out.seek(first)
                out.truncate()
                now = first
                try:
                    _read(response, out, size, limit, progress)
                finally:
                    now = out.tell()
            if size is None or now == size:
                return not first
        except _Cut as cut:
            if cut.__cause__ is not None:
                code, number, weight = _net_trouble(cut.__cause__)
            if cut.__cause__ is None or number == 416:
                now = 0  # the site answered with another part: begin again
        now = now if size else 0
        idle, moved = 0 if now > have else idle + weight, moved or now > have
        have = now
        if idle > (len(_WAITS) if moved and weight == 1 else 5) or starts > 4:
            break
        if progress is not None:
            progress(have, size or 0, True)
        with contextlib.suppress(OSError):
            os.utime(out.name)  # still at work on it
        time.sleep(_WAITS[idle - 1] if idle else 1)
    raise InstallError(code, {"blocked": "这个网络不让电脑连到下载网站。", "http": "下载网站暂时拿不到这个文件。"}.get(
        code, "网络断了，自动接了几次都接不上。"), number)


def _digest(stream):
    stream.seek(0)
    h = hashlib.sha256()
    for block in iter(lambda: stream.read(MIB), b""):
        h.update(block)
    return h.hexdigest()


def download_verified(url, sha256, destination, size=None, *, limit=1024*1024*1024, progress=None, keep=None):
    """Only for use after explicit user approval, including by the FFmpeg installer.

    Nothing is used before the whole file matches its pinned SHA-256, in however
    many pieces it came. progress(bytes so far, total, waiting to reconnect) is optional.
    keep: a folder that holds what has arrived for a later try. After use, call forget().
    """
    got = 0
    try:
        _trusted(url)
        if not re.fullmatch("[a-fA-F0-9]{64}", sha256):
            raise InstallError("checksum", "缺少可信的安装文件校验值。")
        if size is not None and not 0 < size <= limit:
            raise InstallError("size", "安装文件超过允许的下载大小。")
        dest = Path(destination)
        if dest.exists() or dest.is_symlink():
            raise InstallError("exists", "同名文件已存在，未覆盖。")
        with _scratch(".verify-", dest.parent) as hold:
            tmp = _claim(keep, sha256, size) if keep is not None and size else hold / "partial"
            good = True
            try:
                with _held(lambda: tmp.open("r+b" if tmp.exists() else "x+b")) as out:
                    for last in (False, True):
                        try:
                            whole = _fetch(url, out, size, limit, progress)
                        finally:
                            got = out.tell()
                        good = bool(got) and _digest(out) == sha256.lower()
                        if good:
                            break
                        # A file joined from several answers gets one clean download. A single answer does not.
                        if whole or last:
                            raise InstallError("checksum", "安装文件校验失败，未安装。")
                        out.seek(0)
                        out.truncate()
                _held(lambda: _commit(tmp, dest))
            finally:
                if tmp.parent != hold:
                    _leave(tmp, good)
        return dest
    except InstallError as exc:
        exc.got = exc.got or got
        raise
    except OSError as exc:
        code, number = _disk_trouble(exc)
        raise InstallError(code, {"space": "电脑空间不够，没有下载完。", "guarded": "下载的文件被防毒软件挡住或拿走了。"}.get(
            code, "下载的文件写不进这台电脑。"), number, got) from exc
    except (ValueError, EOFError, http.client.HTTPException) as exc:
        raise InstallError("network", "无法完成官方文件下载，请检查网络。", got=got) from exc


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
        # Beside the target, not in it: what cannot be cleared must not travel with the programs.
        with _held(lambda: zipfile.ZipFile(archive)) as z, _scratch(".unpack-", folder.parent) as td:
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
                with z.open(entry) as s, (td / name).open("xb") as o:
                    shutil.copyfileobj(s, o, MIB)
            for name in sorted(entries, key=lambda v: v.endswith(".exe")):
                target = folder / name
                _held(lambda: _commit(td / name, target))
                created.append(target)
        return [p.name for p in created]
    except BaseException as exc:
        for p in reversed(created):
            with contextlib.suppress(OSError):
                p.unlink(missing_ok=True)
        if isinstance(exc, OSError):
            code, number = _disk_trouble(exc)
            raise InstallError("archive" if code == "disk" else code, "本机解包失败，现有组件保留。", number) from exc
        if isinstance(exc, (ValueError, zipfile.BadZipFile, EOFError)):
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


@contextlib.contextmanager
def _no_box():
    """A program that lacks a DLL makes Windows open its own error box and wait. Ask for the number instead."""
    try:
        import msvcrt
        before = msvcrt.SetErrorMode(1)
        msvcrt.SetErrorMode(before | 0x8003)  # programs started from here inherit this
    except (ImportError, AttributeError):
        yield
        return
    try:
        yield
    finally:
        msvcrt.SetErrorMode(before)


_START = 180  # seconds for a first start: the antivirus reads a new program before it may run


def _first_start(program):
    """The quick check said no. Allow more time: return if it opens after all, else raise the reason."""
    text = "语音识别程序在这台电脑上打不开。"
    try:
        done = subprocess.run([str(program), "--help"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=_START, cwd=str(program.parent),
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired as exc:
        raise InstallError("slow", text) from exc
    except OSError as exc:
        code, number = _disk_trouble(exc)
        raise InstallError("start" if code == "disk" else code, text, number) from exc
    code = done.returncode & 0xFFFFFFFF
    if code or b"--output-json-full" not in done.stdout:
        raise InstallError("guarded" if code in (0xC0000022, 0xC0000428) else "start", text,
                           "%X" % code if code else "")


def _same(a, b):
    """Two ordinary files with the same content."""
    if b.is_symlink() or not b.is_file() or a.stat().st_size != b.stat().st_size:
        return False
    with a.open("rb") as one, b.open("rb") as two:
        return _digest(one) == _digest(two)


def _apply(item, root, progress=None):
    method = item["method"]
    if method == "brew":
        _brew_install()
        return
    folder = root / {"zip": "bin", "framework": "lib", "file": "models"}[method]
    name = {"zip": "whisper-cli.exe", "framework": "whisper-b5907.dylib", "file": "ggml-small.bin"}[method]
    _mkdir(folder)
    target = folder / name
    # An antivirus may have taken only some of the speech program's files. Those are put back below.
    if method != "zip" and (target.exists() or target.is_symlink()):
        raise InstallError("damaged", "以前装过，但是坏了。")
    reserve = {"zip": 100, "framework": 140, "file": 520}[method] * MIB
    short = item["bytes"] - kept(root, item["sha256"], item["bytes"]) + reserve - shutil.disk_usage(root).free
    if short > 0:
        raise InstallError("space", "可用磁盘空间不足，未开始下载。", short=short)
    with _scratch(".speech-", root) as td:
        watch = {} if progress is None else dict(progress=lambda got, total, waiting: progress(
            item["name"], "wait" if waiting else "download", got, total))
        archive = download_verified(item["url"], item["sha256"], Path(td) / item["file"], item["bytes"], keep=root, **watch)
        if method == "file":
            if not speech_engine._valid_model(archive):
                raise InstallError("model", "多语言模型格式验证失败，未安装。")
            _held(lambda: _commit(archive, target))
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
        if progress is not None:
            progress(item["name"], "test", 0, 0)
        with _no_box():
            if not speech_engine._cli_usable(stage / name):
                _first_start(stage / name)
        there = [n for n in members if (folder / n).exists() or (folder / n).is_symlink()]
        if not all(_held(lambda: _same(stage / n, folder / n)) for n in there):
            raise InstallError("damaged", "以前装过，但是坏了。")  # never overwrite another copy
        saved = []
        try:
            for filename in (n for n in members if n not in there):
                _held(lambda: _commit(stage / filename, folder / filename))
                saved.append(folder / filename)
        except BaseException:
            for new in reversed(saved):
                new.unlink(missing_ok=True)
            raise


def install(needs, root=None, *, approved=False, progress=None):
    """Install selected items only. No writes at all without explicit approval."""
    name = ""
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
            _apply(item, root, progress)
            if item.get("sha256"):
                forget(root, item["sha256"], item["bytes"])
            result["installed"].append(name)
        result.update(code="installed" if result["installed"] else "ready",
                      message="指定的语音组件已就绪，请运行本机语音自检。")
    except InstallError as exc:
        result.update(ok=False, code=exc.code, message=str(exc), failed=name,
                      number=exc.number, got=exc.got, short=exc.short)
    except (OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile, EOFError) as exc:
        code, number = _disk_trouble(exc) if isinstance(exc, OSError) else ("install", "")
        result.update(ok=False, code="install" if code == "disk" else code, failed=name, number=str(number or ""),
                      message="语音组件安装未完成，请查看目录权限、网络和可用空间。")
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

