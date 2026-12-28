"""Shared KeepCut entry. Trusted package pins only. No account data or template logic."""
import argparse
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import http.client
import zipfile

SITE='https://lgvd-workbench.ewenlong020403.workers.dev/download/'
OPS=('open','plan','install','doctor','menu','history','status','switch','next','speech-status',
     'transcribe','analyze','asset','arrange','library','import','submit','import-project','checkout','sync-native','render-native','rules','review','look','cutout','stop')
PATHS={'import','submit','asset','import-project','sync-native','render-native'}
SPEECH={'transcribe','analyze','arrange','look'}
VIA=PATHS|SPEECH|{'next','review'}
ACTIONS=('music','sfx','cuts','captions','titles','visuals')
MOODS=('auto','tech','gentle','beat','warm','cinematic','bright')
DOCUMENTS={'.txt','.md','.png','.jpg','.jpeg','.pdf','.mp4','.mov','.json','.webp','.wav','.mp3','.m4a','.flac','.ogg','.webm','.mkv','.m4v'}

class Stop(ValueError):pass

def held(exc):
    # Windows: another program holds the file open. Say which one, by name only, never the path.
    name=Path(str(exc.filename or '')).name if isinstance(exc,PermissionError) else ''
    if not name or name.startswith('.'):return ''
    return ('「'+name+'」正被别的程序占用，或这台电脑不让动它，所以先停下。作品都在。'
            '请关掉打开它的程序（编辑器、文件夹预览、杀毒扫描），再试一次。')

class Parser(argparse.ArgumentParser):
    def error(self,message):
        # argparse errors can echo a private path, glossary, or a live ticket.
        raise Stop('命令或参数格式不正确，请按当前工作台版本重新核对。')

def need(ok,text):
    if not ok:raise Stop(text)

def sha(raw):return hashlib.sha256(raw).hexdigest()
def seen(path,wants):
    # Settings and notes saved again by an editor (other line ends, a mark at the start) are still the official ones.
    raw=read(path);h=sha(raw)
    if h in wants or Path(path).suffix not in ('.json','.md'):return h
    raw=raw.removeprefix(b'\xef\xbb\xbf').replace(b'\r\n',b'\n')
    return next((x for x in map(sha,(raw,raw.replace(b'\n',b'\r\n'))) if x in wants),h)

def safe(path,folder=False,missing=False):
    p=Path(path).absolute()
    need('..' not in p.parts and not (os.name=='nt' and str(p).startswith('\\\\')),'请选择本机实际文件夹。')
    for d in (*reversed(p.parents),p):
        try:st=d.lstat()
        except FileNotFoundError:
            if missing:continue
            raise
        kind=stat.S_ISDIR(st.st_mode) if d!=p or folder else stat.S_ISREG(st.st_mode) and st.st_nlink==1
        need(kind and not (getattr(st,'st_file_attributes',0)&0x400),'请使用不含链接和重解析点的实际安装目录。')
    return p

def read(f,n=4194304):
    p=safe(f)
    need(p.stat().st_size<=n,'工作台程序文件大小异常，原版已保留。')
    with p.open('rb') as stream:
        data=stream.read(n+1)
        need(len(data)<=n,'程序文件超出预期，请重新获取官方插件。')
        return data

def release():
    f=Path(__file__).absolute().with_name('release.json')
    need(f.is_file(),'缺少正式发行清单，请检查官方插件是否已完整安装。')
    pin=json.loads(read(f))
    v=pin['version']
    need(v in ('1.0.1','1.1.0','1.1.1','1.1.2','1.1.3','1.1.4','1.1.5','1.1.6','1.1.7','1.1.8','1.1.9','1.1.10','1.1.11','1.1.12') and pin['url'] in ('',SITE+'LGVD-Studio-'+v+'.zip')
         and 1000<=pin['size']<=8*1024**2 and re.fullmatch('[a-f0-9]{64}',pin['sha256']),
         '发行清单无效，未做改动。')
    for ver,files in {**pin['previous'],v:pin['files']}.items():
        need(ver in ('1.0.0','1.0.1','1.1.0','1.1.1','1.1.2','1.1.3','1.1.4','1.1.5','1.1.6','1.1.7','1.1.8','1.1.9','1.1.10','1.1.11','1.1.12') and 10<=len(files)<=128
             and {'studio.py','version.py','login.html','account.py','guard.py'}<=set(files)
             and len(set(k.casefold() for k in files))==len(files),'工作台程序清单有误。')
        for name,h in files.items():
            need(not re.search(r'[\\:\x00-\x1f]',name) and not {'','.','..','.local','我的剪辑'}&set(name.split('/'))
                 and re.fullmatch('[a-f0-9]{64}',h),'工作台程序清单包含异常内容。')
    return pin

