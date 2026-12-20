"""Optional private Mac FFmpeg installation. No network or changes on import/plan.

The end user opts into fetching Martin Riedl's signed third-party ZIPs. Never
ship them inside the plugin. Use the adjacent runtime_check.py to verify a full
subtitle/video/audio roundtrip before exposing the two tools to the workbench.
"""
import hashlib
import http.client
import os
from pathlib import Path
import platform
import shutil
import stat
import subprocess
import tempfile
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile

_PAGE = "https://ffmpeg.martin-riedl.de/"
_SIGNER = "KU3N25YGLU"
_MIB = 1024 * 1024
# Versioned release URLs. No "latest" or remotely updated trust values.
_RELEASES = {
    "arm64": ("1795207104_9.1", {
        "ffmpeg": (28623086, "1f66e9a690a7f1c9e60b012379f8869c11818d1797f45b21dbb2f2564ba61ae1"),
        "ffprobe": (28541295, "6ef2df5f575042923a28537ab37adf936f28bf3e7b85de23a1447ed447ec1dbd")}),
    "amd64": ("1795212433_9.1", {
        "ffmpeg": (34064287, "35b3d82cccc2c1d644d49d15f5e57eb913a08ef68f798042c90eecec62c51f1e"),
        "ffprobe": (33959464, "41ca7b7cba7992e33f1da3f1bf54db8ec103a4d387b1bfac3162062e8b1074ad")}),
}


class MediaError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _arch():
    if platform.system() != "Darwin":
        return None
    version = platform.mac_ver()[0].split(".")[0]
    if not version.isdigit() or int(version) < 12:
        return None
    machine = platform.machine().lower()
    if machine == "arm64":
        return "arm64"
    if machine in ("x86_64", "amd64"):
        # A translated Python process can report x86_64 on an Apple Silicon Mac.
        try:
            import ctypes as c
            val = c.c_int()
            size = c.c_size_t(c.sizeof(val))
            if c.CDLL(None).sysctlbyname(b"hw.optional.arm64", c.byref(val), c.byref(size), None, 0) == 0 and val.value:
                return "arm64"
        except (ImportError, AttributeError, OSError):
            pass
        return "amd64"
    return None


def plan():
    """Display the release, exact download size, trust anchors and supplier offline."""
    arch = _arch()
    if not arch:
        return dict(name="ffmpeg", automatic=False, bytes=0, source=_PAGE, files=[],
                    label="此安装方式需要 macOS 12 或更新版本及 Apple Silicon 或 Intel 64 位处理器。")
    release, files = _RELEASES[arch]
    rows = [dict(name=name, url=f"{_PAGE}download/macos/{arch}/{release}/{name}.zip",
                 bytes=size, sha256=sha) for name, (size, sha) in files.items()]
    cpu = "Apple Silicon" if arch == "arm64" else "Intel"
    return dict(name="ffmpeg", source=_PAGE, version="9.1", arch=arch, automatic=True,
                label=f"Mac {cpu} 的 FFmpeg 9.1 和 ffprobe（从 Martin Riedl 下载，仅安装到 KeepCut）",
                files=rows, bytes=sum(v["bytes"] for v in rows), signer=_SIGNER,
                license="GPL-3.0-or-later", license_source="https://ffmpeg.org/legal.html")


def destination(root):
    arch = _arch()
    if not arch:
        raise MediaError("unsupported", "此 Mac 不支持该安装方式。")
    return Path(root).expanduser().absolute() / "bin" / ("ffmpeg-mac-9.1-" + arch)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise MediaError("source", "下载地址已改变，未安装，需重新核对发行版。")


def _digest(file):
    h = hashlib.sha256()
    with file.open("rb") as stream:
        for block in iter(lambda: stream.read(_MIB), b""):
            h.update(block)
    return h.hexdigest()


