"""Local speech recognition. No network access and no runtime installation here."""
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import wave

_LIBRARY = "whisper-b5907.dylib"
_ZH_PROMPT = "以下是普通话视频的简体中文字幕。"


class SpeechError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def runtime_root(root=None):
    custom = root or os.environ.get("KEEPCUT_RUNTIME_ROOT")
    if custom:
        return Path(custom).expanduser().absolute()
    home = Path.home()
    if sys.platform == "darwin":
        base = home / "Library/Application Support"
    elif os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or home / "AppData/Local")
    else:
        base = home / ".local/share"
    return base / "KeepCut/runtime/v1"


def _valid_model(path):
    try:
        if not path.is_file() or path.stat().st_size < 12_000_000:
            return False
        with path.open("rb") as f:
            magic, vocab, ctx, size, *fields = struct.unpack("<12I", f.read(48))
        # whisper.cpp ggml. English-only models have vocab 51864.
        if magic != 0x67676D6C or vocab not in (51865, 51866) or ctx != 1500:
            return False
        # Catch truncated standard fp16 base/small models without a 488 MB read.
        known = {512: 147951465, 768: 487601967}
        if fields[-1] == 1 and size in known and path.stat().st_size != known[size]:
            return False
        return size in (384, 512, 768, 1024, 1280)
    except (OSError, ValueError, struct.error):
        return False


def _components(root=None):
    root = runtime_root(root)
    binary = "whisper-cli.exe" if os.name == "nt" else "whisper-cli"
    exe = os.environ.get("KEEPCUT_WHISPER_CLI")
    if exe:
        bins = [Path(exe).expanduser()]
    else:
        bins = [root / "bin" / binary]
        if sys.platform == "darwin":
            bins += [Path("/opt/homebrew/bin") / binary, Path("/usr/local/bin") / binary]
        for folder in os.get_exec_path():
            d = Path(folder)
            if d.is_absolute() and d != Path.cwd():
                bins.append(d / binary)
    cli = next((b for b in bins if b.is_absolute() and b.is_file()
                and os.access(b, os.X_OK) and (os.name != "nt" or b.suffix.lower() == ".exe")), None)
    lib = root / "lib" / _LIBRARY
    if (not exe and sys.platform == "darwin" and not lib.parent.is_symlink()
            and lib.is_file() and not lib.is_symlink() and not (root / "bin" / binary).is_file()):
        cli = lib
    model = os.environ.get("KEEPCUT_WHISPER_MODEL")
    if model:
        models = [Path(model).expanduser()]
    else:
        home = Path.home()
        folders = [root / "models", home / ".cache/whisper.cpp",
                   home / ".cache/whisper", home / ".cache/hyperframes/whisper/models",
                   home / ".cache/weini/models"]
        names = ("small", "base", "small-q5_1", "base-q5_1", "small-q8_0", "base-q8_0",
                 "medium", "large-v3-turbo", "tiny")
        models = [d / ("ggml-" + n + ".bin") for d in folders for n in names]
    model = next((m for m in models if m.is_absolute() and _valid_model(m)), None)
    return cli, model


def _status(cli, model):
    needs = []
    if cli is None:
        needs.append("whisper")
    if model is None:
        needs.append("model")
    code = {0: "ready", 1: "missing_" + (needs or [""])[0], 2: "missing_speech"}[len(needs)]
    names = {"whisper": "语音识别程序", "model": "多语言识别模型"}
    message = ("本机离线转写组件已找到。" if not needs else
               "本机缺少可用的" + "和".join(names[n] for n in needs) +
               "。请先在电脑上补齐语音识别组件，再用原项目继续。")
    return dict(ready=not needs, available=not needs, engine="whisper.cpp",
                model=model.name if model else "", code=code, needs=needs, message=message)


def diagnose(root=None):
    """Find installed files only. Never start an executable or download a model."""
    return _status(*_components(root))


