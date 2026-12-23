"""Asks the person at this computer once, then installs. Runs on its own: closing a chat never cuts it off.

One lock for the whole computer account: one question, one installation at a time. The system lets go of
the lock when this program ends in any way, so a killed one can never look as if it were still installing.
"""
import importlib.util
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import threading
import time
import uuid

LIVE = ("asking", "installing")
WAIT = 600  # seconds the question stays on the screen
MOST = 90 * 60  # every step inside has its own limit; this only ends one that hangs
HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
MAC = "\n".join((
    "on run argv", "activate",
    'set resultBox to display dialog (item 1 of argv) with title "龙哥 AI 剪辑器" buttons {"稍后", "同意并准备"} default button 1 cancel button 1 giving up after %d' % WAIT,
    'if not (gave up of resultBox) and button returned of resultBox is "同意并准备" then return "OK"',
    'return "NO"', "end run"))
WIN = "; ".join((
    "Add-Type -AssemblyName System.Windows.Forms",
    "$top = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}",
    '$box = [System.Windows.Forms.MessageBox]::Show($top, $env:KEEPCUT_CONFIRM, "KeepCut", [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question, [System.Windows.Forms.MessageBoxDefaultButton]::Button2)',
    'if ($box -eq [System.Windows.Forms.DialogResult]::Yes) { [Console]::Write("OK") }'))


def _native():
    spec = importlib.util.spec_from_file_location("keepcut_native", Path(__file__).resolve().with_name("native.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _folder():
    return _native()._load("runtime_check")._root(None)


def _hold(folder, look=False):
    f = open(folder / "prepare.lock", "a+b")
    try:
        if os.name == "nt":
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, (fcntl.LOCK_SH if look else fcntl.LOCK_EX) | fcntl.LOCK_NB)
        return f
    except OSError:
        f.close()
        return None


def _read(folder):
    try:
        note = json.loads((folder / "prepare.json").read_text(encoding="utf8"))
        return note if isinstance(note, dict) else {}
    except (OSError, ValueError):
        return {}


def _write(folder, **note):
    new = folder / (".prepare-%d" % os.getpid())
    new.write_text(json.dumps(dict(note, at=int(time.time() * 1000)), ensure_ascii=False), encoding="utf8")
    for left in range(20, -1, -1):
        try:
            return os.replace(new, folder / "prepare.json")
        except OSError:  # Windows: somebody is reading it right now
            if not left:
                raise
            time.sleep(.05)


def progress(folder):
    if not folder.is_dir():
        return dict(phase="idle")
    # Another chat that only looks holds the lock for a moment too (Windows has no shared one).
    # So taken once means nothing: only a lock that stays taken belongs to a question or an installation.
    for left in range(11, -1, -1):
        held = _hold(folder, True)
        note = _read(folder)
        if held or not left or left < 6 and note.get("phase") in LIVE:
            break
        time.sleep(random.uniform(.02, .07))
    if held is None:
        return note if note.get("phase") in LIVE else dict(phase="asking")
    held.close()
    if note.get("phase") in LIVE:
        return dict(note, phase="cut")  # it was closed half way: ask again
    return note if note.get("phase") in ("declined", "done") else dict(phase="idle")


def ask(folder, digest):
    folder.mkdir(parents=True, exist_ok=True)
    now = progress(folder)
    if now["phase"] in LIVE:
        return now
    run = uuid.uuid4().hex
    line = [sys.executable, "-I", "-B", str(Path(__file__).resolve()), "worker", digest, run]
    quiet = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=str(folder))
    if os.name == "nt":
        flags = HIDDEN | subprocess.CREATE_NEW_PROCESS_GROUP
        try:
            subprocess.Popen(line, creationflags=flags | subprocess.CREATE_BREAKAWAY_FROM_JOB, **quiet)
        except OSError:  # not allowed to leave the job it was started in
            subprocess.Popen(line, creationflags=flags, **quiet)
    else:
        subprocess.Popen(line, start_new_session=True, **quiet)
    for _ in range(100):
        time.sleep(.1)
        now = progress(folder)
        if now["phase"] in LIVE or _read(folder).get("run") == run:
            return now
    return dict(phase="idle")


def confirm(text):
    if os.name == "nt":
        line, more = ["powershell", "-NoProfile", "-NonInteractive", "-STA", "-Command", WIN], dict(env=dict(os.environ, KEEPCUT_CONFIRM=text))
    elif sys.platform == "darwin":
        line, more = ["/usr/bin/osascript", "-e", MAC, "--", text], {}
    else:
        return False
    try:
        said = subprocess.run(line, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              timeout=WAIT + 5, creationflags=HIDDEN, **more)
        return said.returncode == 0 and said.stdout.strip() == b"OK"
    except (OSError, subprocess.SubprocessError):
        return False


def worker(folder, digest, run):
    text = os.environ.pop("KEEPCUT_CONFIRM", "")
    if not text:
        return
    for _ in range(50):
        held = _hold(folder)
        if held:
            break
        time.sleep(.05)
    else:
        return  # another one is already asking or installing
    _write(folder, phase="asking", run=run, digest=digest)
    if not confirm(text):
        return _write(folder, phase="declined", run=run, digest=digest)
    end = threading.Timer(MOST, os._exit, (1,))
    end.daemon = True
    end.start()
    _write(folder, phase="installing", run=run, digest=digest)
    try:
        report = _native().environment(["repair", digest])
        ok, message = report.get("ok") is True, str(report.get("message") or "")
    except Exception:
        ok, message = False, ""
    _write(folder, phase="done", run=run, digest=digest, ok=ok, message=message or "安装没有完成，原项目已保留。")


def main(args):
    good = len(args) > 1 and re.fullmatch(r"[0-9a-f]{64}", args[1])
    try:
        folder = _folder()
        if args == ["progress"]:
            result = progress(folder)
        elif len(args) == 2 and args[0] == "ask" and good:
            result = ask(folder, args[1])
        elif len(args) == 3 and args[0] == "worker" and good and re.fullmatch(r"[0-9a-f]{32}", args[2]):
            return worker(folder, args[1], args[2])
        else:
            raise ValueError
    except (OSError, ValueError, ImportError):
        result = dict(phase="idle")
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False) + "\n").encode("utf8"))


if __name__ == "__main__":
    main(sys.argv[1:])
