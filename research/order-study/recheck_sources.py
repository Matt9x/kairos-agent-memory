"""Compare the five existing exports against pinned, reconstructed snapshots. No model, no inference."""
from pathlib import Path
import argparse, sys
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import order_score as first
import restore_grade
from acquire import check,read,hfile

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    for name in ("base","run","out","export"):
        parser.add_argument("--"+name,type=Path,required=True)
    args=parser.parse_args()
    check(__debug__ and sys.flags.isolated and sys.dont_write_bytecode and sys.flags.no_site,"isolated")
    check(not args.out.exists() and not args.out.resolve().is_relative_to(HERE.parents[1]),"new_external_folder")
    study=first.study
    plan=read(study.ORDER)
    labels=study.plan()
    config=read(args.run/"design.json")
    check(study.seal()=={k:v for k,v in read(study.LOCK).items() if k!="fixtures"} and
          config["lock"]==hfile(study.LOCK) and config["cold"] and
          config["allocation"]==hfile(study.ORDER) and len(plan)==64,"changed_study")
    full=restore_grade.rebuilt(args.base)
    selected={k:full[k] for k in labels}
    dates=read(study.REP/"dates.json")
    rows=[];sessions=[];subs=[];wires=[]
    for b in plan:
        folder=args.run/("p%03d"%b["pair"])
        done=read(folder/"complete.json")
        a,z,session=first.grade.receipts(folder,b,done)
        sessions.append(session)
        for key,before,after in zip(b["ids"],a["events"],z["events"],strict=True):
            entry=selected[key]
            active={**entry,"brief":study.brief(entry["brief"],labels[key],b)}
            r,s,w=first.grade.evaluate(folder,b,active,before,after,dates[key],session["overheadMs"]/6,True)
            r.update({f:b[f] for f in ("clauses","listing","named")})
            prop=read(folder/"actors"/key/"result.json")["proposal"]
            code=prop.get("code","").strip() if prop and r["operation"]=="write" else (
                entry["old"]["example"] if r["adopted"] is True else "")
            r["submittedForm"],r["submittedOrder"]=first.order_form(code,entry["brief"]["variables"],labels[key])
            rows.append(r);subs.append(s);wires.append(w)
    check(len(rows)==384 and sum(not r["metered"] for r in rows)==5,"unexpected_receipts")
    names=("contracts.json","rows.jsonl","sessions.json","submissions.jsonl","wire.jsonl")
    first.grade.export(args.out,rows,subs,wires,dict(config=config,sessions=sessions),selected)
    for name in names:check((args.export/name).read_bytes()==(args.out/name).read_bytes(),"different_export")
    print("5 identical exports. HOLD: incomplete cost records.")