def _lang(language):
    if not isinstance(language, str):
        raise SpeechError("language", "请用 auto 或语种代码，例如 zh、en、ms。")
    lang = language.strip().lower().replace("_", "-")
    if not re.fullmatch(r"auto|[a-z]{2,3}(?:-[a-z]{2,8}){0,2}", lang):
        raise SpeechError("language", "请用 auto 或语种代码，例如 zh、en、ms。")
    return lang.split("-")[0]


def _duration(path, cancelled=None):
    try:
        with wave.open(str(path), "rb") as wav:
            if (wav.getnchannels(), wav.getframerate(), wav.getsampwidth(), wav.getcomptype()) != (1, 16000, 2, "NONE"):
                raise ValueError
            n = wav.getnframes()
            if not n:
                raise ValueError
            wav.setpos(n - 1)
            if len(wav.readframes(1)) != 2:
                raise ValueError
            wav.rewind()
            while True:
                _check(cancelled)
                block = wav.readframes(32000)
                if not block:
                    raise SpeechError("no_speech", "这条音轨是静音，请选择带人声的音轨。")
                if any(block):
                    break
            return n / 16000
    except (wave.Error, EOFError, OSError, ValueError, struct.error) as exc:
        raise SpeechError("audio", "需要完整的 16 kHz 单声道 PCM16 WAV 音频。") from exc


def _check(cancelled):
    if cancelled is not None and cancelled():
        raise SpeechError("cancelled", "本机转写已停止，未写入字幕。")


def _sentences(row, begin, end, text):
    # Split only at real token timestamps. Preserve the full text if tokenization
    # cannot be reconstructed, including when a UTF-8 character spans two tokens.
    tokens = [r for r in row.get("tokens", []) if not r.get("text", "").startswith("[_")]
    if "".join(r.get("text", "") for r in tokens).strip() != text:
        return [(begin, end, text)]
    part, left, lines = "", begin, []
    for tok in tokens:
        v = tok["text"]
        pt = tok["offsets"]["from"] / 1000
        cjk = re.search(r"[\u3040-\u9fff\uac00-\ud7af]", part + v)
        limit = 28 if cjk else 48
        boundary = v.startswith(" ") or re.match(r"[\u3040-\u9fff\uac00-\ud7af]", v)
        punctuation = re.search(r"[。！？!?，,；;.]$", part.rstrip())
        long_line = len((part + v).strip()) > limit and not re.match(r"^[。，！？!?,.;]", v)
        if (pt - left >= .6 and end - pt >= .4 and
                ((punctuation and (pt - left > 1.5 or len(part) > 10)) or
                 (boundary and (long_line or pt - left > 4.5)))) or (
                long_line and len((part + v).strip()) > (42 if cjk else 69)
                and pt - left > .04 and end - pt > .04):
            if part.strip():
                lines.append((left, pt, part.strip()))
                part, left = "", pt
        part += v
    if part.strip():
        lines.append((left, end, part.strip()))
    return lines


def _parse(doc, seconds):
    result = []
    edge = 0.
    for row in doc["transcription"]:
        start, end = (float(row["offsets"][k]) / 1000 for k in ("from", "to"))
        if not math.isfinite(start) or not math.isfinite(end) or end < start:
            raise ValueError("invalid timestamp")
        text = row["text"].strip()
        if not text or re.fullmatch(r"[\[(（](music|silence|applause|音乐|音樂|掌声|掌聲)[\])）]", text, re.I):
            continue
        for a, b, phrase in _sentences(row, start, end, text):
            a, b = max(edge, a, 0.), min(seconds, b)
            if b - a > .03 + 1e-8 and phrase:
                result.append(dict(s=a, e=b, t=phrase))
                edge = b
    if not result:
        raise SpeechError("no_speech", "未识别到清楚的人声。请确认选择了带人声的音轨。")
    return result


def time_limit(seconds):
    """Longest a recording of this length may take. Also tells the plugin how long to wait."""
    return max(240., seconds * 9)


def _arrives(line):
    """whisper-cli.exe reads its arguments in the system code page. What that page does not have arrives as question marks."""
    if os.name != "nt":
        return True
    try:
        return bool(line.encode("mbcs"))
    except (UnicodeError, LookupError):
        return False


