"""Exercise the installed Codex CLI as an MCP client, offline, with no model turns.
Run with python3 -B scripts/macos/test-cli-codex.py /path/to/folio
"""
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess as sp
import sys
import tempfile

binary=Path(sys.argv[1]).resolve(strict=True)
codex=shutil.which("codex")
if not codex: raise SystemExit("For this optional integration test, provide codex in PATH")
command=["/usr/bin/sandbox-exec","-p","(version 1)(allow default)(deny network*)",codex]
def timeout(*_): raise TimeoutError("Codex MCP client timed out")
signal.signal(signal.SIGALRM,timeout)

def check(tmp,folder,read_only):
    home=tmp/("readonly" if read_only else "write")
    home.mkdir()
    env=dict(PATH=os.environ['PATH'],HOME=str(home),CODEX_HOME=str(home),XDG_CONFIG_HOME=str(home),
             TMPDIR=str(tmp),LANG="en_US.UTF-8",CODEX_DISABLE_TELEMETRY="1")
    options=["--root",str(folder),"--format","codex"]+(["--read-only"] if read_only else [])
    config=sp.check_output([binary,"mcp-config",*options],env=env,text=True,timeout=10)
    (home/"config.toml").write_text('[analytics]\nenabled = false\n[feedback]\nenabled = false\n'+config)
    entries=json.loads(sp.check_output(command+["mcp","list","--json"],cwd=folder,env=env,timeout=15))
    assert any(e["name"]=="folio" for e in entries)
    proc=sp.Popen(command+["app-server"],cwd=folder,env=env,text=True,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE)
    number=0
    def send(body):
        proc.stdin.write(json.dumps({"jsonrpc":"2.0",**body},ensure_ascii=False)+"\n")
        proc.stdin.flush()
    def rpc(method,**params):
        nonlocal number
        number+=1
        send(dict(method=method,params=params,id=number))
        for line in proc.stdout:
            data=json.loads(line)
            if "method" in data:
                if "id" in data: raise ValueError("Unexpected request from client "+data["method"])
                continue
            if data.get("id")==number:
                if "error" in data: raise ValueError((method,data["error"]))
                return data["result"]
        raise RuntimeError("Codex client closed "+method)
    try:
        signal.alarm(80)
        rpc("initialize",clientInfo=dict(name="officer-cli-check",title="Folio",version="1.0.0"),capabilities=dict(experimentalApi=True))
        send(dict(method="initialized",params={}))
        # Only use app-server as an MCP transport. No turn/start, credentials,
        # user configuration, model requests, or app data.
        thread=rpc("thread/start",cwd=str(folder),ephemeral=True,approvalPolicy="never",sandbox="read-only" if read_only else "workspace-write")
        tid=thread["thread"]["id"]
        status=rpc("mcpServerStatus/list",threadId=tid,detail="full")
        entry=next(s for s in status["data"] if s["name"]=="folio")
        tools=entry["tools"]
        assert ("officer_write" in tools)==(not read_only) and "officer_read" in tools,(entry.get("toolsError"),len(tools))
        def call(tool,**args):
            result=rpc("mcpServer/tool/call",server="folio",threadId=tid,tool="officer_"+tool,arguments=args)
            assert not result.get("isError"),str(result["content"][0])[:200]
            return result
        path="겨울 행사.hwpx"
        text="한글 닭값 꽃잎 읽기"
        if not read_only:
            call("write",output=path,text=text)
            assert (folder/path).is_file()
        doc=call("read",path=path)
        assert text in doc["structuredContent"]["text"]
        view=call("inspect",path=path,edge=512)
        assert any(item.get("type")=="image" and item.get("data","").startswith("iVBOR") for item in view["content"])
        assert "officer_pdf_marks" in tools
        assert ("officer_pdf_edit" in tools)==(not read_only)
        assert ("officer_pass_batch" in tools)==(not read_only)
        for tool in ("brief","revise","table_edit"):
            assert ("officer_"+tool in tools)==(not read_only)
        if not read_only:
            report=call("brief",title="월별 판매량",period="11월",unit="개",output="시험.xlsx",
                        rows=[dict(label="온라인",target=30,actual=27),dict(label="매장",target=20,actual=23)])
            assert report["structuredContent"]["actual"]==50
            call("revise",path="시험.xlsx",output="제안.pptx",changes=[dict(label="매장",expectedActual=23,actual=25)])
            call("revise",path="제안.pptx",output="결과.docx")
            call("table_edit",path="결과.docx",output="수정.docx",
                 cells=[dict(table=1,row=2,column=3,expected="27",value="26")])
        for path,total in [("시험.xlsx",50),("제안.pptx",52),("수정.docx",51)]:
            entry=call("read",path=path,objects=True)["structuredContent"]
            assert entry["brief"]["actual"]==total
            assert sum(map(int,entry["objects"]["charts"][0]["series"][1]["val"]["values"]))==total
        # Exercise a cross-format workflow entirely through the real client.
        table="행사 참가자.xlsx"
        draft="입장권.pdf"
        final="수정 입장권.pdf"
        if not read_only:
            call("sheet",output=table,values=[["행사명","일시","번호"],["겨울 전시","월요일","0012"],["서울 전시","화요일","0013"]])
            # One AI tool call, two non-adjacent edits, one output.
            revised="최종 명단.xlsx"
            edited=call("sheet",path=table,start="B2",values=[["금요일"]],
                additionalRanges=[dict(start="A3",values=[["서울 전시 확정"]])],output=revised)["structuredContent"]
            assert edited["cells"]==2 and len(edited["ranges"])==2
            before=call("read",path=table)["structuredContent"]["text"]
            after=call("read",path=revised)["structuredContent"]["text"]
            assert "금요일" not in before and "서울 전시 확정" not in before
            assert "금요일" in after and "서울 전시 확정" in after
            passes=call("pass_batch",table=revised,titleColumn="행사명",noteColumn="일시",serialColumn="번호",output=draft)
            assert passes["structuredContent"]["documents"]==2
            call("pdf_edit",path=draft,output="검토본.pdf",changes=[
                dict(kind="text",text="검토 요청",page=2,x=6,y=90,width=25,height=8,fontSize=10,color="#ffffff")])
            note=call("pdf_marks",path="검토본.pdf",page=2)["structuredContent"]["marks"][0]
            call("pdf_edit",path="검토본.pdf",output=final,changes=[
                dict(kind="rewrite",id=note["id"],text="확인 완료")])
        original=call("pdf_marks",path=draft,page=2)["structuredContent"]
        assert original["total"]==0 and original["pages"]==2
        checked=call("pdf_marks",path=final,page=2)["structuredContent"]
        assert checked["total"]==1 and checked["marks"][0]["text"]=="확인 완료"
        result=call("read",path=final,page=2)["structuredContent"]["text"]
        assert all(value in result for value in ["0013","서울 전시 확정","확인 완료"])
        assert call("inspect",path=final,page=2,edge=960)["content"][0]["type"]=="image"
        print("Codex MCP "+("read-only" if read_only else "read/write"),len(tools),"tools, HWPX / XLSX to PDF / revisable text / PNG OK")
    except Exception:
        proc.terminate()
        _,errors=proc.communicate(timeout=8)
        print(errors[-600:],file=sys.stderr)
        raise
    finally:
        signal.alarm(0)
        if proc.poll() is None:
            try: proc.communicate(timeout=6)
            except sp.TimeoutExpired:
                proc.kill()
                proc.communicate()
with tempfile.TemporaryDirectory(prefix="officer-codex-") as root:
    tmp=Path(root).resolve()
    folder=tmp/'한글 "작업 폴더"'
    folder.mkdir()
    for read_only in [False,True]: check(tmp,folder,read_only)