def standard_root():
    home=Path.home()
    base=home/'.local/share'
    if sys.platform=='darwin':base=home/'Library/Application Support'
    if os.name=='nt':base=Path(os.environ.get('LOCALAPPDATA',home/'AppData/Local'))
    return base/'KeepCut/LGVD-Studio'

def choose(explicit):
    if explicit:return safe(Path(explicit).expanduser(),True,True)
    cwd=Path.cwd()
    if (cwd/'studio.py').exists() and ((cwd/'login.html').exists() or (cwd/'我的剪辑').exists()):
        return safe(cwd,True)
    default=standard_root()
    options=[]
    # Older customers may have used Windows "Extract All", which adds a
    # second folder named after the ZIP. Only inspect these exact locations.
    folders=(cwd,*(Path.home()/sub for sub in ('Downloads','Desktop','Documents')))
    names=('LGVD-Studio','LGVD-Studio-1.0.0','LGVD-Studio-1.0.1','LGVD-Studio-1.1.0','LGVD-Studio-1.1.1','LGVD-Studio-1.1.2','LGVD-Studio-1.1.3','LGVD-Studio-1.1.4','LGVD-Studio-1.1.5','LGVD-Studio-1.1.6','LGVD-Studio-1.1.7','LGVD-Studio-1.1.8','LGVD-Studio-1.1.9','LGVD-Studio-1.1.10','LGVD-Studio-1.1.11','LGVD-Studio-1.1.12')
    for path in (default,*(base/name for base in folders for name in names)):
        if not os.path.lexists(path):continue
        item=safe(path,True)
        inner=item/'LGVD-Studio'
        if os.path.lexists(inner):
            need(not any(os.path.lexists(item/key) for key in ('studio.py','version.py','我的剪辑','.local')),
                 '工作台文件夹内还有另一份工作台，请本人核对原目录。不会自动合并或覆盖。')
            item=safe(inner,True)
        if not any(item.samefile(other) for other in options):options.append(item)
    need(len(options)<=1,'找到多份工作台，请本人选择原来的文件夹。不会合并或覆盖工程。')
    return options[0] if options else safe(default,True,True)

def review_folder(folder):
    # A relative analyze --output in the application folder must not prevent
    # the next launch. Permit only the exact non-code preview file pattern.
    safe(folder,True)
    if folder.name.startswith('.'):return False
    count=0
    for item in folder.iterdir():
        if item.name in ('.DS_Store','Thumbs.db','desktop.ini') or companion(item):
            safe(item);continue
        count+=1
        if count>12 or not re.fullmatch(r'frame-(?:0[1-9]|1[0-2])\.jpg',item.name):return False
        safe(item)
    return count>0

def official(pin):
    # Every official content each program file has had. An upgrade that was cut off leaves a mix of these.
    d={}
    for files in (pin['files'],*pin['previous'].values()):
        for rel,h in files.items():d.setdefault(rel,set()).add(h)
    return d

def cut_off(root):
    # The updater's own note that it did not finish. None: there is none.
    note=root/'.local/upgrade.json'
    if not os.path.lexists(note):return None
    try:d=json.loads(read(note))
    except (OSError,ValueError):d={}
    return d if isinstance(d,dict) else {}

def twins(root,pin):
    # Up to 1.1.6 the updater names a new file by a second link. Power lost right then leaves both names; drop the temporary one.
    for folder in {(root/rel).parent for rel in official(pin)}:
        for f in folder.glob('.kc-????????'):
            with contextlib.suppress(OSError):
                if stat.S_ISREG(f.lstat().st_mode) and f.lstat().st_nlink==2:f.unlink()

def spare(p,pin):
    # The second start file that the updater lays next to the real one while it swaps files. Power lost then leaves it there.
    # Ours only by content: with the updater's two edits undone it must be an official start file. An empty one runs nothing.
    name={'KeepCut打不开就按这个.command':'Mac-Start.command','KeepCut打不开就按这个.cmd':'Windows-Start.cmd'}.get(p.name)
    if not name or not stat.S_ISREG(p.lstat().st_mode):return False
    body=read(p).replace(b'.local/update_keepcut.py --resume',b'update_keepcut.py --resume').replace(b'"ME=%~dp0Windows-Start.cmd"',b'"ME=%~f0"')
    return not body or sha(body) in official(pin).get(name,())