def _desk(model):
    """A folder of its own for every run, so two at once never meet. On Windows next to the model: from there the model has a plain name too."""
    if os.name == "nt":
        for old in model.parent.glob("keepcut-speech-*"):
            # Left behind when the computer was switched off in the middle. No run lasts this long.
            try:
                if time.time() - old.stat().st_mtime > 7 * 86400 and old.is_dir() and not old.is_symlink():
                    shutil.rmtree(old, ignore_errors=True)
            except OSError:
                pass
        try:
            return tempfile.TemporaryDirectory(prefix="keepcut-speech-", dir=model.parent, ignore_cleanup_errors=True)
        except OSError:
            pass
    return tempfile.TemporaryDirectory(prefix="keepcut-speech-", ignore_cleanup_errors=os.name == "nt")


def _run(wav, seconds, lang, cancelled, root, probing=False):
    _check(cancelled)
    cli, model = _components(root)
    if not cli or not model:
        d = _status(cli, model)
        raise SpeechError(d["code"], d["message"])
    with _desk(model) as td:
        dest = Path(td) / "speech"
        # whisper-cli.exe loses every letter in a path that the system code page does not have. Give it plain names only.
        sound, words, brain = str(wav), str(dest), str(model)
        if os.name == "nt":
            try:
                shutil.copyfile(wav, Path(td) / "in.wav")
            except OSError as exc:
                raise SpeechError("storage", "电脑硬盘空间不够，或暂时写不进去，还没开始识别。请先清出一点空间再试。") from exc
            sound, words = "in.wav", "speech"
            if Path(td).parent == model.parent:
                brain = "..\\" + model.name
        args = [str(cli), "-m", brain, "-l", lang, "-t", "2", "-ng", "-bs", "3",
                "-bo", "3", "-np", "-ojf", "-of", words, "-f", sound]
        if cli.name == _LIBRARY:
            args = [sys.executable, "-I", "-B", str(Path(__file__).resolve()), "--mac",
                    str(cli), str(model), lang, str(wav), str(dest.with_suffix(".json")), str(int(probing))]
        elif probing:
            args.extend(["-nf"])
        elif lang == "zh":
            if _arrives(_ZH_PROMPT):
                args.extend(["--prompt", _ZH_PROMPT])
        limit = time.monotonic() + time_limit(seconds)
        try:
            proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, cwd=td,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                while proc.poll() is None:
                    _check(cancelled)
                    if time.monotonic() > limit:
                        raise SpeechError("timeout", "本机转写超时，原项目已保留。请检查电脑负载后重试。")
                    time.sleep(.2)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
            _check(cancelled)
            if proc.returncode or not dest.with_suffix(".json").is_file():
                raise SpeechError("engine", "本机识别程序运行失败，请检查语种和识别组件后重试。")
            doc = json.loads(dest.with_suffix(".json").read_text(encoding="utf-8-sig", errors="replace"))
            if probing:
                if not isinstance(doc.get("transcription"), list) or doc.get("model", {}).get("multilingual") is False:
                    raise SpeechError("engine", "本机语音模型自检未通过，请重新核对多语言模型。")
                return
            return _parse(doc, seconds)
        except OSError as exc:
            raise SpeechError("engine", "本机无法运行识别程序，请检查识别组件权限及兼容性。") from exc
        except (ValueError, TypeError, KeyError, AttributeError) as exc:
            raise SpeechError("result", "识别结果格式不完整，未写入字幕。") from exc


