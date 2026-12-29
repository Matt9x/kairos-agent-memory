"""Render the held-out 7-way comparison as one offline HTML file with aggregate-safe inputs."""
import argparse, base64, hashlib, json
from pathlib import Path
HERE=Path(__file__).parent
FIELDS='id repo symbol arm model seed client category passed reused stalePattern read turns tokens input output delivered hint'.split()

def render(scored):
    template=(HERE/'report.html').read_text(encoding='utf-8')
    script=template.split('<script>')[1].split('</script>')[0]
    digest=base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    assert 'sha256-'+digest in template and template.count('__OBSERVATIONS__')==1
    observations=[{k:r[k] for k in FIELDS} for r in scored]
    plan=json.loads((HERE/'data/order-test.json').read_bytes())
    assert len(observations)==len(plan)==1848
    for r,item in zip(observations,plan,strict=True):
        assert all(r[k]==item[k] for k in ('id','arm','model','seed','client'))
        assert r['tokens']==r['input']+r['output']
    data=json.dumps(observations,ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c')
    return template.replace('__OBSERVATIONS__',data)

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('scored',type=Path)
    args.add_argument('output',type=Path)
    opts=args.parse_args()
    content=render([json.loads(s) for s in opts.scored.read_bytes().splitlines()])
    with opts.output.open('x',encoding='utf8',newline='\n') as out:out.write(content)
    print('wrote offline dashboard',len(content))
