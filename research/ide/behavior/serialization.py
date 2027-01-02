"""In-memory behavior probes against installed public APIs, with no external I/O.

The caller supplies a restricted argument dispatcher. Each count is a group of
assertions on a fresh input. The groups are repeated checks of one API task.
"""


def encode_json(invoke):
    from fastapi.encoders import jsonable_encoder
    from pydantic import BaseModel

    class Options(BaseModel):
        count: int = 0
        label: str | None = None

    class Envelope(BaseModel):
        options: Options
        revision: int = 1

    # Supplying a value equal to its default still sets the field.
    assert invoke(jsonable_encoder, payload=Options(count=0), sparse=True) == {"count": 0}
    assert invoke(jsonable_encoder, payload=Options(label=None), sparse=True) == {"label": None}
    assert invoke(jsonable_encoder, payload=Options(), sparse=False) == {"count": 0, "label": None}
    nested = Envelope(options=Options(count=0))
    assert invoke(jsonable_encoder, payload=nested, sparse=True) == {"options": {"count": 0}}
    return 4


def export_dict(invoke):
    from pydantic import BaseModel, Field

    class Ticket(BaseModel):
        count: int = Field(default=0, serialization_alias="itemCount")
        active: bool = Field(default=True, serialization_alias="isActive")

    # Deliberately exercise the selected compatibility method and let the
    # evaluator observe Pydantic's deprecation warning for dict().
    cases = (
        (True, True, {"itemCount": 0}),
        (False, True, {"count": 0}),
        (True, False, {"itemCount": 0, "isActive": True}),
        (False, False, {"count": 0, "active": True}),
    )
    for aliases, sparse, expected in cases:
        ticket = Ticket(count=0)
        assert invoke(ticket.dict, aliases=aliases, sparse=sparse) == expected
    return len(cases)


def parse_document(invoke):
    from decimal import Decimal
    from tomli import loads

    exact = "1.00000000000000000000000000013"
    parsed = invoke(loads, source="value = " + exact, decimal_reader=Decimal)
    assert type(parsed["value"]) is Decimal and parsed["value"] == Decimal(exact)

    # Only float tokens go through the callback. Preserve the parser's input
    # order, trailing zeros and exponent spelling, including nested values.
    tokens = []

    def tagged(token):
        tokens.append(token)
        return ("float", token)

    parsed = invoke(loads, source='[row]\nitems = [3.1400, 5, "2.0", false, -1.2e+3]', decimal_reader=tagged)
    assert tokens == ["3.1400", "-1.2e+3"]
    assert parsed["row"]["items"] == [("float", "3.1400"), 5, "2.0", False, ("float", "-1.2e+3")]

    parsed = invoke(loads, source="point = {offset = -0.000, step = 2E-4}", decimal_reader=Decimal)
    assert parsed["point"]["offset"].as_tuple() == Decimal("-0.000").as_tuple()
    assert parsed["point"]["step"].as_tuple() == Decimal("2E-4").as_tuple()
    return 3


def retry_policy(invoke):
    from urllib3.exceptions import MaxRetryError
    from urllib3.util.retry import Retry

    # No HTTP client is created. is_retry and increment act on policy state.
    cases = (
        (1, frozenset({"POST"}), "POST", "GET"),
        (3, frozenset({"GET", "PATCH"}), "PATCH", "DELETE"),
        (0, frozenset({"PUT"}), "PUT", "POST"),
    )
    for attempts, verbs, allowed, denied in cases:
        policy = invoke(Retry, attempts=attempts, verbs=verbs)
        assert policy.total == attempts and policy.allowed_methods == verbs
        assert policy.is_retry(denied, 429, has_retry_after=True) is False
        assert policy.is_retry(allowed, 429, has_retry_after=False) is False
        pending = policy
        for remaining in range(attempts, 0, -1):
            assert pending.is_retry(allowed.lower(), 429, has_retry_after=True) is True
            pending = pending.increment(method=allowed)
            assert pending.total == remaining - 1 and pending.allowed_methods == verbs
        assert pending.is_retry(allowed, 429, has_retry_after=True) is False
        try:
            pending.increment(method=allowed)
        except MaxRetryError:
            pass
        else:
            raise AssertionError("retry budget exceeded")
        assert policy.total == attempts and not policy.history
    return len(cases)


def layout(invoke):
    from rich.console import ConsoleDimensions, ConsoleOptions, NO_CHANGE

    # Explicit min/max bounds override width independently. With one omitted
    # via Rich's sentinel the remaining bound exposes the requested width.
    cases = (
        (40, 20, 60, (20, 60)),
        (9, 0, 9, (0, 9)),
        (12, NO_CHANGE, 18, (12, 18)),
        (42, 5, NO_CHANGE, (5, 42)),
        (28, NO_CHANGE, NO_CHANGE, (28, 28)),
    )
    for columns, floor, ceiling, expected in cases:
        original = ConsoleOptions(ConsoleDimensions(80, 24), False, 2, 79, True, "utf-8", 24)
        result = invoke(original.update, columns=columns, floor=floor, ceiling=ceiling)
        assert (result.min_width, result.max_width) == expected
        assert (original.min_width, original.max_width) == (2, 79)
        assert result.size == original.size and result.max_height == original.max_height
    return len(cases)


CASES = {
    "b-fastapi-encode": encode_json,
    "b-pydantic-dict": export_dict,
    "c05-change": parse_document,
    "c01-change": retry_policy,
    "b-rich-layout": layout,
}
