"""In-memory behavior checks for six public APIs. No candidate code is evaluated."""


ALLOWED = {
    58: ["validate", "ignore", "context"],
    64: ["geoms", "node_capacity"],
    91: ["logger", "log_level", "exc_info"],
    92: ["base", "factor", "max_value"],
    93: ["maxsize", "choice", "typed"],
    95: ["wrapped", "wrapper", "enabled"],
}

# Parameter -> permitted fixture name. Enforce again before calling GEOS.
RESTRICTED = {64: {"geoms": "shapes", "node_capacity": "fanout"}}


def _chart(invoke):
    from altair import UnitSpec
    from altair.utils.schemapi import SchemaBase, SchemaValidationError

    # Changing the field after construction allows testing invalid data without
    # disabling the library's global constructor validation.
    examples = [
        ("point", "first", ["title", "description"], True,
         {"mark": {"type": "point"}, "name": "first"}),
        ("bar", 17, ["description"], False,
         {"mark": {"type": "bar"}, "name": 17, "title": "Series"}),
        ("line", 21, ["title"], True, None),
        ("area", 35, ["name", "description"], True,
         {"mark": {"type": "area"}, "title": "Series"}),
    ]
    for mark, name, omitted, validate, expected in examples:
        spec = UnitSpec(mark=mark, title="Series", description="draft")
        spec.name = name
        assert spec.to_dict.__func__ is SchemaBase.to_dict
        try:
            result = invoke(spec.to_dict, omit_keys=omitted, check_schema=validate)
        except SchemaValidationError as exc:
            assert expected is None and list(exc.path) == ["name"]
            assert exc.instance == name
        else:
            assert expected is not None and result == expected
    return len(examples)


def _spatial(invoke):
    from functools import wraps
    from inspect import signature
    from shapely import Point, STRtree, box

    class Fanout:
        """Observe integer conversion in the native constructor."""

        def __init__(self, value):
            self.value = value
            self.reads = 0

        def __index__(self):
            self.reads += 1
            return self.value

    constructor = signature(STRtree)
    examples = [(2, 8, 0), (3, 10, -20), (4, 13, 15)]
    for limit, size, offset in examples:
        shapes = [Point(offset + i, 3 * i % 7) for i in range(size)]
        fanout = Fanout(limit)

        @wraps(STRtree, updated=())
        def guarded_tree(*args, **kwargs):
            bound = constructor.bind(*args, **kwargs).arguments
            if (bound.get("geoms") is not shapes
                    or bound.get("node_capacity") is not fanout
                    or fanout.value != limit or not 2 <= limit <= 4):
                raise AssertionError("unsafe spatial constructor arguments")
            return STRtree(*args, **kwargs)

        tree = invoke(guarded_tree, shapes=shapes, fanout=fanout,
                      labels=[f"old-{i}" for i in range(size)])
        assert fanout.reads > 0 and len(tree) == size
        window = box(offset + 1.5, -1, offset + 4.5, 8)
        assert sorted(tree.query(window).tolist()) == [2, 3, 4]
        assert tree.nearest(Point(offset + 6.1, 4)) == 6
        assert tree.query(box(offset - 9, -2, offset - 1, 9)).size == 0
    return len(examples)


def _logging(invoke):
    from tenacity import RetryAction, RetryCallState, Retrying, before_sleep_log

    class Sink:
        def __init__(self):
            self.events = []

        def log(self, level, message, *, exc_info):
            self.events.append((level, message, exc_info))

    def operation():
        raise AssertionError("the retry target must never be called")

    examples = [(20, True, 0.25, "busy"), (40, False, 1.5, "offline"),
                (30, True, 2, None)]
    for level, include, delay, reason in examples:
        sink = Sink()
        hook = invoke(before_sleep_log, destination=sink, severity=level,
                      with_trace=include)
        assert not sink.events
        state = RetryCallState(Retrying(), operation, (), {})
        state.next_action = RetryAction(delay)
        if reason is None:
            state.set_result("pending")
            expected, detail = False, "returned pending"
        else:
            failure = ValueError(reason)
            state.set_exception((ValueError, failure, None))
            expected = failure if include else False
            detail = f"raised ValueError: {reason}"
        hook(state)
        assert len(sink.events) == 1
        actual, message, trace = sink.events[0]
        assert actual == level and trace is expected
        assert "operation" in message and detail in message
        assert f"in {delay} seconds" in message
    return len(examples)


def _backoff(invoke):
    from itertools import islice
    from backoff import expo

    examples = [
        (3, 14, [1, 3, 9, 14, 14, 14]),
        (4, 16, [1, 4, 16, 16, 16, 16]),
        (1.5, 4, [1, 1.5, 2.25, 3.375, 4, 4]),
    ]
    for base, maximum, expected in examples:
        sequence = invoke(expo, radix=base, ceiling=maximum)
        assert next(sequence) is None  # backoff 2.x generator priming
        assert list(islice(sequence, len(expected))) == expected
    return len(examples)


def _cache(invoke):
    from cachetools.func import rr_cache

    examples = [(2, True, 0), (3, False, 2), (4, True, 1)]
    for size, separate, victim in examples:
        choices, calls = [], []

        def choose_victim(keys):
            choices.append(sorted(key[0] for key in keys))
            return next((key for key in keys if key[0] == victim), keys[0])

        def identify(value):
            calls.append(type(value))
            return type(value)

        decorate = invoke(rr_cache, capacity=size, choose_victim=choose_victim,
                          separate_types=separate)
        cached = decorate(identify)
        assert cached(1) is int
        assert cached(1.0) is (float if separate else int)
        assert calls == ([int, float] if separate else [int])
        assert not choices
        cached.cache_clear()
        calls.clear()
        for key in range(size):
            cached(key)
        assert not choices and len(calls) == size
        cached(size)
        assert choices == [list(range(size))]
        assert cached.cache_info().currsize == size
        for key in range(size + 1):
            if key != victim:
                cached(key)
        assert len(calls) == size + 1
        cached(victim)
        assert len(calls) == size + 2 and len(choices) == 2
    return len(examples)


def _wrapper(invoke):
    # Use the Python class in the requested wrappers.py, not the optional
    # top-level C accelerator that does not expose an inspectable signature.
    from wrapt.wrappers import FunctionWrapper

    examples = [(True, 4, 3, 19), (False, 5, 2, 10), (True, -2, 5, -3)]
    for enabled, x, multiplier, expected in examples:
        calls = []

        def target(value, *, scale):
            calls.append(("target", value, scale))
            return value * scale

        def intercept(wrapped, instance, args, kwargs):
            assert wrapped is target and instance is None
            calls.append(("intercept", args, dict(kwargs)))
            return wrapped(*args, **kwargs) + 7

        wrapped = invoke(FunctionWrapper, target=target, intercept=intercept,
                         active=enabled)
        assert not calls
        assert wrapped(x, scale=multiplier) == expected
        trace = [("target", x, multiplier)]
        if enabled:
            trace.insert(0, ("intercept", (x,), {"scale": multiplier}))
        assert calls == trace
    return len(examples)


def _checked(probe):
    def run(invoke):
        if not __debug__:
            raise AssertionError("behavior checks require assertions enabled")
        try:
            return probe(invoke)
        except AssertionError:
            raise
        except Exception as exc:
            raise AssertionError(f"{probe.__name__}: {type(exc).__name__}") from exc
    return run


CASES = {58: _checked(_chart), 64: _checked(_spatial), 91: _checked(_logging),
         92: _checked(_backoff), 93: _checked(_cache), 95: _checked(_wrapper)}