def _download(entry, zip_path):
    """Recover an interrupted GET in this staging directory. Verify all bytes."""
    if entry not in plan()["files"] or zip_path.exists() or zip_path.is_symlink():
        raise MediaError("source", "安装清单或目标路径不正确。")
    source, total, sha = entry["url"], entry["bytes"], entry["sha256"]
    client = build_opener(_NoRedirect())
    for attempt in range(3):
        offset = zip_path.stat().st_size if zip_path.exists() else 0
        if offset == total:
            break
        headers = {"User-Agent": "KeepCut-Setup/1", "Accept-Encoding": "identity"}
        if offset:
            headers["Range"] = f"bytes={offset}-{total - 1}"
        try:
            with client.open(Request(source, headers=headers), timeout=45) as response:
                if response.geturl() != source:
                    raise MediaError("source", "下载来源不符合预期。")
                if response.status == 200:
                    offset = 0
                elif (response.status != 206 or not offset or
                        response.headers.get("Content-Range") != f"bytes {offset}-{total - 1}/{total}"):
                    raise MediaError("range", "服务器未返回预期的安装文件。")
                length = response.headers.get("Content-Length")
                if length is not None and int(length) != total - offset:
                    raise MediaError("length", "下载容量不符，未安装。")
                with zip_path.open("ab" if offset else "wb") as out:
                    while True:
                        block = response.read(65536)
                        if not block:
                            break
                        if out.tell() + len(block) > total:
                            raise MediaError("length", "下载超出预期容量，未安装。")
                        out.write(block)
        except (OSError, http.client.HTTPException) as exc:
            if attempt == 2:
                raise MediaError("network", "媒体组件下载中断，请检查网络和可用空间。") from exc
    if not zip_path.exists() or zip_path.stat().st_size != total or _digest(zip_path) != sha:
        raise MediaError("checksum", "下载文件未通过完整校验，未安装。")


def _signature(tool):
    requirement = f'anchor apple generic and certificate leaf[subject.OU] = "{_SIGNER}" and identifier "{tool.name}"'
    if (tool.is_symlink() or not tool.is_file() or tool.name not in ("ffmpeg", "ffprobe")
            or not os.access(tool, os.X_OK)):
        raise MediaError("binary", "缺少可信的媒体程序或运行权限。")
    report = subprocess.run(["/usr/bin/codesign", "--verify", "--strict", "--all-architectures",
                             "-R=" + requirement, str(tool)], stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            cwd=tool.parent, timeout=30)
    if report.returncode != 0:
        raise MediaError("signature", "Mac 开发者签名验证失败，未安装。")


def _unpack(archive, target):
    # Do not trust names or mode bits in the archive, even after digest checks.
    with zipfile.ZipFile(archive) as z:
        rows = z.infolist()
        if (len(rows) != 1 or rows[0].filename != target.name or rows[0].flag_bits & 1
                or stat.S_ISLNK(rows[0].external_attr >> 16)
                or not (1024 * 1024 < rows[0].file_size < 144 * _MIB)):
            raise MediaError("archive", "媒体安装包结构不符合预期。")
        with z.open(rows[0]) as src, target.open("xb") as out:
            shutil.copyfileobj(src, out, _MIB)
    target.chmod(0o755)
    _signature(target)


def _validate(folder, verify):
    video, probe = folder / "ffmpeg", folder / "ffprobe"
    for tool in (video, probe):
        _signature(tool)
        output = subprocess.run([str(tool), "-version"], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                timeout=20, cwd=folder)
        if output.returncode or not output.stdout.startswith((tool.name + " version 9.1-").encode()):
            raise MediaError("version", "媒体组件版本或平台不兼容。")
    if verify is not None and verify(video, probe) is not True:
        raise MediaError("self_test", "本机字幕、音视频测试未通过，未启用下载的程序。")


def install(root, *, approved=False, verify=None):
    """Install under root/bin, publishing the pair together only after validation.

    A verify(ffmpeg_path, ffprobe_path) callback may run host-specific tests.
    Existing files stay untouched. The return value is the absolute tool folder.
    """
    if approved is not True:
        raise MediaError("approval_required", "请先确认本机媒体组件的来源和下载量。尚未安装。")
    if verify is not None and not callable(verify):
        raise MediaError("verifier", "媒体自检回调不可用。")
    info = plan()
    folder = destination(root)
    parent = folder.parent
    try:
        if folder.is_symlink() or parent.is_symlink() or parent.parent.is_symlink():
            raise MediaError("path", "共享媒体组件目录不能是符号链接。")
        if folder.exists():
            _validate(folder, verify)
            return folder
        parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if shutil.disk_usage(parent).free < info["bytes"] + 320 * _MIB:
            raise MediaError("space", "磁盘可用空间不足，未开始下载。")
        with tempfile.TemporaryDirectory(prefix=".media-", dir=parent) as work:
            stage = Path(work) / "bin"
            stage.mkdir(mode=0o700)
            for row in info["files"]:
                archive = Path(work) / (row["name"] + ".zip")
                _download(row, archive)
                _unpack(archive, stage / row["name"])
            _validate(stage, verify)
            if folder.exists() or folder.is_symlink():
                raise MediaError("exists", "另一个安装进程已创建目录，未覆盖。请重新检测。")
            stage.rename(folder)
        return folder
    except MediaError:
        raise
    except (OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile, EOFError) as exc:
        raise MediaError("install", "本机媒体组件安装未完成，原有文件保留。") from exc

