"""Experimental Python call-binding evidence. No application imports, execution, or semantic inference."""
from __future__ import annotations
import ast
import hashlib
import json
import re
from pathlib import Path


def load_pinned(root: Path, item: dict, *, license_file=False) -> bytes:
    if not re.fullmatch('[0-9a-f]{40}',item['sha']):
        raise ValueError('expected pinned commit')
    rel = item['licensePath' if license_file else 'path']
    if not rel or not all(re.fullmatch(r'[\w. +@-]+',p) and p not in {'.','..'} for p in rel.split('/')):
        raise ValueError('unsafe input path')
    path=(root/item['sha']/rel).resolve()
    if not path.is_relative_to(root.resolve()):
        raise ValueError('input path escapes cache')
    raw=path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != item['licenseSha256' if license_file else 'sha256']:
        raise ValueError('unexpected file bytes')
    return raw


def declared(text: str, symbol: str):
    """Find a unique public definition by qualified name. Drop a bound receiver."""
    scope = ast.parse(text)
    for name in symbol.split('.'):
        options = [n for n in scope.body if isinstance(n,(ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef)) and n.name==name]
        if len(options)!=1:
            raise ValueError('ambiguous or missing symbol')
        scope=options[0]
    if not isinstance(scope,(ast.FunctionDef,ast.AsyncFunctionDef)):
        raise ValueError('expected a function')
    args=scope.args
    pos=args.posonlyargs+args.args
    out=[(node.arg,'pos' if i<len(args.posonlyargs) else 'both',i<len(pos)-len(args.defaults)) for i,node in enumerate(pos)]
    if '.' in symbol:
        if not out or out[0][0] not in ('self','cls'):
            raise ValueError('unsupported method')
        out.pop(0)
    if args.vararg:
        out.append((args.vararg.arg,'args',False))
    for node,default in zip(args.kwonlyargs,args.kw_defaults):
        out.append((node.arg,'kw',default is None))
    if args.kwarg:
        out.append((args.kwarg.arg,'kwargs',False))
    return out


def signature(params):
    items=[]
    kw=False
    for i,(name,kind,required) in enumerate(params):
        if kind=='kw' and not kw:
            items.append('*')
            kw=True
        if kind in ('args','kwargs'):
            items.append(('*' if kind=='args' else '**')+name)
            kw=True
        else:
            items.append(name+('' if required else '=...'))
        if kind=='pos' and (i+1==len(params) or params[i+1][1]!='pos'):
            items.append('/')
    return 'api('+', '.join(items)+')'


def project(text, symbol, old_example):
    """Project only the destinations of a previously recorded example.

    Compare the same OLD example in both eras. No current solution or expected
    parameter map participates in calculation. Unsupported evidence is rejected.
    """
    try:
        params=declared(text,symbol)
        call=ast.parse(old_example,mode='eval').body
        if not isinstance(call,ast.Call) or not isinstance(call.func,ast.Name) or call.func.id!='api':
            return None
        inputs=call.args+[kw.value for kw in call.keywords]
        if not inputs or not all(isinstance(n,ast.Name) for n in inputs):
            return None
        if len({n.id for n in inputs})!=len(inputs):
            return None
        order=[name for name,kind,_ in params if kind in ('pos','both')]
        var=next((name for name,kind,_ in params if kind=='args'),None)
        named={name for name,kind,_ in params if kind in ('both','kw')}
        required={name for name,_,req in params if req}
        used=set()
        mapping=[]
        for i,arg in enumerate(call.args):
            if i<len(order):
                dest=order[i]
                used.add(dest)
                mapping.append([arg.id,dest])
            elif var:
                mapping.append([arg.id,var,i-len(order)])
            else:
                return None
        for kw in call.keywords:
            if kw.arg not in named or kw.arg in used:
                return None
            used.add(kw.arg)
            mapping.append([kw.value.id,kw.arg])
        if not required.issubset(used):
            return None
        return json.dumps(['py-call/v1',symbol,mapping],separators=(',',':'),ensure_ascii=True)
    except (SyntaxError,AttributeError,ValueError,RecursionError):
        return None