def _cli_usable(cli):
    if cli is None:
        return False
    try:
        args = ([sys.executable, "-I", "-B", str(Path(__file__).resolve()), "--mac", str(cli)]
                if cli.name == _LIBRARY else [str(cli), "--help"])
        help_text = subprocess.run(args, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=12,
                                   cwd=str(cli.parent), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return help_text.returncode == 0 and b"--output-json-full" in help_text.stdout
    except (OSError, subprocess.SubprocessError):
        return False


def probe(root=None, *, cancelled=None):
    """Open the real model with one second of silence. No customer media read."""
    d = diagnose(root)
    d["tested"] = False
    if not d["ready"]:
        return d
    try:
        _check(cancelled)
        with tempfile.TemporaryDirectory(prefix="keepcut-check-") as td:
            wav = Path(td) / "self-test.wav"
            with wave.open(str(wav), "wb") as out:
                out.setparams((1, 2, 16000, 0, "NONE", ""))
                out.writeframes(bytes(32000))
            _run(wav, 1., "en", cancelled, root, probing=True)
        d.update(tested=True, message="本机识别程序和多语言模型加载成功。")
    except SpeechError as exc:
        d.update(code=exc.code, ready=False, available=False, message=str(exc))
        if exc.code in ("engine", "result"):
            cls = "whisper" if exc.code == "result" or not _cli_usable(_components(root)[0]) else "model"
            d["needs"] = [cls]
            d["message"] = ("语音程序不兼容或缺少运行库，请修复识别程序。" if cls == "whisper"
                            else "识别程序可启动，但模型加载测试失败。请检查多语言模型及内存。")
    except OSError:
        d.update(code="storage", ready=False, available=False, message="本机暂时无法创建语音自检文件。")
    return d


def transcribe(wav_path, language="auto", *, cancelled=None, root=None):
    """Run local whisper.cpp only. Audio never leaves this device."""
    _check(cancelled)
    lang = _lang(language)
    wav = Path(wav_path).absolute()
    seconds = _duration(wav, cancelled)
    return _run(wav, seconds, lang, cancelled, root)



def _native_mac(args):
    """Only in an isolated subprocess. ABI fixed to ggml-org whisper.cpp b5907.

    Keep the C structures aligned with include/whisper.h at b5907. No invocation
    of a shell, compiler or package manager. The two runners emit the same JSON.
    """
    import array
    import codecs
    import ctypes as c
    if sys.platform != "darwin" or c.sizeof(c.c_void_p) != 8 or len(args) not in (1, 6):
        return 2
    file = Path(args[0])
    if not file.is_absolute() or file.name != _LIBRARY or file.is_symlink():
        return 2
    lib = c.CDLL(str(file))
    B, F, I, S, P, Z = c.c_bool, c.c_float, c.c_int, c.c_char_p, c.c_void_p, c.c_size_t

    def bind(name, result, *inputs):
        fn = getattr(lib, "whisper_" + name)
        fn.argtypes, fn.restype = list(inputs), result
        return fn

    if bind("version", S)() not in (b"1.9.6", b"1.9.6-dev"):
        return 3
    # Match whisper-cli's initialisation. Some system builds use dynamic CPU
    # backends. The official XCFramework bundles the CPU implementation.
    if hasattr(lib, "ggml_backend_load_all"):
        lib.ggml_backend_load_all.argtypes = []
        lib.ggml_backend_load_all.restype = None
        lib.ggml_backend_load_all()
    if hasattr(lib, "ggml_backend_dev_count"):
        lib.ggml_backend_dev_count.argtypes = []
        lib.ggml_backend_dev_count.restype = Z
        if not lib.ggml_backend_dev_count():
            return 3

    class Context(c.Structure):
        _fields_ = [("use_gpu", B), ("flash_attn", B), ("gpu_device", I), ("dtw", B),
                    ("preset", I), ("n_top", I), ("n_heads", Z), ("heads", P), ("mem", Z)]

    class VAD(c.Structure):
        _fields_ = [("threshold", F), ("speech", I), ("silence", I), ("maximum", F),
                    ("pad", I), ("overlap", F)]

    class Full(c.Structure):
        _fields_ = [
            ("strategy", I), ("threads", I), ("max_text_ctx", I), ("offset", I), ("duration", I),
            ("translate", B), ("no_context", B), ("no_timestamps", B), ("single_segment", B),
            ("special", B), ("progress", B), ("realtime", B), ("timestamps", B),
            ("token_times", B), ("thold_pt", F), ("thold_ptsum", F), ("max_len", I),
            ("split_on_word", B), ("max_tokens", I), ("debug", B), ("audio_ctx", I),
            ("tdrz", B), ("suppress_regex", S), ("prompt", S), ("carry", B),
            ("prompt_tokens", P), ("prompt_n", I), ("language", S), ("detect", B),
            ("suppress_blank", B), ("suppress_nst", B), ("temperature", F),
            ("max_initial_ts", F), ("length_penalty", F), ("increment", F),
            ("entropy", F), ("logprob", F), ("no_speech", F), ("best_of", I),
            ("beam_size", I), ("patience", F), ("callbacks", P * 10), ("grammar", P),
            ("grammar_count", Z), ("start_rule", Z), ("grammar_penalty", F), ("vad", B),
            ("vad_path", S), ("vad_params", VAD)]

    ctx_params = bind("context_default_params", Context)()
    opts = bind("full_default_params", Full, I)(0)
    if opts.strategy != 0 or opts.language != b"en" or not (0 < opts.threads < 4096):
        return 4
    init = bind("init_from_file_with_params", P, S, Context)
    close = bind("free", None, P)
    multi = bind("is_multilingual", I, P)
    run = bind("full", I, P, Full, c.POINTER(F), I)
    count = bind("full_n_segments", I, P)
    text = bind("full_get_segment_text", S, P, I)
    first = bind("full_get_segment_t0", c.c_int64, P, I)
    last = bind("full_get_segment_t1", c.c_int64, P, I)
    tokens = bind("full_n_tokens", I, P, I)
    token = bind("full_get_token_text", S, P, I, I)
    token_id = bind("full_get_token_id", I, P, I, I)
    begin = bind("full_get_token_t0", c.c_int64, P, I, I)
    finish = bind("full_get_token_t1", c.c_int64, P, I, I)
    eot = bind("token_eot", I, P)
    if len(args) == 1:
        print("--output-json-full")
        return 0
    _, model, lang, audio, dest, probing = args
    lang = _lang(lang)
    _duration_checked = _duration(audio) if probing != "1" else 1
    if _duration_checked * 16000 >= 2**31:
        return 5
    ctx_params.use_gpu = False
    ctx = init(os.fsencode(model), ctx_params)
    if not ctx:
        return 6
    try:
        if not multi(ctx):
            return 6
        opts.threads, opts.strategy, opts.beam_size, opts.best_of = 2, 1, 3, 3
        opts.special = opts.progress = opts.realtime = opts.timestamps = False
        opts.token_times = True
        opts.thold_pt = .01
        opts.language = lang.encode("ascii")
        if probing == "1":
            opts.increment = 0
        elif lang == "zh":
            opts.prompt = _ZH_PROMPT.encode()
        pcm = array.array("f")
        with wave.open(audio, "rb") as source:
            if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 16000):
                return 5
            while True:
                block = source.readframes(32000)
                if not block:
                    break
                pcm.extend(v / 32768. for v in memoryview(block).cast("h"))
        if not pcm or run(ctx, opts, (F * len(pcm)).from_buffer(pcm), len(pcm)):
            return 7

        def offsets(a, b):
            return {"from": 10 * a, "to": 10 * b}

        rows = []
        eot_id = eot(ctx)
        for i in range(count(ctx)):
            row = dict(text=text(ctx, i).decode(), offsets=offsets(first(ctx, i), last(ctx, i)), tokens=[])
            decoder, pending = codecs.getincrementaldecoder("utf-8")(), None
            for j in range(tokens(ctx, i)):
                if token_id(ctx, i, j) >= eot_id:
                    continue
                if pending is None:
                    pending = begin(ctx, i, j)
                piece = decoder.decode(token(ctx, i, j))
                if piece:
                    row["tokens"].append(dict(text=piece, offsets=offsets(pending, finish(ctx, i, j))))
                    pending = None
            rows.append(row)
        with Path(dest).open("x", encoding="utf-8") as f:
            json.dump({"model": {"multilingual": True}, "transcription": rows}, f, ensure_ascii=False)
        return 0
    finally:
        close(ctx)


if __name__ == "__main__":
    if sys.argv[1:2] != ["--mac"]:
        raise SystemExit(2)
    raise SystemExit(_native_mac(sys.argv[2:]))

