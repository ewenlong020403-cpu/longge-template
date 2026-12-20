"""KeepCut local preflight. 'check' and 'test' never install or download."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
import uuid

# Microsoft/winget-pkgs manifests/g/Gyan/FFmpeg/9.1/Gyan.FFmpeg.installer.yaml
# Same size and digest as the upstream GyanD/codexffmpeg release asset.
_WIN_URL = "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-full_build.zip"
_WIN_SHA = "f9a83be8f97b8989a223a15e4af234accd0842bacf7c126af5a3aae759785e48"
_WIN_BYTES = 264268459
_FONT = {"Darwin": "PingFang SC", "Windows": "Microsoft YaHei"}
_BREW = ("/opt/homebrew/bin/brew", "/usr/local/bin/brew")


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
    return p.is_file() and os.access(p, os.X_OK)


def _paths(root):
    local = _root(root) / "bin"
    dirs = [local]
    system = platform.system()
    if system == "Windows":
        dirs[:0] = sorted((d for d in local.glob("ffmpeg-9.1-*")
                           if not d.is_symlink()), reverse=True)
        if os.environ.get("LOCALAPPDATA"):
            wg = Path(os.environ["LOCALAPPDATA"]) / "Microsoft/WinGet"
            dirs += [wg / "Links", *wg.glob("Packages/Gyan.FFmpeg_*/ffmpeg*/bin")]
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


def _run(args, cwd, timeout=15):
    return subprocess.run(list(map(str, args)), cwd=cwd, capture_output=True,
                          stdin=subprocess.DEVNULL, timeout=timeout,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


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


def _choose(root, verify=True):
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
        except (OSError, subprocess.SubprocessError):
            absent = ["ffmpeg"]
        if not absent or selected is None:
            selected, missing = p, absent
        if not absent:
            break
    # Prefer a matching probe over another installation earlier on PATH.
    probes.sort(key=lambda p: not selected or p.parent != selected.parent)
    for p in probes:
        try:
            if not (verify or len(probes) > 1) or _run([p, "-version"], p.parent).returncode == 0:
                return selected, p, missing
        except (OSError, subprocess.SubprocessError):
            pass
    return selected, None, missing + ["ffprobe"]


def configure_path(root=None):
    """Use already-installed tools for this process and children only."""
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
    with tempfile.TemporaryDirectory(prefix="keepcut-media-") as tmp:
        (Path(tmp) / "test.ass").write_text(_ass(font), encoding="utf8")
        ff = [ffmpeg, "-nostdin", "-hide_banner", "-threads", "1"]
        encoded = _run(ff + ["-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=0.4",
                             "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4",
                             "-vf", "ass=test.ass", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                             "-threads", "1", "-preset", "veryfast", "-crf", "16", "-c:a", "aac",
                             "-ar", "48000", "-t", "0.4", "-n", "test.mp4"], tmp, 30)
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


def _media(root):
    font = _FONT.get(platform.system(), "Noto Sans CJK SC")
    ffmpeg, ffprobe, bad = _choose(root)
    if not bad:
        try:
            bad = _roundtrip(ffmpeg, ffprobe, font)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
            bad = ["media_test"]
    return dict(ok=not bad, ffmpeg=ffmpeg is not None and "ffmpeg" not in bad,
                ffprobe=ffprobe is not None and "ffprobe" not in bad, font=font,
                missing=bad, roundtrip=not bad,
                message=("H.264、AAC、音视频解码和中文字幕实测通过。" if not bad else
                         "请补齐中文字体 " + font + " 或系统中文语言包，再重试。" if bad == ["font"] else
                         "FFmpeg 检查失败，缺少或不可用的功能为 " + "、".join(bad) + "。"))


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


def _install_ffmpeg(root, item=None):
    plan = _ffmpeg_plan()
    if not plan["automatic"] or (item is not None and item != plan):
        raise RuntimeError("Media installation plan changed")
    if platform.system() == "Darwin":
        if plan.get("method") == "mac_private":
            def verify(video, probe):
                return not _capabilities(video) and _roundtrip(video, probe, _FONT["Darwin"]) in ([], ["font"])
            _module("mac_media").install(_root(root), approved=True, verify=verify)
            return
        if plan.get("method") != "brew":
            raise RuntimeError("Unknown installation method")
        brew = _brew()
        if not brew:
            raise RuntimeError("Homebrew")
        env = dict(os.environ, HOMEBREW_NO_AUTO_UPDATE="1", HOMEBREW_NO_ANALYTICS="1",
                   HOMEBREW_NO_INSTALL_CLEANUP="1", HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK="1")
        subprocess.run([str(brew), "install", "ffmpeg-full"], check=True, timeout=1800,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, cwd=brew.parent, env=env)
        return
    if platform.system() != "Windows":
        raise RuntimeError("manual")
    installer = _module("runtime_install")
    dest = _root(root) / "bin"
    dest.mkdir(parents=True, exist_ok=True)
    if dest.is_symlink():
        raise RuntimeError("unsafe bin")
    with tempfile.TemporaryDirectory(prefix=".media-", dir=dest) as td:
        folder, archive = Path(td) / "bin", Path(td) / "ffmpeg.zip"
        installer.download_verified(_WIN_URL, _WIN_SHA, archive, _WIN_BYTES)
        folder.mkdir()
        installer.extract_win_tools(archive, folder, ["ffmpeg.exe", "ffprobe.exe"])
        video, probe = folder / "ffmpeg.exe", folder / "ffprobe.exe"
        if _capabilities(video) or _roundtrip(video, probe, _FONT["Windows"]) not in ([], ["font"]):
            raise RuntimeError("media self-test")
        # Publish the verified pair atomically and never overwrite an older copy.
        folder.rename(dest / ("ffmpeg-9.1-" + uuid.uuid4().hex))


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
                  python="请从 python.org 安装 Python 3.10 或更新版本。",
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
        errors.append("需要 Python 3.10 或更新版本。")
    if not media["ok"]:
        needs.append("font" if media["missing"] == ["font"] else "ffmpeg")
        errors.append(media["message"])
    if not speech["ready"]:
        needs.extend(speech.get("needs") or ["speech_runtime"])
        errors.append(speech["message"])
    return dict(ok=not needs, code="ready" if not needs else "needs_repair", needs=needs,
                checks=dict(python=py, media=media, speech=speech), errors=errors, plan=_plan(needs, root),
                message="本机剪辑环境检查通过。" if not needs else " ".join(errors))


def repair(root=None, *, approved=False, expected_plan=None):
    """Only explicit consent can start package-manager or verified downloads."""
    before = check(root, deep=True)
    if expected_plan is not None and before["plan"] != expected_plan:
        before.update(code="plan_changed", message="需要的组件已变化。尚未安装，请核对最新清单后重新确认。")
        return before
    if before["ok"] or not before["plan"]["requires_approval"]:
        return before
    if approved is not True:
        before.update(code="approval_required", message="请先确认所列的组件和下载量。尚未安装。")
        return before
    failures = []
    media_item = next((i for i in before["plan"]["items"] if i.get("name") == "ffmpeg"), None)
    if "ffmpeg" in before["needs"] and media_item and media_item.get("automatic"):
        try:
            _install_ffmpeg(root, media_item)
        except (ImportError, OSError, RuntimeError, ValueError, subprocess.SubprocessError):
            failures.append("FFmpeg 安装未完成，请检查磁盘、网络或包管理器后重试。")
    wanted = [n for n in before["needs"] if n in ("whisper", "model")]
    if wanted:
        try:
            installer = _module("runtime_install")
            voice_plan = installer.plan(wanted, root)
            if voice_plan.get("ok") and voice_plan["items"] == [i for i in before["plan"]["items"] if i.get("name") in wanted]:
                result = installer.install(wanted, root, approved=True)
                if not result["ok"]:
                    failures.append(result["message"])
        except (ImportError, OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError):
            failures.append("语音组件未安装完成，请检查安装包、磁盘或网络后重试。")
    configure_path(root)
    after = check(root, deep=True)
    if failures and not after["ok"]:
        after["code"] = "repair_failed"
        after["errors"].extend(failures)
        after["message"] = " ".join(after["errors"])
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
