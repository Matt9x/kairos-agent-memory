"""Functional probes with public, installed libraries and fixed in-memory values."""

def poster(invoke):
    from starlette.responses import FileResponse
    tests=[
        ('blue','map.png','image/png','attachment; filename="map.png"'),
        ('green','west bay.webp','image/webp',"attachment; filename*=utf-8''west%20bay.webp"),
        ('east','guide.svg','image/svg+xml','attachment; filename="guide.svg"'),
    ]
    for i,(path,name,mime,expected) in enumerate(tests):
        doc=invoke(FileResponse,poster=path,download_name=name,metadata={'X-Gallery':str(i)},mime=mime)
        # Only construction is in scope. Do not serve a response or open an image file.
        assert doc.path==path and doc.filename==name and doc.media_type==mime
        assert doc.status_code==200 and doc.headers['X-Gallery']==str(i)
        assert doc.headers['Content-Disposition']==expected
    return len(tests)


def escape(invoke):
    from tornado.escape import url_escape
    tests=[
        ('a + b',True,'a+%2B+b'),
        ('a/b c',False,'a/b%20c'),
        ('中 文!?',True,'%E4%B8%AD+%E6%96%87%21%3F'),
    ]
    for text,plus,expected in tests:
        assert invoke(url_escape,phrase=text,spaces_as_plus=plus)==expected
    return len(tests)


def records(invoke):
    import attr

    @attr.define
    class Row:
        code: str
        cost: int

    @attr.define
    class Batch:
        item: Row
        count: tuple
        note: str

    row=Row('A',8)
    sample=Batch(row,(1,2),'draft')
    cases=[
        (True,True,'cost',dict(item=dict(code='A'),count=(1,2),note='draft')),
        (True,False,'note',dict(item=dict(code='A',cost=8),count=[1,2])),
        (False,False,'note',dict(item=row,count=(1,2))),
    ]
    for nested,keep,skip,expected in cases:
        def include(field,value):return field.name!=skip
        assert invoke(attr.asdict,record=sample,nested=nested,predicate=include,keep_types=keep)==expected
    return len(cases)


def money(invoke):
    from babel.numbers import format_currency
    tests=[
        (12345.25,'USD','en_US',True,'latn','$12,345.25'),
        (12345.25,'EUR','de_DE',False,'latn','12345,25\u00a0€'),
        (12345.25,'USD','en_US',True,'arab','$12\u066c345\u066b25'),
    ]
    for amount,unit,region,groups,digits,expected in tests:
        result=invoke(format_currency,subtotal=amount,iso_unit=unit,region_tag=region,
                      group_digits=groups,digit_system=digits)
        assert result==expected
    return len(tests)


def article(invoke):
    import io
    from markdown import Markdown
    tests=[
        ('# Title','<h1>Title</h1>'),
        ('**例** & a','<p><strong>例</strong> &amp; a</p>'),
        ('* unit\n* test','<ul>\n<li>unit</li>\n<li>test</li>\n</ul>'),
    ]
    for source,html in tests:
        before=io.BytesIO(source.encode())
        after=io.BytesIO()
        engine=Markdown()
        assert invoke(engine.convertFile,article_buffer=before,html_buffer=after) is engine
        assert after.getvalue()==html.encode()
    return len(tests)


def lexer(invoke):
    from pygments.lexers import find_lexer_class_by_name
    tests=[('python','PythonLexer'),('json','JsonLexer'),('css','CssLexer')]
    for alias,expected in tests:
        result=invoke(find_lexer_class_by_name,syntax=alias)
        assert result.__name__==expected and alias in result.aliases
    return len(tests)


CASES={'b-starlette-file':poster,'c09-stable':escape,'b-attrs-convert':records,
       'c13-stable':money,'c10-stable':article,'c11-stable':lexer}