def companion(p):
    # macOS lays a small "._name" record next to a file on an external drive. It is no program and nothing loads it.
    if not p.name.startswith('._') or not os.path.lexists(p.with_name(p.name[2:])) or not stat.S_ISREG(p.lstat().st_mode) or p.lstat().st_size>65536:return False
    return read(p,65536)[:4]==b'\x00\x05\x16\x07'

def verify(root,files,half={},cut=None,pin=None):
    # cut: the updater left a note, so it puts back whatever is damaged or missing from its own checked backup.
    safe(root,True)
    for rel,h in files.items():
        if cut is not None:safe(root/rel,missing=True);continue
        need(seen(root/rel,(h,*half.get(rel,()))) in (h,*half.get(rel,())),'原工作台文件已变动，已保留原件和所有项目。请检查所选版本。')
    for d in ('.local','我的剪辑'):
        if os.path.lexists(root/d):safe(root/d,True)
    for k in ('host.lock','instance.json'):
        if os.path.lexists(root/'.local'/k):safe(root/'.local'/k)
    # Ordinary documents stay untouched. Do not import unverified sibling code.
    folders={Path(k).parts[0] for k in (*files,*half) if '/' in k}|{'.local','我的剪辑','__pycache__','__MACOSX'}
    for p in root.iterdir():
        if p.name in files or p.name in half or p.name in folders:continue
        if p.is_dir():
            safe(p,True)
            if re.fullmatch(r'\.keepcut-program-[A-Za-z0-9_-]+',p.name) or review_folder(p):continue
        elif re.fullmatch(r'\.kc-[A-Za-z0-9_]+',p.name) or p.suffix.lower() in DOCUMENTS or p.name in ('.DS_Store','desktop.ini','Thumbs.db') or pin and spare(p,pin) or companion(p):
            safe(p);continue
        kind='文件夹' if p.is_dir() else '文件'
        raise Stop(f'工作台目录里有一个不是工作台自己的{kind}：「{p.name}」，为了安全没有升级，原件都保留着。'
                   '请把它移到「我的剪辑」里或工作台资料夹外面（不要删除），再重新打开工作台。')

def partial(root,pin):
    # A first installation that was cut off: only program files of ours, some of them missing or empty, never opened.
    names=official(pin);folders={d.as_posix() for k in names for d in Path(k).parents};here=set();todo=[root]
    while todo:
        for p in todo.pop().iterdir():
            rel=p.relative_to(root).as_posix();st=p.lstat()
            if stat.S_ISDIR(st.st_mode) and rel in folders:todo.append(p)
            elif not stat.S_ISREG(st.st_mode) or rel not in names and p.name not in ('.DS_Store','Thumbs.db','desktop.ini') and not companion(p):return False
            elif st.st_size:here.add(rel)
    return not any(set(files)<=here for files in (pin['files'],*pin['previous'].values()))

def identify(root,pin):
    if not os.path.lexists(root):return None
    safe(root,True)
    if partial(root,pin):return None
    cut=cut_off(root);half=official(pin)
    if cut is not None and any(not os.path.lexists(root/rel) or seen(root/rel,(h,))!=h for rel,h in pin['files'].items()):
        if cut.get('from') in list(pin['previous']):
            verify(root,pin['previous'][cut['from']],half,cut,pin)
            return cut['from']
    try:version=sha(read(root/'version.py'))
    except FileNotFoundError:raise Stop('目标文件夹已存在，但不是完整的工作台。请选择原来的程序目录。') from None
    for v,files in {pin['version']:pin['files'],**pin['previous']}.items():
        if files['version.py']!=version:continue
        verify(root,files,{} if v==pin['version'] else half,None,pin)
        for extra in half.keys()-files.keys():
            need(not os.path.lexists(root/extra) or seen(root/extra,half[extra]) in half[extra],'工作台内有同名文件，已保留原件。')
        return v
    raise Stop('当前版本与插件不匹配。请用匹配的正式入口，原工程不会被覆盖或降级。')

