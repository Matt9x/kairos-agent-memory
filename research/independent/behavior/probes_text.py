"""In-memory behavioral checks for public APIs. No candidate code is loaded.

Local versions: arrow 1.4.0, prettytable 3.18.0, wcwidth 0.8.2, tqdm 4.67.3,
mistune 3.3.4, markdown-it-py 4.2.0. Case 9 checks prefix widths only:
wcwidth 0.8.2 ships just Unicode 17.0.0 and ignores unicode_version.
"""

ALLOWED = {
    4: ["timeframe", "delta", "only_distance"],
    7: ["fieldname", "column", "valign"],
    9: ["pwcs", "n", "unicode_version"],
    12: ["callback", "stream", "method"],
    14: ["state", "rules"],
    17: ["state", "startLine", "endLine"],
}


def _german(invoke):
    from arrow.locales import GermanLocale

    samples = [
        ("minutes", -8, False, "vor 8 Minuten"),
        ("days", 5, False, "in 5 Tagen"),
        ("days", -3, True, "3 Tage"),
        ("hour", 1, True, "eine Stunde"),
    ]
    for unit_tag, shift, bare, expected in samples:
        caption = invoke(GermanLocale().describe, shift=shift, bare=bare, unit_tag=unit_tag)
        assert caption == expected
    return len(samples)


def _column(invoke):
    from prettytable import PrettyTable

    samples = [
        ("North", ["a", "b"], "t", ["a", "", "", "b", "", ""]),
        ("Center", ["1", "7"], "m", ["", "1", "", "", "7", ""]),
        ("South", ["3", "9"], "b", ["", "", "3", "", "", "9"]),
        ("Stack", ["j\nk", "yz"], "b", ["", "j", "k", "", "", "yz"]),
    ]
    for heading, entries, row_pos, expected in samples:
        table = PrettyTable(["Key"])
        table.add_rows([["A\nB\nC"], ["D\nE\nF"]])
        result = invoke(table.add_column, heading=heading, entries=entries, row_pos=row_pos)
        assert result is None
        assert table.field_names == ["Key", heading]
        assert table.rows == [["A\nB\nC", entries[0]], ["D\nE\nF", entries[1]]]
        assert table.align[heading] == "c"
        lines = [line for line in table.get_string().splitlines() if line.startswith("|")]
        assert [line.split("|")[2].strip() for line in lines] == [heading, *expected]
    return len(samples)


def _prefix_width(invoke):
    from wcwidth import wcswidth

    # Partial coverage only. A successful result cannot prove version selection.
    samples = [
        ("x\u4e2dy", 2, 3),     # Wide CJK character inside the prefix.
        ("e\u0301a", 2, 1),     # Combining accent contributes no extra cell.
        ("\u00b5\u00b7a", 1, 1),  # Default narrow ambiguous width.
        ("a\x01hello", 2, -1),  # Nonprintable control.
    ]
    for caption, char_limit, expected in samples:
        width = invoke(wcswidth, caption=caption, char_limit=char_limit, ucd_release="17.0.0")
        assert type(width) is int and width == expected
    return len(samples)


def _chunks(invoke):
    from io import BytesIO
    from tqdm.utils import CallbackIOWrapper

    samples = [
        ("read", b"abcde", [(2, b"ab"), (8, b"cde"), (3, b"")]),
        ("read", b"\x00QR", [(0, b""), (1, b"\x00"), (-1, b"QR")]),
        ("write", b"", [(b"abc", 3), (b"", 0), (b"\x00", 1)]),
        ("write", b"", [(b"!?", 2), (b"01234", 5)]),
    ]
    for io_name, initial, operations in samples:
        notified = []
        expected = []
        with BytesIO(initial) as payload_file:
            wrapped = invoke(CallbackIOWrapper, advance=notified.append,
                             payload_file=payload_file, io_name=io_name)
            assert notified == []
            for arg, returned in operations:
                if io_name == "read":
                    assert wrapped.read(arg) == returned
                    expected.append(len(returned))
                else:
                    assert wrapped.write(arg) == returned
                    expected.append(len(arg))
                assert notified == expected
            # The opposite operation must pass through without notifying.
            if io_name == "read":
                assert wrapped.write(b".") == 1
                assert payload_file.getvalue() == initial + b"."
            else:
                wrapped.seek(0)
                assert wrapped.read() == b"".join(data for data, _ in operations)
            assert notified == expected
    return len(samples)


def _restricted_blocks(invoke):
    from mistune import BlockParser, BlockState

    samples = [
        ("", "# Clock\n***\n", ["atx_heading"],
         [("heading", "Clock", 1), ("paragraph", "***\n", None)]),
        ("", "# Clock\n***\n", ["thematic_break"],
         [("paragraph", "# Clock\n", None), ("thematic_break", None, None)]),
        ("## ignore\n", "***\n## Path\n", ["atx_heading", "thematic_break"],
         [("thematic_break", None, None), ("heading", "Path", 2)]),
        ("# skip\n", "> cloud\n### Rain\n", ["atx_heading"],
         [("paragraph", "> cloud\n", None), ("heading", "Rain", 3)]),
    ]
    for prefix, body, enabled_names, expected in samples:
        block_ctx = BlockState()
        block_ctx.process(prefix + body)
        block_ctx.cursor = len(prefix)
        result = invoke(BlockParser().parse, block_ctx=block_ctx, enabled_names=enabled_names)
        assert result is None and block_ctx.cursor == len(prefix + body)
        actual = [(t["type"], t.get("text"), t.get("attrs", {}).get("level"))
                  for t in block_ctx.tokens]
        assert actual == expected
    return len(samples)


def _line_range(invoke):
    from markdown_it import MarkdownIt
    from markdown_it.rules_block import StateBlock

    # Each expected token carries its own original line range.
    samples = [
        ("# Left\n## Delta\n### Right\n", 1, 2,
         [("heading_open", "h2", "", [1, 2]), ("inline", "", "Delta", [1, 2]),
          ("heading_close", "h2", "", None)]),
        ("## Left\n***\n# End\n***\n", 1, 3,
         [("hr", "hr", "", [1, 2]), ("heading_open", "h1", "", [2, 3]),
          ("inline", "", "End", [2, 3]), ("heading_close", "h1", "", None)]),
        ("# Left\n\n---\n\n# Right\n", 2, 3, [("hr", "hr", "", [2, 3])]),
        ("### First\n***\n# Last\n", 0, 1,
         [("heading_open", "h3", "", [0, 1]), ("inline", "", "First", [0, 1]),
          ("heading_close", "h3", "", None)]),
    ]
    for source, first_row, stop_row, expected in samples:
        md = MarkdownIt()
        parse_ctx = StateBlock(source, md, {}, [])
        result = invoke(md.block.tokenize, parse_ctx=parse_ctx,
                        first_row=first_row, stop_row=stop_row)
        assert result is None and parse_ctx.line == stop_row
        assert [(t.type, t.tag, t.content, t.map) for t in parse_ctx.tokens] == expected
    return len(samples)


CASES = {
    4: _german,
    7: _column,
    9: _prefix_width,
    12: _chunks,
    14: _restricted_blocks,
    17: _line_range,
}
