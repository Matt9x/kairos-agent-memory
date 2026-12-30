"""Local synthetic exchange only. No model, upstream project, or network."""
import argparse
import json
from pathlib import Path
import threading
import time
from types import SimpleNamespace
from test_platform import check,write


def main(args):
    base=args.work
    base.mkdir(parents=True)
    fixtures=base/"tasks"
    exchange=base/"exchange"
    exchange.mkdir()
    cases=[]
    schedule=["saved","abstained","rejected","rejected","superseded"]
    for i,label in enumerate(schedule):
        key=f'k{i:010x}'
        directory=fixtures/key
        old=directory/"s1"
        new=directory/"s2"
        old.mkdir(parents=True)
        new.mkdir()
        call="api(items, limit=amount)"
        if i == 4: call="api(items, capacity=amount)"
        uri="symbol:policy.py#quota"
        write(directory/"s1.json",dict(key=key,example=call,sourceId=uri))
        write(directory/"s2.json",dict(id=key,key=key,intent="adapt",placeholder="...",repo="example/public",
                                     request="Use items and amount.",sourceId=uri,symbol="quota",
                                     targetVersion="2",variables=["items","amount"]))
        adapter=f"# kairos: {key}\ndef adapt(api, items, amount):\n    return "
        (old/"adapter.py").write_bytes((adapter+call+"\n").encode())
        (new/"adapter.py").write_bytes((adapter+"...\n").encode())
        (old/"policy.py").write_bytes(("def quota(items, "+("capacity" if i==4 else "limit")+"):\n    return items\n").encode())
        (new/"policy.py").write_bytes(b"def quota(items, capacity):\n    return items\n")
        cases.append(dict(id=key,category="body" if i==4 else "migration"))
    manifest=base/"manifest.json"
    write(manifest,dict(cases=cases))
    done=[]
    def respond():
        for i,case in enumerate(cases):
            key=case["id"]
            path=exchange/(key+".request.json")
            deadline=time.monotonic()+90
            while not path.exists():
                if time.monotonic()>deadline:return
                time.sleep(.05)
            req=json.loads(path.read_bytes())
            assert req["key"]==key and req["task"]["key"]==key and req["signature"]=="api(items, capacity)"
            assert req["status"]==("eligible" if i==4 else "changed")
            assert ("example" in req)==(i==4)
            assert 'limit=' not in json.dumps(req)
            answer = {"key":key,"code":"api(items, capacity=amount)"}
            if i==1:answer={"key":key,"abstain":True}
            if i==2:answer["code"]="api(items, capacity=amount)\nextra()"
            if i==3:answer["key"]="wrong"
            if i==4:
                (base/"run"/"projects"/key/"policy.py").write_bytes(b"def quota(items):\n    return items\n")
            draft=exchange/(key+".response.tmp")
            write(draft,answer)
            draft.replace(exchange/(key+".response.json"))
            done.append(key)
    t=threading.Thread(target=respond,daemon=True)
    t.start()
    check(SimpleNamespace(ide=args.ide,host=args.host,junit=args.junit,work=base/"run",
                          fixtures=fixtures,manifest=manifest,limit=None,bridge_dir=exchange))
    t.join(1)
    assert len(done)==len(schedule)
    observations=json.loads((base/"run"/"summary.json").read_bytes())["observations"]
    assert [r["response"] for r in observations]==schedule
    for i,case in enumerate(cases):
        key=case["id"]
        expected=(fixtures/key/"s2"/"adapter.py").read_bytes()
        if i==0:expected=expected.replace(b"return ...",b"return api(items, capacity=amount)")
        assert (base/"run"/"projects"/key/"adapter.py").read_bytes()==expected
    print("PASS: five synthetic protocol cases, one editor save, four safe non-writes")

if __name__=="__main__":
    ap=argparse.ArgumentParser()
    for key in ("ide","host","junit","work"):ap.add_argument("--"+key,type=lambda s:Path(s).resolve(),required=True)
    main(ap.parse_args())
