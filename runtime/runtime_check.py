"""KeepCut local preflight. 'check' and 'test' never install or download."""
import argparse
import contextlib
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid

# Size and digest as published with the upstream GyanD/codexffmpeg release and on gyan.dev.
# "essentials" is the same version from the same author as "full", at less than half the size. It has
# every filter, encoder and format that KeepCut uses. A "full" that is already installed stays in use.
_WIN_URL = "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip"
_WIN_SHA = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd"
_WIN_BYTES = 119467219
_WIN_TOOLS = 220965888  # both programs unpacked
_PAIR = ("ffprobe.exe", "ffmpeg.exe")  # placed in this order: without ffmpeg.exe a folder never counts
_FONT = {"Darwin": "PingFang SC", "Windows": "Microsoft YaHei"}
_BREW = ("/opt/homebrew/bin/brew", "/usr/local/bin/brew")
# Seconds for one start, for all starts of a quick check, and of a deep one. A program that is new, or
# met by a new virus database, is scanned before it opens. On an older laptop that can take a minute.
_LIMITS = (28, 28, 100)  # the plugin itself stops waiting at 45 and 180
_HELD = (5, 32, 33)  # Windows: refused while another program still has the file
_MOVES = (.5, 1, 2, 3, 5, 5, 10, 10, 10, 10)
_clock = threading.local()


def _module(name):
    path = Path(__file__).resolve().with_name(name + ".py")
    if path.is_symlink() or not path.is_file():
        raise ImportError(name)
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _root(root):
    base = root or os.environ.get("KEEPCUT_RUNTIME_ROOT")
    if base:
        return Path(base).expanduser().absolute()
    home = Path.home()
    if platform.system() == "Darwin":
        base = home / "Library/Application Support"
    elif platform.system() == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA") or home / "AppData/Local")
    else:
        base = home / ".local/share"
    return base / "KeepCut/runtime/v1"


def _executable(p):
    try:
        return p.is_file() and os.access(p, os.X_OK)
    except OSError:  # a folder on PATH that this person may not open
        return False


def _paths(root):
    local = _root(root) / "bin"
    dirs = [local]
    system = platform.system()
    if system == "Windows":
        dirs[:0] = sorted((d for d in local.glob("ffmpeg-9.1-*")
                           if not d.is_symlink()), reverse=True)
        # Somebody may put the whole unpacked package here by hand instead of the two programs alone.
        dirs += [*local.glob("ffmpeg*/bin"), *local.glob("ffmpeg*/ffmpeg*/bin")]
        # winget installs for one user or for the whole computer. A program that is already
        # running does not get the new PATH, so look in the folders themselves.
        for name, place in (("LOCALAPPDATA", "Microsoft/WinGet"), ("ProgramFiles", "WinGet")):
            if os.environ.get(name):
                wg = Path(os.environ[name]) / place
                dirs += [wg / "Links", *wg.glob("Packages/Gyan.FFmpeg*/ffmpeg*/bin")]
    elif system == "Darwin":
        try:
            private = _module("mac_media").destination(_root(root))
            if private.parent == local and not private.is_symlink():
                dirs.insert(0, private)
        except (ImportError, OSError, ValueError, RuntimeError, AttributeError):
            pass
        dirs.extend(Path(x).parents[1] / "opt/ffmpeg-full/bin" for x in _BREW)
    dirs.extend(Path(p) for p in os.get_exec_path())
    if system == "Darwin":
        dirs.extend(Path(x).parent for x in _BREW)
    return list(dict.fromkeys(d for d in dirs if d.is_absolute() and d != Path.cwd()))


@contextlib.contextmanager
def _allow(each, total, hold=0):
    """Seconds for every program started inside: one start, all of them, and a file still in use."""
    outer = getattr(_clock, "limits", None)
    _clock.limits = each, time.monotonic() + total, hold
    try:
        yield
    finally:
        _clock.limits = outer