def inspect(root,pin):
    previous=identify(root,pin)
    state='ready' if previous==pin['version'] else ('upgrade_required' if previous else 'install_required')
    active=bool(previous and os.path.lexists(root/'.local/instance.json'))
    report={'state':state,'version':pin['version'],'installed':previous,'running_record':active,'root':str(root),
            'sha256':pin['sha256'],'url':pin['url'],'bytes':pin['size']}
    if state=='ready':report['next']='已经装好。执行 menu 看开着没有、登录了没有。'
    if state!='ready':
        # Invalidate a prior close approval when another app instance has started.
        binding={}
        for alias,path in [('install',root),('instance',root/'.local/instance.json')]:
            if (alias=='install' and previous) or (alias=='instance' and active):
                st=path.lstat()
                binding[alias]=[st.st_dev,st.st_ino]+([st.st_size,st.st_mtime_ns] if alias=='instance' else [])
        report['approval_id']=sha(json.dumps([report,binding],sort_keys=True).encode())
        report['message']=('请确认这是首次安装，其他位置没有旧的工作台。' if not previous else
                           '原位置升级会保留已保存的作品，不需要重新购买。')
        if previous and (cut_off(root) is not None or any(seen(root/k,(h,))!=h for k,h in pin['previous'][previous].items())):
            report['unfinished']=True
            report['message']='上次升级没有做完，作品都还在。确认后会先自动还原到 '+previous+'，再重新升级。'
        report['next']=('先把版本、大小、下载网址和位置告诉用户，他同意了才执行 open --root "这里的 root" --approved-plan 这里的 approval_id'
                        +(' --saved-and-close（先请他保存）' if active else '')+'。装好再执行 menu。')
        if active:report['message']+=' 请先保存，等当前任务完成，确认可关闭原工作台后再继续。'
    return report

class SameURL(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):raise Stop('下载地址变化，已停止。')

def bundle(pin,source):
    if source:
        blob=read(Path(source).expanduser(),pin['size'])
    else:
        need(pin['url'],'此候选仅支持已核验的本机安装包。')
        opener=urllib.request.build_opener(SameURL)
        # Identify the official installer, as the other KeepCut components do.
        request=urllib.request.Request(pin['url'],headers={'User-Agent':'KeepCut-Setup/1','Accept-Encoding':'identity'})
        try:
            with opener.open(request,timeout=45) as response:
                need(response.status==200 and response.geturl()==pin['url'],'请从同一官方地址取得工作台。')
                blob=response.read(pin['size']+1)
        except urllib.error.HTTPError as exc:
            exc.close()
            raise Stop(f'工作台安装包下载失败（HTTP {exc.code}）。未改动原项目，请更新官方插件后重试。') from None
        except (OSError,http.client.HTTPException):
            raise Stop('工作台安装包下载中断，未改动原项目。请检查网络后重试。') from None
    need(len(blob)==pin['size'] and sha(blob)==pin['sha256'],'安装包校验失败，未改动原工作台。')
    payload={}
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        need(sorted(z.namelist())==sorted('LGVD-Studio/'+k for k in pin['files']),'安装包清单不符。')
        for k,h in pin['files'].items():
            entry=z.getinfo('LGVD-Studio/'+k)
            need(stat.S_ISREG(entry.external_attr>>16) and entry.file_size<=4194304,'安装包包含无效项目。')
            raw=z.read(entry)
            need(sha(raw)==h,'程序文件校验失败。')
            payload[k]=raw
    return payload

def unpack(path,payload,pin):
    safe(path.parent,True)
    made=[];dirs=[]
    try:
        path.mkdir(mode=0o700,exist_ok=False)
        dirs.append(path)
        for name,data in payload.items():
            p=path/name
            for d in reversed(p.parents):
                if d==path or path not in d.parents:continue
                if not os.path.lexists(d):
                    d.mkdir(mode=0o700);dirs.append(d)
                safe(d,True)
            with p.open('xb') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
            made.append((p,sha(data)))
            if name.endswith('.command') and os.name!='nt':p.chmod(0o700)
        verify(path,pin['files'])
    except BaseException:
        for f,h in reversed(made):
            with contextlib.suppress(OSError,Stop):
                if sha(read(f))==h:f.unlink()
        for d in reversed(dirs):
            with contextlib.suppress(OSError):d.rmdir()
        raise

def install(root,payload,pin):
    # Build it next to the real place and move it there in one step: power lost halfway never leaves half a workbench.
    with tempfile.TemporaryDirectory(prefix='.keepcut-stage-',dir=root.parent,ignore_cleanup_errors=True) as tmp:
        staging=Path(tmp)/'LGVD-Studio'
        unpack(staging,payload,pin)
        if os.path.lexists(root):
            need(partial(root,pin),'安装位置已经变化，请重新核对。')
            root.rename(root.with_name('.keepcut-unfinished-'+os.urandom(4).hex()))      # kept, not deleted
        for i in range(10):
            try:staging.rename(root);break
            except PermissionError:
                if i==9:raise
                time.sleep(.3)

