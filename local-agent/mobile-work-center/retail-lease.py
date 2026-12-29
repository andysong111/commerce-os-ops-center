"""Run one task only in an unused dedicated profile. Never prompt or log in here."""
import json, os, sys, re, subprocess
from pathlib import Path

def main():
    base = Path.home()/".codex"
    text=(base/"AGENTS.md").read_text("utf-8")
    root=base/"dev-learning"/"shopling"/"runtime"
    releases=set(re.findall(re.escape(str(root))+r"\\([a-f0-9]{20})\\shopling_sessions\.py",text))
    if len(releases)!=1:return "launcher_unavailable"
    directory=root/releases.pop()
    sys.path.insert(0,str(directory))
    import shopling_sessions as sessions
    from filelock import FileLock,Timeout
    cfg=Path(os.environ["LOCALAPPDATA"])/"CommerceOS"/"MobileWorkCenter"/"retail-options.json"
    if not cfg.is_file():return "unconfigured"
    account=json.loads(cfg.read_text("utf-8-sig")).get("dedicated")
    if account not in sessions.USERS:return "not_dedicated"
    folder=sessions.directory(account)
    reserved=sessions.reserved_profiles()
    if reserved is None:return "unavailable"
    if account in reserved:return "reserved"
    with sessions.lease(account,wait=0) as selected:
        if selected!=account or sessions._ready(folder) or sessions._login_hold(folder) or (folder/"attention").exists():
            return "busy"
        try:
            with FileLock(str(folder/"session.lock"),timeout=0):
                reserved=sessions.reserved_profiles()
                if reserved is None or account in reserved or not (folder/"profile").is_dir():return "busy"
                if sessions._login_hold(folder) or (folder/"attention").exists():return "waiting"
                req,cmd,env=sessions._worker(account,"check",None,no_credentials=True)
                if req.get("secret") or Path(cmd[1]).resolve()!=directory/"shopling_browser.cjs":
                    return "unavailable"
                sessions.mark_activity(account,"check")
                # Do not start a credential flow. The standard launcher alone owns login and 2FA.
                res=subprocess.run([sys.argv[1],sys.argv[2],cmd[1],cmd[2],str(folder)],
                    env=env,creationflags=subprocess.CREATE_NO_WINDOW,check=False)
                return None if res.returncode==0 else "unavailable"
        except Timeout:
            return "busy"
if __name__=="__main__":
    try: state=main()
    except Exception:state="unavailable"
    if state: print(json.dumps(dict(state=state)),flush=True)