def _run(args, cwd):
    begun = time.monotonic()
    each, end, hold = getattr(_clock, "limits", None) or (15, begun + 60, 0)
    while True:
        left = min(each, end - time.monotonic())
        if left <= 0:
            raise subprocess.TimeoutExpired("media tool", each)
        try:
            return subprocess.run(list(map(str, args)), cwd=cwd, capture_output=True,
                                  stdin=subprocess.DEVNULL, timeout=left,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError as exc:
            if getattr(exc, "winerror", None) not in _HELD or time.monotonic() - begun >= hold:
                raise
        time.sleep(1)


def _busy(exc):
    """The program is there, but it did not answer in time or another program is still reading it."""
    return isinstance(exc, subprocess.TimeoutExpired) or getattr(exc, "winerror", None) in (32, 33)


@contextlib.contextmanager
def _scratch(prefix, where):
    """A private working folder. What an antivirus still holds when it is cleared is left behind:
    that must never turn a finished step into a failed one. On Windows the folder has the ordinary
    rights of its parent, because a program that is moved out of it keeps them."""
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


def _capabilities(ffmpeg):
    missing = []
    for option, features in [("-filters", ("ass", "loudnorm")), ("-encoders", ("libx264", "aac"))]:
        r = _run([ffmpeg, "-nostdin", "-hide_banner", option], ffmpeg.parent)
        if r.returncode:
            return ["ffmpeg"]
        names = {parts[1] for line in r.stdout.decode("utf8", "replace").splitlines()
                 if len(parts := line.split()) > 1}
        missing.extend("libass" if key == "ass" else key for key in features if key not in names)
    return missing


def _rank(absent):
    """Which copy to prefer: complete, not answering yet, unusable."""
    return 0 if not absent else 1 if absent == ["slow"] else 2


def _choose(root, verify=True):
    """(ffmpeg, ffprobe, what is missing). ["slow"] means that nothing is missing, it only takes long to open."""
    suffix = ".exe" if platform.system() == "Windows" else ""
    dirs = _paths(root)
    def tools(name):
        found = {}
        for d in dirs:
            path = d / (name + suffix)
            if _executable(path):
                found.setdefault(os.path.realpath(path), path)
        return list(found.values())
    encoders, probes = tools("ffmpeg"), tools("ffprobe")
    missing, selected = ["ffmpeg"], None
    for p in encoders:
        try:
            absent = _capabilities(p) if verify or len(encoders) > 1 else []
        except (OSError, subprocess.SubprocessError) as exc:
            absent = ["slow" if _busy(exc) else "ffmpeg"]
        if selected is None or _rank(absent) < _rank(missing):
            selected, missing = p, absent
        if not absent:
            break
    # Prefer a matching probe over another installation earlier on PATH.
    probes.sort(key=lambda p: not selected or p.parent != selected.parent)
    lost = "ffprobe"
    for p in probes:
        try:
            if not (verify or len(probes) > 1) or _run([p, "-version"], p.parent).returncode == 0:
                return selected, p, missing
        except (OSError, subprocess.SubprocessError) as exc:
            lost = "slow" if _busy(exc) else lost
    return selected, None, [*dict.fromkeys(missing + [lost])]


def configure_path(root=None):
    """Use already-installed tools for this process and children only."""
    with _allow(8, 12):  # the workbench is waiting to open: the best copy so far will do
        ffmpeg, ffprobe, _ = _choose(root, verify=False)
    folders = [str(p.parent) for p in (ffmpeg, ffprobe) if p is not None]
    if folders:
        os.environ["PATH"] = os.pathsep.join(dict.fromkeys(folders + os.get_exec_path()))
    return os.environ.get("PATH", "")


def _ass(font):
    return f"""[Script Info]
ScriptType: v4.00+
PlayResX: 320
PlayResY: 180
[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Main,{font},60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
[Events]
Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text
Dialogue: 0,0:00:00.00,0:00:00.20,Main,,0,0,0,,一
Dialogue: 0,0:00:00.20,0:00:00.40,Main,,0,0,0,,剪
"""


def _roundtrip(ffmpeg, ffprobe, font):
    """Exercise ASS, two distinct Chinese glyphs, H.264 and real AAC decoding."""
    with _scratch("keepcut-media-", tempfile.gettempdir()) as tmp:
        (Path(tmp) / "test.ass").write_text(_ass(font), encoding="utf8")
        ff = [ffmpeg, "-nostdin", "-hide_banner", "-threads", "1"]
        encoded = _run(ff + ["-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=0.4",
                             "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4",
                             "-vf", "ass=test.ass", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                             "-threads", "1", "-preset", "veryfast", "-crf", "16", "-c:a", "aac",
                             "-ar", "48000", "-t", "0.4", "-n", "test.mp4"], tmp)
        if encoded.returncode:
            return ["encode"]
        if b"failed to find any fallback" in encoded.stderr.lower():
            return ["font"]
        meta = _run([ffprobe, "-v", "error", "-show_entries", "stream=codec_name,pix_fmt",
                     "-of", "json", "test.mp4"], tmp)
        if meta.returncode:
            return ["ffprobe"]
        streams = json.loads(meta.stdout)["streams"]
        if not any(s.get("codec_name") == "h264" and s.get("pix_fmt") == "yuv420p" for s in streams):
            return ["libx264"]
        if not any(s.get("codec_name") == "aac" for s in streams):
            return ["aac"]
        decode = ff + ["-v", "error", "-xerror", "-i", "test.mp4"]
        audio = _run(decode + ["-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], tmp)
        if audio.returncode or len(audio.stdout) < 11000 or not any(audio.stdout):
            return ["aac_decode"]
        video = _run(decode + ["-map", "0:v:0", "-pix_fmt", "gray", "-f", "rawvideo", "-"], tmp)
        area = 320 * 180
        if video.returncode or len(video.stdout) < area * 4:
            return ["h264_decode"]
        masks = [{i for i, v in enumerate(frame) if v >= 128}
                 for frame in (video.stdout[:area], video.stdout[-area:])]
        if min(map(len, masks)) < 32 or len(masks[0] ^ masks[1]) < 64:
            return ["font"]
    return []


def _lack(bad, font, ours=True):
    """What the person reads: what happened, then what to do."""
    if bad == ["font"]:
        return "请补齐中文字体 " + font + " 或系统中文语言包，再重试。"
    if bad == ["slow"] and not ours:
        return ("电脑里原来那一份处理影片的工具（FFmpeg）开得太慢，或是卡住了。"
                "可以等一两分钟再重新检查，也可以让 KeepCut 装自己的一份。")
    if bad == ["slow"]:
        return ("处理影片的工具已经在电脑里，只是这次开得太慢，多半是防毒软件正在检查它。"
                "请等一两分钟再重新检查，不用重新下载。")
    if "ffmpeg" in bad or "ffprobe" in bad:
        return "这台电脑还没有能用的处理影片的工具（FFmpeg）。"
    if bad[0] in ("encode", "aac_decode", "h264_decode", "media_test"):
        return "处理影片的工具（FFmpeg）在这台电脑上试做影片没有成功。"
    return "这台电脑处理影片的工具（FFmpeg）少了几样功能：" + "、".join(bad) + "。"


def _ours(tool, root):
    if platform.system() == "Windows":
        return bool(re.fullmatch("ffmpeg-9[.]1-[0-9a-f]{32}", tool.parent.name))
    return _root(root) / "bin" in tool.parents


def _media(root):
    font = _FONT.get(platform.system(), "Noto Sans CJK SC")
    ffmpeg, ffprobe, bad = _choose(root)
    if not bad:
        try:
            bad = _roundtrip(ffmpeg, ffprobe, font)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as exc:
            bad = ["slow" if _busy(exc) else "media_test"]
    # Only our own copy is worth waiting for. Another one on this computer may be stuck for good.
    ours = bad == ["slow"] and ffmpeg is not None and _ours(ffmpeg, root)
    return dict(ok=not bad, ffmpeg=ffmpeg is not None and "ffmpeg" not in bad,
                ffprobe=ffprobe is not None and "ffprobe" not in bad, font=font,
                missing=bad, roundtrip=not bad,
                busy=ours, message=_lack(bad, font, ours) if bad else "H.264、AAC、音视频解码和中文字幕实测通过。")


def _brew():
    return next((Path(p) for p in _BREW if _executable(Path(p))), None)


def _ffmpeg_plan():
    if platform.system() == "Windows" and platform.machine().lower() in ("amd64", "x86_64"):
        return dict(name="ffmpeg", label="FFmpeg 9.1 和 ffprobe（仅 KeepCut）",
                    source=_WIN_URL, bytes=_WIN_BYTES, automatic=True)
    if platform.system() == "Darwin":
        try:
            package = _module("mac_media").plan()
            if package.get("automatic"):
                return dict(package, method="mac_private",
                            label="第三方签名组件 · " + package["label"])
        except (ImportError, OSError, RuntimeError, TypeError, ValueError, AttributeError):
            pass
        if _brew():
            return dict(name="ffmpeg", method="brew", label="由已有 Homebrew 安装 ffmpeg-full 及所需依赖，大小由 Homebrew 决定",
                        source="https://formulae.brew.sh/formula/ffmpeg-full", bytes=None, automatic=True)
        msg = "此电脑未找到 Homebrew。请先从 brew.sh 安装，或提供带 libass、libx264 和 AAC 的 FFmpeg 及 ffprobe。"
    else:
        msg = "请安装适配此系统、带 libass、libx264 和 AAC 的完整 FFmpeg 及 ffprobe。"
    return dict(name="ffmpeg", label=msg, automatic=False, bytes=0)


# Why an installation stopped, for the person and for support. The number that may follow the
# code is the system's or the website's own error number.
_KINDS = dict(network="F1", blocked="F2", http="F2", source="F2", range="F2",
              checksum="F3", size="F3", length="F3", archive="F3", binary="F3", signature="F3",
              space="F4", guarded="F5",
              start="F6", test="F6", self_test="F6", version="F6", incompatible="F6",
              other="F7", disk="F7", install="F7", slow="F8", brew="F9",
              model="F3", exists="F10", damaged="F10")
_TOLD = dict(
    F1="网络断了，自动接了几次都接不上。请换一个稳定的网络，再装一次。",
    F2="连不上下载网站，可能是这个网络挡住了它。请改用手机热点，或过半小时再装一次。",
    F3="下载回来的文件不对，已经丢掉，没有用它。请换一个网络，再装一次。",
    F4="%(where)s空间不够，%(short)s再装一次。",
    F5="多半是被防毒软件挡住了。请打开「Windows 安全中心」→「病毒和威胁防护」→「保护历史记录」，"
       "找到%(file)s按允许，再装一次。",
    F6="下载好了，但在这台电脑上打不开。请更新系统、重开电脑，再装一次。",
    F7="碰到没见过的状况。请重开电脑，再装一次。还是不行，就把代号发给龙哥。",
    F8="第一次打开它等太久，防毒软件可能还在检查。请等几分钟，再装一次。",
    F9="Mac 上帮忙装软件的 Homebrew 没能把它装起来。请让你的 Claude Code 或 Codex 执行 "
       "brew install %(brew)s，再回来重新检查。",
    F10="以前装过，但是坏了，也不能直接盖掉。请把这个代号发给龙哥。")
# The same code, but another way out: by the system's number, or by the reason.
_HELD_TOLD = "电脑里别的程序一直占着它，多半是防毒软件还在检查。请等几分钟，再装一次。还是不行，就重开电脑再装。"
_NUMBER_TOLD = {
    "SSL": "连不上下载网站。请先看看电脑的日期和时间对不对，再装一次。还是不行，就改用手机热点。",
    "13": _HELD_TOLD, "32": _HELD_TOLD, "33": _HELD_TOLD,
    "1260": "这台电脑的管理规定不让它打开，多半是公司或学校的电脑。请把代号发给龙哥。",
    **{str(n): "Windows 的「智能应用控制」或电脑的规定不让它打开。请把代号发给龙哥。" for n in range(4550, 4561)}}
_REASON_TOLD = dict(
    path="装组件的文件夹被换成了快捷方式，所以没有继续。请把代号发给龙哥。",
    override="这台电脑另外指定了语音识别程序的位置，那里的文件打不开。请把代号发给龙哥。",
    incompatible="这台 Mac 打不开它。电脑有 Homebrew 的话，请让你的 Claude Code 或 Codex 执行 "
                 "brew install whisper.cpp，再回来重新检查。没有的话，请把代号发给龙哥。")
# The speech program needs Microsoft's Visual C++ files. These numbers: not there, or too old.
_VC = ("C0000135", "C0000139", "C0000142", "C0000005")
_VC_WAY = "winget install --id Microsoft.VCRedist.2015+.x64 -e --accept-source-agreements --accept-package-agreements"
_VC_ASK = "请让你的 Claude Code 或 Codex 执行 " + _VC_WAY + "，Windows 问你就按「是」"
_VC_TOLD = "这台电脑少了微软的一个小组件，或是它太旧。" + _VC_ASK + "，再装一次。"
_NAMES = dict(ffmpeg="处理影片的工具", whisper="语音识别程序", model="听懂讲话的语音模型")
_STEPS = dict(download="下载", open="解开", test="第一次打开", place="放到位置", install="安装")
_LOG = "安装记录.txt"


class _Stop(RuntimeError):
    """An installation that ended for a known reason."""
    def __init__(self, code, number="", short=0, step="install", got=0):
        super().__init__(code)
        self.code = str(code or "other")
        self.number = str(number or "")
        self.short = short  # bytes of disk space missing
        self.step = step
        self.got = got  # bytes that had arrived


def _why(exc):
    """(reason, number, bytes short) of whatever ended an installation. Never its text or a path."""
    if isinstance(getattr(exc, "number", None), str):  # _Stop, or the download module
        return exc.code, exc.number, exc.short
    code = getattr(exc, "code", None)
    if isinstance(code, str) and code not in ("network", "install"):  # mac_media, already precise
        return code, "", 0
    seen = exc.__cause__ or exc if isinstance(code, str) else exc
    while isinstance(getattr(seen, "reason", None), BaseException):  # urllib wraps the real error
        seen = seen.reason
    if type(getattr(seen, "code", None)) is int:
        return "http", str(seen.code), 0
    if isinstance(seen, subprocess.SubprocessError):
        return "slow" if isinstance(seen, subprocess.TimeoutExpired) else "start", "", 0
    reason, number = code or "other", ""
    if isinstance(seen, OSError):
        win, number = getattr(seen, "winerror", None), seen.errno
        if win in (39, 112) or number in (errno.ENOSPC, getattr(errno, "EDQUOT", errno.ENOSPC)):
            reason = "space"
        elif code == "network":
            pass
        elif win in (*_HELD, 225, 226, 1260, *range(4550, 4561)) or (
                platform.system() == "Windows" and (isinstance(seen, (PermissionError, FileNotFoundError))
                                                    or win is None and number == errno.EINVAL)):  # open(): a virus
            reason = "guarded"
        elif win in (14, 193, 216, 740, 14001) or number in (errno.ENOEXEC, 86):
            reason = "start"
        number = win or number
    return reason, str(number or ""), 0


def _remember(root, name, outcome, step="install", got=0):
    """Keep the last few results next to the tools, for support. Never a name, a path or an error
    text, and never sent anywhere."""
    try:
        base = _root(root)
        path = base / _LOG
        if base.is_symlink() or path.is_symlink():
            return
        ask = getattr(sys, "getwindowsversion", None)
        system = "Windows %d.%d.%d" % tuple(ask()[:3]) if ask else platform.system() + " " + platform.release()
        line = " | ".join((time.strftime("%Y-%m-%d %H:%M"), _NAMES.get(name, "组件"), _STEPS.get(step, "安装"),
                           outcome, "已下载 %.1f MB" % (got / 1e6),
                           "剩 %.1f GB" % (shutil.disk_usage(base).free / 1e9),
                           system + " " + platform.machine(), "Python " + platform.python_version()))
        old = []
        if path.is_file() and path.stat().st_size < 65536:
            old = path.read_text(encoding="utf8", errors="replace").splitlines()[-7:]
        path.write_text("\n".join([*old, line]) + "\n", encoding="utf8")
    except (OSError, ValueError):
        pass


def _reason(root, name, exc, said=""):
    """Write down why an installation stopped. Returns (what it was, what to tell the person, code)."""
    reason, number, short = _why(exc)
    kind = _KINDS.get(reason, "F7")
    mark = "-".join([kind, *re.findall("[0-9A-Za-z]+", number)])[:24]
    _remember(root, name, mark + " " + reason, getattr(exc, "step", "install"), getattr(exc, "got", 0))
    drive = _root(root).drive
    if reason == "incompatible" and name != "whisper":
        reason = "version"
    text = (_VC_TOLD if name == "whisper" and number in _VC else _REASON_TOLD.get(reason)
            or kind in ("F2", "F5") and _NUMBER_TOLD.get(number)
            or _TOLD[kind] + ("里面没有，就把代号发给龙哥。" if kind == "F5" and name != "ffmpeg" else "")) % dict(
        where=drive[0].upper() + " 盘" if re.fullmatch("[A-Za-z]:", drive) else "这台电脑",
        short="还差大约 %d MB。请先清出空间，" % (short // 1000000 + 1) if short > 0 else "装到一半就满了。请先清出 1 GB，",
        file=dict(ffmpeg=" ffmpeg ", whisper=" whisper ").get(name, "它"),
        brew=dict(whisper="whisper.cpp").get(name, "ffmpeg-full"))
    if said and reason not in _KINDS and reason not in _REASON_TOLD:
        text = said  # the download module knows better
    return _NAMES.get(name, "组件"), text, mark


def _lines(rows):
    """One sentence for each cause. Two parts that failed for the same cause share one."""
    names = {}
    for name, text, mark in rows:
        names.setdefault((text, mark), []).append(name)
    return ["%s%s没装好：%s（代号 %s）" % ("和".join(who), "都" * (len(who) > 1), text, mark)
            for (text, mark), who in names.items()]


def _failed(root, name, exc, said=""):
    return _lines([_reason(root, name, exc, said)])[0]


def _in_use(exc):
    """Windows refused because another program still has the file. open() tells no more than errno 13."""
    win = getattr(exc, "winerror", None)
    return win in _HELD or win is None and exc.errno == errno.EACCES and platform.system() == "Windows"


def _patient(move, waits):
    """Do `move`, again and again while Windows says that another program still has the file."""
    for wait in (*waits, None):
        try:
            return move()
        except OSError as exc:
            if wait is None or not _in_use(exc):
                raise
        time.sleep(wait)


def _short(folder, need):
    """Bytes of disk space missing, with a little to spare. Zero or less: enough."""
    return need + 64 * 1024 * 1024 - shutil.disk_usage(folder).free


def _sweep(root):
    """Clear what our own earlier tries have left once nobody works on it any more. Nothing else.

    A working folder changes at every step, at most some ten minutes apart, except during a download.
    A download that is under way shows in its ".half-" file. Older versions had neither: hours for those.
    """
    base, now = _root(root), time.time()
    rows, folders, busy = [], (base, base / "bin"), False
    for folder in folders:
        with contextlib.suppress(OSError):
            if not folder.is_symlink():
                rows += folder.iterdir()
    for p in rows:
        with contextlib.suppress(OSError):
            if re.fullmatch(r"\.half-[0-9a-f]{16}(-[0-9a-f]{12})?", p.name) and not p.is_symlink() and p.is_file():
                age = now - p.stat().st_mtime
                busy = busy or p.name.count("-") == 2 and age < 180
                if age > 3 * 86400:
                    p.unlink()
    for p in rows:
        with contextlib.suppress(OSError):
            new = re.fullmatch(r"\.(media|speech)-[0-9a-f]{12}", p.name) or (
                re.fullmatch(r"ffmpeg-9\.1-[0-9a-f]{32}", p.name) and not (p / "ffmpeg.exe").exists())
            old = re.fullmatch(r"\.(media|speech)-[0-9a-z_]{8}", p.name)
            if (new and not busy or old) and p.is_dir() and not p.is_symlink() \
                    and now - p.stat().st_mtime > (1800 if new else 6 * 3600):
                shutil.rmtree(p, ignore_errors=True)


def _prove(folder):
    """Raise unless both programs open on this computer and make a small film."""
    video, probe = folder / "ffmpeg.exe", folder / "ffprobe.exe"
    bad = _capabilities(video) or _roundtrip(video, probe, _FONT["Windows"])
    if bad in ([], ["font"]):
        return
    for tool in (video, probe):  # does it open at all?
        code = _run([tool, "-version"], folder).returncode & 0xFFFFFFFF
        if code:
            raise _Stop("guarded" if code in (0xC0000022, 0xC0000428) else "start", "%X" % code)
    raise _Stop("test", "-".join(bad))


def _place(source, target):
    part = target.with_name(target.name + ".part")
    first, second = hashlib.sha256(), hashlib.sha256()
    with source.open("rb") as src, part.open("wb") as out:
        for block in iter(lambda: src.read(1024 * 1024), b""):
            first.update(block)
            out.write(block)
    with part.open("rb") as copy:
        for block in iter(lambda: copy.read(1024 * 1024), b""):
            second.update(block)
    if first.digest() != second.digest():
        raise _Stop("checksum")
    _patient(lambda: part.rename(target), _MOVES[:7])


def _publish(folder, dest):
    """Put the tested pair in its place and return that folder. An older copy is never overwritten.

    Windows refuses to move a folder while an antivirus still reads in it. Wait about a minute,
    then copy the programs one by one, compare each copy, and try the pair again. Any other refusal
    goes straight to copying, unless copying cannot help: disk full, name taken, or called a virus.
    """
    home = dest / ("ffmpeg-9.1-" + uuid.uuid4().hex)
    try:
        _patient(lambda: folder.rename(home), _MOVES)
    except OSError as exc:
        if _why(exc)[0] == "space" or getattr(exc, "winerror", None) in (183, 225, 226):
            raise
        short = _short(dest, _WIN_TOOLS)
        if short > 0:
            raise _Stop("space", short=short) from exc
        home.mkdir()
        try:
            for name in _PAIR:
                _patient(lambda: _place(folder / name, home / name), _MOVES[:7])
            _prove(home)
        except BaseException:
            shutil.rmtree(home, ignore_errors=True)
            raise
    if not all((home / name).is_file() for name in _PAIR):
        raise _Stop("guarded")
    return home


def _install_windows(root, progress=None):
    """Download, unpack, try out, then put in place. Returns the new folder."""
    step, got = "download", 0

    def now(name, done=0, total=0):
        nonlocal step, got
        step, got = "download" if name == "wait" else name, done or got
        if progress is not None:
            progress("ffmpeg", name, done, total)

    installer = _module("runtime_install")
    base = _root(root)
    dest = base / "bin"
    need = _WIN_BYTES + _WIN_TOOLS
    try:
        dest.mkdir(parents=True, exist_ok=True)
        if dest.is_symlink():
            raise _Stop("path")
        _sweep(root)
        need -= installer.kept(base, _WIN_SHA, _WIN_BYTES)
        if _short(dest, need) > 0:
            raise _Stop("space")
        watch = {} if progress is None else dict(
            progress=lambda done, total, waiting: now("wait" if waiting else "download", done, total))
        with _scratch(".media-", dest) as hold:
            folder, archive = hold / "bin", hold / "ffmpeg.zip"
            installer.download_verified(_WIN_URL, _WIN_SHA, archive, _WIN_BYTES, keep=base, **watch)
            now("open")
            folder.mkdir()
            installer.extract_win_tools(archive, folder, ["ffmpeg.exe", "ffprobe.exe"])
            with contextlib.suppress(OSError):
                archive.unlink()
            now("test")
            with _allow(240, 600, 60):
                _prove(folder)
                now("place")
                home = _publish(folder, dest)
            installer.forget(base, _WIN_SHA, _WIN_BYTES)  # until here, trying again needs no download
            return home
    except Exception as exc:
        reason, number, short = _why(exc)
        if reason == "space" and short <= 0:
            with contextlib.suppress(OSError):
                short = _short(dest, need)
        raise _Stop(reason, number, short, step, getattr(exc, "got", 0) or got) from exc


def _install_ffmpeg(root, item=None, progress=None):
    """Returns the new folder on Windows."""
    plan = _ffmpeg_plan()
    if not plan["automatic"] or (item is not None and item != plan):
        raise RuntimeError("Media installation plan changed")
    if platform.system() == "Darwin":
        if plan.get("method") == "mac_private":
            def verify(video, probe):
                return not _capabilities(video) and _roundtrip(video, probe, _FONT["Darwin"]) in ([], ["font"])
            try:
                with _allow(120, 300):
                    _module("mac_media").install(_root(root), approved=True, verify=verify)
            except RuntimeError as exc:
                if getattr(exc, "code", None) != "space":
                    raise
                base = _root(root)
                raise _Stop("space", short=_short(base if base.is_dir() else Path.home(), plan["bytes"] + 256 * 1024 * 1024)) from exc
            return
        if plan.get("method") != "brew":
            raise RuntimeError("Unknown installation method")
        brew = _brew()
        if not brew:
            raise _Stop("brew")
        env = dict(os.environ, HOMEBREW_NO_AUTO_UPDATE="1", HOMEBREW_NO_ANALYTICS="1",
                   HOMEBREW_NO_INSTALL_CLEANUP="1", HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK="1")
        try:
            subprocess.run([str(brew), "install", "ffmpeg-full"], check=True, timeout=1800,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, cwd=brew.parent, env=env)
        except (OSError, subprocess.SubprocessError) as exc:
            raise _Stop("brew", getattr(exc, "returncode", "")) from exc
        return
    if platform.system() != "Windows":
        raise RuntimeError("manual")
    return _install_windows(root, progress)


def _plan(needs, root):
    items = []
    speech = [v for v in needs if v in ("whisper", "model")]
    if speech:
        try:
            voice = _module("runtime_install").plan(speech, root)
            items.extend(voice["items"])
            if not voice.get("ok"):
                items.append(dict(name="speech", label=voice["message"], automatic=False))
        except (ImportError, OSError, RuntimeError, KeyError, ValueError):
            items.append(dict(name="speech", label="请更新完整的工作台，语音安装组件不可用。", automatic=False))
    if "ffmpeg" in needs:
        items.append(_ffmpeg_plan())
    labels = dict(font="请通过操作系统添加中文字体或中文语言包。",
                  media_busy="处理影片的工具已经在电脑里，请等一两分钟再重新检查。",
                  python="请装 Python 3.14：https://www.python.org/downloads/release/python-31411/ （不要按首页最上面那颗，那是 3.15，高级画面还不支持）。",
                  speech_runtime="请更新完整的工作台并重新运行自检。")
    for part in needs:
        if part in labels:
            items.append(dict(name=part, label=labels[part], automatic=False))
    manual = [x["label"] for x in items if x.get("automatic") is False]
    return dict(ok=not manual, needs=needs, items=items, manual=manual,
                bytes=sum(x.get("bytes") or 0 for x in items),
                size_unknown=any(x.get("bytes") is None and x.get("automatic", True) for x in items),
                requires_approval=any(x.get("automatic", True) for x in items))


def check(root=None, *, deep=False):
    """No network. A deep check runs a local model with generated silence."""
    py = dict(ok=sys.version_info >= (3, 10), version=platform.python_version())
    _sweep(root)
    with _allow(_LIMITS[0], _LIMITS[2 if deep else 1], 3):
        media = _media(root)
    try:
        engine = _module("speech_engine")
        speech = engine.probe(root) if deep else engine.diagnose(root)
    except (ImportError, OSError, RuntimeError, ValueError, AttributeError):
        speech = dict(ready=False, needs=["speech_runtime"], code="missing_speech_runtime",
                      message="语音检查组件无法加载，请更新完整的工作台。")
    needs, errors = [], []
    if not py["ok"]:
        needs.append("python")
        errors.append("需要 Python 3.10 或更新版本，请装 3.14。")
    if not media["ok"]:
        # Slow is not missing: never offer to download again what is already there.
        needs.append("font" if media["missing"] == ["font"] else
                     "media_busy" if media.get("busy") else "ffmpeg")
        errors.append(media["message"])
    if not speech["ready"]:
        needs.extend(speech.get("needs") or ["speech_runtime"])
        errors.append(speech["message"])
    return dict(ok=not needs, code="ready" if not needs else "needs_repair", needs=needs,
                checks=dict(python=py, media=media, speech=speech), errors=errors, plan=_plan(needs, root),
                message="本机剪辑环境检查通过。" if not needs else " ".join(errors))


def repair(root=None, *, approved=False, expected_plan=None, progress=None):
    """Only explicit consent can start package-manager or verified downloads.

    progress(component, step, bytes so far, bytes in all) is optional.
    """
    before = check(root, deep=True)
    if expected_plan is not None and before["plan"] != expected_plan:
        before.update(code="plan_changed", message="需要的组件已变化。尚未安装，请核对最新清单后重新确认。")
        return before
    if before["ok"] or not before["plan"]["requires_approval"]:
        return before
    if approved is not True:
        before.update(code="approval_required", message="请先确认所列的组件和下载量。尚未安装。")
        return before
    stopped, home = {}, None
    watch = {} if progress is None else dict(progress=progress)
    media_item = next((i for i in before["plan"]["items"] if i.get("name") == "ffmpeg"), None)
    if "ffmpeg" in before["needs"] and media_item and media_item.get("automatic"):
        try:
            home = _install_ffmpeg(root, media_item, **watch)
            _remember(root, "ffmpeg", "装好了", got=media_item.get("bytes") or 0)
        except Exception as exc:
            stopped["media"] = _reason(root, "ffmpeg", exc)
    wanted = [n for n in before["needs"] if n in ("whisper", "model")]
    if wanted:
        try:
            installer = _module("runtime_install")
            voice_plan = installer.plan(wanted, root)
            if voice_plan.get("ok") and voice_plan["items"] == [i for i in before["plan"]["items"] if i.get("name") in wanted]:
                result = installer.install(wanted, root, approved=True, **watch)
                if not result["ok"]:
                    stopped["speech"] = _reason(root, result.get("failed") or wanted[0], _Stop(
                        result.get("code"), result.get("number"), result.get("short") or 0,
                        got=result.get("got") or 0), result.get("message"))
        except Exception as exc:
            stopped["speech"] = _reason(root, wanted[0], exc)
    configure_path(root)
    if progress is not None:
        progress("", "check", 0, 0)
    after = check(root, deep=True)
    parts = after["checks"]
    if home and not parts["media"]["ok"] and not all((home / name).is_file() for name in _PAIR):
        stopped["media"] = _reason(root, "ffmpeg", _Stop("guarded"))  # taken away right after it worked
    left = {part: row for part, row in stopped.items()
            if not parts[part].get("ok" if part == "media" else "ready")}
    if left and not after["ok"]:
        after["code"] = "repair_failed"
        # The reason takes the place of the plain "not there" line about the same part.
        plain = {parts[part].get("message") for part in left}
        rows = after["errors"] = _lines(left.values()) + [line for line in after["errors"] if line not in plain]
        after["message"] = rows[0] if len(rows) == 1 else "\n".join("%d. %s" % row for row in enumerate(rows, 1))
    return after


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("action", choices=("check", "test", "repair"))
    args.add_argument("--approve", action="store_true", help="允许安装缺少的组件")
    options = args.parse_args()
    if options.approve and options.action != "repair":
        args.error("--approve applies only to repair")
    try:
        result = repair(approved=options.approve) if options.action == "repair" else check(deep=options.action == "test")
    except Exception:
        result = dict(ok=False, code="check_failed", message="环境检测失败，请更新工作台后重试。")
    data = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    sys.stdout.buffer.write((data + "\n").encode("utf8"))
    if result.get("ok"):
        return 0
    return {"approval_required": 3, "plan_changed": 3, "repair_failed": 1, "check_failed": 1}.get(result.get("code"), 2)


if __name__ == "__main__":
    raise SystemExit(main())