def env():
    keys={'HOME','USERPROFILE','LOCALAPPDATA','APPDATA','SYSTEMROOT','WINDIR','PROGRAMFILES','PROGRAMFILES(X86)',
          'TEMP','TMP','TMPDIR','LANG','LC_ALL','LC_CTYPE','DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR',
          'DBUS_SESSION_BUS_ADDRESS','BROWSER','SSL_CERT_FILE','SSL_CERT_DIR','HOMEDRIVE','HOMEPATH',
          'PATHEXT','COMSPEC','USERNAME','USER','KEEPCUT_RUNTIME_ROOT','KEEPCUT_WHISPER_MODEL','KEEPCUT_WHISPER_CLI',
          'PROCESSOR_ARCHITECTURE','PROCESSOR_ARCHITEW6432','NUMBER_OF_PROCESSORS','SYSTEMDRIVE','PROGRAMDATA'}
    d={k:v for k,v in os.environ.items() if k.upper() in keys}
    d['PATH']=os.pathsep.join(x for x in os.environ.get('PATH',os.defpath).split(os.pathsep) if x and os.path.isabs(x))
    return d

def steady():
    # The same list as findPython in the Claude plugin: the usual Python when it is 3.11 to 3.14, else a named one. None: there is none.
    names=('3.14','3.13','3.12','3.11')
    if os.name=='nt':rows=[['py','-3'],['python'],['python3'],*(['py','-'+v] for v in names)]
    else:rows=[['/opt/homebrew/bin/python3'],['/usr/local/bin/python3'],['python3'],*([x+v+y] for v in names for x,y in
        (('/Library/Frameworks/Python.framework/Versions/','/bin/python3'),('/opt/homebrew/bin/python',''),('/usr/local/bin/python',''),('python','')))]
    for row in rows:
        exe=shutil.which(row[0])
        if not exe:continue
        try:p=subprocess.run([exe,*row[1:],'-I','-B','-c','import sys;print(int((3,11)<=sys.version_info[:2]<=(3,14)))'],capture_output=True,stdin=subprocess.DEVNULL,
                             timeout=8,env={**os.environ,'PYTHON_MANAGER_AUTOMATIC_INSTALL':'false'})        # never let Windows download one by itself
        except (OSError,subprocess.SubprocessError):continue
        if p.returncode==0 and p.stdout.strip()==b'1':return [exe,*row[1:]]
    return None

def utf8_output():
    # Windows writes a pipe in the ANSI code page before Python 3.15, which breaks Chinese replies.
    for stream in (sys.stdout,sys.stderr):
        with contextlib.suppress(AttributeError,ValueError,OSError):stream.reconfigure(encoding='utf-8')

def call(root,tool,*args):
    # -X utf8 is an option, not an environment variable, so it still applies with -I and -E.
    flags=['-I','-B','-X','utf8'] if tool=='update_keepcut.py' else ['-E','-s','-B','-X','utf8']
    p=subprocess.run([sys.executable,*flags,str(root/tool),*map(str,args)],cwd=root,env=env(),
                     capture_output=True,stdin=subprocess.DEVNULL,timeout=300)
    try:d=json.loads(p.stdout)
    except (TypeError,ValueError,UnicodeError):d={}
    why=d.get('error') if isinstance(d,dict) and tool=='update_keepcut.py' else None
    # The updater's own reason says which file is in the way. Never pass on a path.
    if not isinstance(why,str) or len(why)>200 or str(root.parent) in why or re.search(r'[A-Za-z]:\\|(?:^|\s)/',why):why=None
    need(not p.returncode and isinstance(d,dict) and d.get('ok') is True,
         why or '升级未完成。先保存当前工作、等任务结束并正常退出；如有文件冲突，请保留原项目和程序备份。')
    return d

def answering(root):
    # Versions up to 1.1.3 leave this record behind when their window is closed or the computer is switched off.
    # Only ask the old workbench to stop when something still listens there. The updater checks the app lock itself.
    try:port=int(json.loads(read(root/'.local/instance.json'))['port'])
    except Stop:raise
    except (OSError,KeyError,TypeError,ValueError):return False
    with socket.socket() as s:
        s.settimeout(2)
        try:return s.connect_ex(('127.0.0.1',port))==0
        except (OSError,OverflowError):return False

def upgrade(root,payload,pin,approval):
    # The verified installer is separate from the old project and never receives
    # credentials. It enforces the app lock, writes a program-only backup and
    # rolls back its own changes on failure.
    with tempfile.TemporaryDirectory(prefix='.keepcut-stage-',dir=root.parent) as tmp:
        staging=Path(tmp)/'LGVD-Studio'
        unpack(staging,payload,pin)
        call(staging,'update_keepcut.py',root)
        now=inspect(root,pin)
        need(now.get('approval_id')==approval,'工作台状态已有变化，请重新核对。')
        if now['running_record'] and answering(root):
            call(root,'studio.py','stop')
            until=time.monotonic()+12
            while os.path.lexists(root/'.local/instance.json') and time.monotonic()<until:
                time.sleep(.1)
            need(not os.path.lexists(root/'.local/instance.json'),'原工作台仍在退出，暂不更新。')
            time.sleep(.15)
        verify(staging,pin['files'])
        verify(root,pin['previous'][now['installed']],official(pin),cut_off(root),pin)
        res=call(staging,'update_keepcut.py',root,'--approve')
        need(res.get('version')==pin['version'],'请确认升级已完成。')
        verify(root,pin['files'],pin=pin)

