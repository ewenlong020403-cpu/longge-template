"""Local bridge for the Claude plugin. Never contacts licensing or edits projects."""
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import wave


def _load(name):
    file = Path(__file__).resolve().with_name(name + ".py")
    if not file.is_file() or file.is_symlink():
        raise ImportError(name)
    spec = importlib.util.spec_from_file_location("keepcut_" + name, file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _digest(plan):
    data = json.dumps(plan, sort_keys=True, separators=(",", ":")).encode("utf8")
    return hashlib.sha256(data).hexdigest()


def environment(args):
    check = _load("runtime_check")
    report = check.check(deep=args[0] != "check")
    if args[0] == "repair" and len(args) == 2:
        if report["plan"]["requires_approval"] and _digest(report["plan"]) == args[1]:
            report = check.repair(approved=True, expected_plan=report["plan"])
        elif not report["ok"]:
            report["message"] = "所需组件已变化，请重新检查并确认。"
    report["digest"] = _digest(report["plan"])
    # Consumed internally by live.ts only. Never append these paths to a prompt.
    if report["checks"]["media"]["ok"]:
        ffmpeg, ffprobe, _ = check._choose(None, verify=False)
        report["mediaTools"] = [str(ffmpeg), str(ffprobe)]
    return report


def _valid_project(root, template):
    marker = root / ".longge_template"
    return (root.is_absolute() and root.is_dir() and not root.is_symlink() and
            marker.is_file() and not marker.is_symlink() and marker.stat().st_size < 256 and
            marker.read_text(encoding="utf8").strip() == template and bool(template))


def _source(root, filename):
    # The plugin supplies the current authorized project. Only the relative
    # media name comes from the tool. Never accept a URL, file device or link.
    segments = filename.replace("\\", "/").split("/")
    if (len(filename) > 1024 or any(ord(c) < 32 for c in filename) or
            any(not s or ":" in s or s.startswith(".") or s.endswith((".", " ")) for s in segments)):
        raise ValueError
    current = root
    for segment in segments:
        current = current / segment
        if current.is_symlink() or getattr(current, "is_junction", lambda: False)():
            raise ValueError
    if not current.is_file() or not current.resolve(strict=True).is_relative_to(root.resolve(strict=True)):
        raise ValueError
    if current.suffix.lower() not in (".wav", ".mov", ".mp4", ".m4v", ".m4a", ".mkv", ".webm", ".mp3"):
        raise ValueError
    return current


def _stamp(path):
    f = path.stat()
    return f.st_dev, f.st_ino, f.st_size, f.st_mtime_ns


def _pcm16(path):
    if path.suffix.lower() != ".wav":
        return False
    try:
        with wave.open(str(path), "rb") as w:
            return (w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getcomptype()) == (1, 2, 16000, "NONE")
    except (wave.Error, EOFError):
        return False


def _need(seconds):
    # The plugin follows this instead of a fixed limit, so a long recording gets the time it needs.
    sys.stderr.write("KEEPCUT-NEED %d\n" % math.ceil(seconds))
    sys.stderr.flush()


def transcribe(args):
    speech = _load("speech_engine")
    project, template, filename, language = args
    root = Path(project)
    if not _valid_project(root, template):
        raise ValueError
    source = _source(root, filename)
    before = _stamp(source)
    with tempfile.TemporaryDirectory(prefix="keepcut-local-speech-") as temp:
        wav = source
        if not _pcm16(source):
            check = _load("runtime_check")
            ffmpeg, _, missing = check._choose(None, verify=False)
            if not ffmpeg:
                return dict(ok=False, code="ffmpeg", message="找不到 FFmpeg，请重新打开工作台检查。")
            wav = Path(temp) / "speech.wav"
            cmd = [str(ffmpeg), "-nostdin", "-n", "-hide_banner", "-loglevel", "error",
                   "-threads", "2", "-protocol_whitelist", "file",
                   "-format_whitelist", "wav,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3",
                   "-i", str(source), "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1",
                   "-ar", "16000", "-c:a", "pcm_s16le", "-map_metadata", "-1", str(wav)]
            # The whole file has to be read once. Allow for a big recording on a slow external disk.
            reading = max(240., before[2] / 20e6)
            _need(reading)
            output = subprocess.run(cmd, cwd=temp, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                    timeout=reading, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if output.returncode:
                return dict(ok=False, code="audio", message="找不到可解码的音轨，请确认项目素材有声音并重新打开工作台。")
        try:
            with wave.open(str(wav), "rb") as sound:
                _need(speech.time_limit(sound.getnframes() / sound.getframerate()) + 60)
        except (wave.Error, EOFError):
            pass  # The recogniser below reports an unreadable sound track itself.
        try:
            rows = speech.transcribe(wav, language=language)
        except speech.SpeechError as exc:
            return dict(ok=False, code=exc.code, message=str(exc))
    if not _valid_project(root, template) or before != _stamp(_source(root, filename)):
        raise ValueError
    return dict(ok=True, segments=rows)


def main(args):
    try:
        if args[0] == "speech" and len(args) == 5:
            result = transcribe(args[1:])
        elif args in (["check"], ["test"]) or (len(args) == 2 and args[0] == "repair"):
            result = environment(args)
        else:
            raise ValueError
    except subprocess.TimeoutExpired:
        result = dict(ok=False, code="timeout", message="读取这支素材的声音花太久，已经停下来。原项目已保留。")
    except (ValueError, OSError, IndexError):
        result = dict(ok=False, code="project", message="请确认已打开获授权的项目，使用该项目内的素材副本。原项目已保留。")
    except Exception:
        result = dict(ok=False, code="runtime", message="本机工具未就绪，请重新打开工作台。原项目已保留。")
    sys.stdout.buffer.write((json.dumps(result, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf8"))


if __name__ == "__main__":
    if sys.argv[1:2] == ["speech"]:
        # Stopping the plugin's run ends this program only. Leave through the normal exits,
        # so the recogniser stops with it and the temporary sound file is removed.
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    main(sys.argv[1:])