def client():
    # Who is asking, by the marks each app puts in its own shell. The workbench never sees them: env() leaves them out.
    if any(k.startswith('CODEX_') and k!='CODEX_HOME' for k in os.environ):return 'codex'
    return 'claude' if os.environ.get('CLAUDECODE') else None

def reply(data):
    print(json.dumps(data,ensure_ascii=False,allow_nan=False),flush=True)

def local_path(value):
    need(value and value.strip() and not value.startswith(('//','\\')) and
         all(c.isprintable() for c in value) and not re.match(r'[A-Za-z][A-Za-z0-9+.-]*://',value),
         '请指定当前电脑上的实际文件或目录。')
    try:p=Path(value).expanduser().absolute()
    except RuntimeError:raise Stop('无法识别该电脑上的位置。') from None
    need('..' not in p.parts and not str(p).startswith(('//','\\')),'请使用没有上级跳转的本机路径。')
    return str(p)

def command(args):
    op=args.op
    extra=[]
    need(args.value is None or op not in ('open','install','plan','menu','doctor','speech-status','stop'),'此操作不需要额外参数。')
    if op=='rules':
        # Template rules come from the licence station through the signed-in workbench. Nothing here is a path or a project id.
        need(re.fullmatch('daily-talk|longge-shortvideo|malay-qa|real-estate',args.value or ''),'请指定模板代号：daily-talk、longge-shortvideo、malay-qa 或 real-estate。')
        others=('via','ticket','wait','frames','output','language','subject','base','edition','project','kind','outline','actions','style','mood','ask','verdict','card','want','pictures','used','at')
        need(all(getattr(args,k) is None for k in others) and not args.free_media and not args.local_only,'取模板规则只接收模板代号、部分编号和页码。')
        extra.append(args.value)
        if args.part is not None:
            need(re.fullmatch(r'[0-9]{2}(?:_[^\s/\\]{1,60})?',args.part),'部分编号是两位数字，例如 01。')
            extra+=['--part',args.part]
        if args.page is not None:
            need(args.part is not None and 1<=args.page<=99,'页码要和部分编号一起给，从 1 开始。')
            extra+=['--page',str(args.page)]
        return [op,*extra]
    need(args.part is None and (args.page is None or op=='look' and 1<=args.page<=999),'部分编号只用于取模板规则；页码用于取模板规则和看片，从 1 开始。')
    if args.confirm is not None:
        need(op=='stop','确认码只用于停止工作台。')
        need(re.fullmatch('[0-9]{4}',args.confirm),'确认码是四位数字，请照刚才那句话里的再打一次。')
        extra+=['--confirm',args.confirm]
    need(args.at is None or op=='cutout','--at 只用于抠人像。')
    if op in PATHS or op=='cutout':
        extra.append(local_path(args.value))
        extra+=['--at='+x for x in args.at or ()]
    elif op=='review':
        # The newest version of a project, or a finished film on this computer.
        need(args.value,'请提供工程编号，或成片在这台电脑上的位置。')
        extra.append(args.value if re.fullmatch(r'P[a-f0-9]{12}',args.value) else local_path(args.value))
    elif args.value is not None:
        need(re.fullmatch(r'P[a-f0-9]{12}',args.value),'项目编号格式不符。')
        extra.append(args.value)
    if any(x is not None for x in (args.ask,args.verdict)) or args.skip or args.again:
        need(op=='review' and sum((args.ask is not None or args.again,args.verdict is not None,args.skip))==1,'原话、评分、跳过和再评只用于评审，一次用一样。')
        if args.ask is not None:
            need(len(args.ask)<=1200,'用户的原话太长，请留最重要的 1200 个字以内。')
            value=' '.join(''.join(c if c.isprintable() else ' ' for c in args.ask).split())
            if value:extra.append('--ask='+value)
        if args.verdict is not None:extra+=['--verdict',local_path(args.verdict)]
        if args.skip:extra.append('--skip')
        if args.again:extra.append('--again')
    if any(x is not None for x in (args.card,args.want,args.pictures,args.used)):
        need(op=='look' and args.value,'看片卡、学员的原话、看图同意和换了什么，只用于看片，要写工程编号。')
        if args.card is not None:extra+=['--card',local_path(args.card)]
        if args.want is not None:
            need(len(args.want)<=300,'学员的原话留重点，最多 300 个字。')
            value=' '.join(''.join(c if c.isprintable() else ' ' for c in args.want).split())
            if value:extra.append('--want='+value)
        if args.pictures is not None:extra+=['--pictures',args.pictures]
        if args.used is not None:
            need(len(args.used)<=200 and args.used.isprintable(),'换了什么只写固定的几样，例如 开头=先问一句,收尾=请留言。')
            extra.append('--used='+args.used)
    if op in VIA:
        need(args.via in ('codex','claude'),'请写明是谁在剪：Codex 加 --via codex，Claude Code 加 --via claude。')
    if args.via is not None:
        need(op in VIA|{'library','history','status','checkout','switch','menu','speech-status','cutout'},'此命令不接收客户端参数。')
        extra+=['--via',args.via]
    if args.ticket is not None:
        need(op in SPEECH|{'submit'} and re.fullmatch('[0-9a-f]{24}',args.ticket),'请使用当前任务票据。')
        extra+=['--ticket',args.ticket]
    if args.page is not None:extra+=['--page',str(args.page)]
    if args.wait is not None:
        need(op=='next' and 0<=args.wait<=120,'请将等待接单时间设为 0 到 120 秒。')
        extra+=['--wait',str(args.wait)]
    if args.frames is not None or (args.output is not None and op=='analyze'):
        need(op=='analyze' and args.frames is not None and 1<=args.frames<=12,'镜头小图请用 --frames 写 1 至 12 张；--output 不用填。')
        extra+=['--frames',str(args.frames)]
    if args.output is not None:
        need(op in ('render-native','analyze','look'),'仅接续渲染、本机镜头分析和看片可指定输出。')
        name=op!='render-native' or re.fullmatch(r'[^/\\]{1,80}\.mp4',args.output)
        need(name,'接续渲染只写档名，例如 preview_v2.mp4。')
        extra+=['--output',args.output if op=='render-native' else local_path(args.output)]
    need(op!='render-native' or args.output,'请指定接续渲染的输出文件名。')
    if args.language is not None:
        need(op in SPEECH and re.fullmatch('auto|[A-Za-z]{2,3}(?:[-_][A-Za-z]{2})?',args.language),'请选择有效的转写语言。')
        extra+=['--language',args.language]
    if args.subject is not None:
        value=args.subject
        need(op in SPEECH and len(value)<=120 and all(c.isprintable() or c=='\u3000' for c in value)
             and not re.search(r"[/\\@]|(?:https?|file):|www\.|(?:^|\s)--|<\||\|>",value,re.I),
             '请只填写本片主题或专有名词，限单行 120 字，不含网址、路径或邮箱。')
        value=' '.join(value.split())
        if value:extra+=['--subject='+value]
    if args.base is not None or args.edition is not None:
        need(op in SPEECH and args.value and re.fullmatch(r'v[0-9]{6}-[a-f0-9]{64}',args.base or '')
             and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,179}',args.edition or ''),
             '请同时提供正确的项目编号、当前版本和授权信息。')
        extra+=['--base',args.base,'--edition',args.edition]
    if op=='asset' or args.project is not None or args.kind is not None:
        need(op=='asset' and re.fullmatch(r'P[0-9a-f]{12}',args.project or ''),'导入本机素材需要有效的工程编号。')
        extra+=['--project',args.project,'--kind',args.kind or 'auto']
    creative=(args.outline,args.actions,args.style,args.mood)
    if any(x is not None for x in creative) or args.free_media or args.local_only:
        need(op=='arrange','素材和剪辑设置只用于安排剪辑。')
    if op=='arrange':
        if args.outline is not None:extra+=['--outline',local_path(args.outline)]
        if args.style is not None:extra+=['--style',args.style]
        if args.mood is not None:extra+=['--mood',args.mood]
        if args.actions:
            need(len(set(args.actions))==len(args.actions),'剪辑动作不可重复。')
            extra+=['--actions',*args.actions]
        # Offline by default. Explicit opt-in is required for licensed downloads.
        extra+=['--free-media' if args.free_media else '--local-only']
    return [op,*extra]

def parse(argv):
    seen=set()
    for item in argv:
        if item.startswith('--'):
            option=item.partition('=')[0]
            need(option not in seen or option=='--at','同一参数只能提供一次。')
            seen.add(option)
    p=Parser(allow_abbrev=False)
    p.add_argument('op',choices=OPS,nargs='?',default='open')
    p.add_argument('value',nargs='?')
    for name in ('root','source','approved-plan','ticket','output','language','base','edition','subject','project','outline','confirm','ask','verdict','card','want','used'):
        p.add_argument('--'+name)
    p.add_argument('--saved-and-close',action='store_true')
    p.add_argument('--skip',action='store_true')
    p.add_argument('--again',action='store_true')
    p.add_argument('--pictures',choices=('yes','no'))
    p.add_argument('--via',choices=('codex','claude'))
    p.add_argument('--wait',type=int)
    p.add_argument('--part')
    p.add_argument('--page',type=int)
    p.add_argument('--frames',type=int)
    p.add_argument('--kind',choices=('music','sfx','visual','auto'))
    p.add_argument('--style',choices=('adaptive','mobile','daily','dialogue'))
    p.add_argument('--mood',choices=MOODS)
    p.add_argument('--actions',nargs='+',choices=ACTIONS)
    p.add_argument('--at',action='append',nargs='?',const='')
    network=p.add_mutually_exclusive_group()
    network.add_argument('--free-media',action='store_true')
    network.add_argument('--local-only',action='store_true')
    args=(p.parse_intermixed_args if 'cutout' in argv else p.parse_args)(argv)        # --at 写在底片前面也读得懂
    if args.root is not None:args.root=local_path(args.root)
    if args.approved_plan is not None:
        need(args.op in ('open','install') and re.fullmatch('[0-9a-f]{64}',args.approved_plan),
             '安装同意只用于本次核验过的打开或安装请求。')
    if args.source is not None:
        need(args.approved_plan,'安装前请先确认当前方案。')
        args.source=local_path(args.source)
    need(not args.saved_and_close or args.approved_plan,'请先由本人确认已保存并且可以关闭。')
    return args

def main():
    os.umask(0o077)
    if not (3,11)<=sys.version_info[:2]<=(3,14) and 'KEEPCUT_PYTHON_CHOSEN' not in os.environ:
        better=steady()
        if better:
            return subprocess.run([*better,'-I','-B',str(Path(__file__).absolute()),*sys.argv[1:]],stdin=subprocess.DEVNULL,
                                  env={**os.environ,'KEEPCUT_PYTHON_CHOSEN':'1'}).returncode
    need(sys.version_info>=(3,10),'请装 Python 3.14，再打开一次：https://www.python.org/downloads/release/python-31411/ （不要装 3.15，高级画面还不支持）。')
    args=parse(sys.argv[1:])
    if args.via is None and args.op in ('menu','status'):args.via=client()
    cmd=command(args)
    pin=release()
    root=choose(args.root)
    if os.path.lexists(root):twins(root,pin)
    plan=inspect(root,pin)
    if plan['state']=='ready' and args.approved_plan:
        raise Stop('该程序现已就绪。之前的安装确认已失效，请重新打开工作台。')
    if args.op=='plan':
        reply(plan);return 0
    if plan['state']!='ready':
        if not args.approved_plan:
            reply(plan);return 0 if args.op in ('open','install') else 2
        need(args.approved_plan==plan['approval_id'],'安装位置或版本已变化，请重新确认。')
        need(not plan['running_record'] or args.saved_and_close,'请先保存并确认可以关闭原工作台，暂未更新。')
        payload=bundle(pin,args.source)
        need(inspect(root,pin).get('approval_id')==args.approved_plan,'工作台状态已经变化，请重新核对。')
        if plan['state']=='upgrade_required':
            upgrade(root,payload,pin,args.approved_plan)
        else:
            safe(root.parent,True,True).mkdir(mode=0o700,parents=True,exist_ok=True)
            install(root,payload,pin)
    verify(root,pin['files'],pin=pin)
    if args.op=='install':
        reply(inspect(root,pin));return 0
    # Only pass the authenticated client's ordinary CLI. The user confirms their
    # account and any optional local downloads in KeepCut's own window.
    return subprocess.run([sys.executable,'-E','-s','-B','-X','utf8',str(root/'studio.py'),*cmd],
                          cwd=root,env=env(),stdin=subprocess.DEVNULL).returncode

if __name__=='__main__':
    utf8_output()
    try:raise SystemExit(main())
    except Stop as exc:reply({'state':'blocked','message':str(exc)});raise SystemExit(2)
    except (OSError,KeyError,TypeError,ValueError,subprocess.SubprocessError,zipfile.BadZipFile) as exc:
        reply({'state':'blocked','message':held(exc) or '本机程序检查未完成。请保留原目录，核对工作台版本、可用空间和文件权限。'})
        raise SystemExit(2)

