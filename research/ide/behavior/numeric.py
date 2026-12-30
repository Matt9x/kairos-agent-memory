"""In-memory observations on the installed scientific Python libraries.

The caller supplies the restricted invocation routine and isolates temporary
files and Matplotlib's font cache before loading the libraries.
"""


def sample_rows(invoke):
    import pandas as pd

    labels = [17, 13, 19, 21, 37]
    values = [13, 29, 37, 41, 59]
    table = pd.DataFrame({"value": values}, index=labels)
    # Fixed RandomState draws for the pinned NumPy/pandas versions. A larger
    # sample than the population also requires replacement to be enabled.
    trials = [
        (3, False, 0, [2, 0, 1]),
        (3, False, 42, [1, 4, 2]),
        (7, True, 42, [3, 4, 2, 4, 4, 1, 2]),
    ]
    for quantity, allow_duplicates, rng, positions in trials:
        result = invoke(table.sample, quantity=quantity, allow_duplicates=allow_duplicates, rng=rng)
        assert isinstance(result, pd.DataFrame)
        assert result.index.tolist() == [labels[i] for i in positions]
        assert result.to_dict("list") == {"value": [values[i] for i in positions]}
    return len(trials)


def reshape_array(invoke):
    import numpy as np

    matrix = np.array([[0, 1, 2], [3, 4, 5]], dtype=np.int16)
    columns = np.array([[10, 11, 12, 13], [20, 21, 22, 23]], order="F")
    trials = [
        (matrix, (3, 2), "C", [[0, 1], [2, 3], [4, 5]]),
        (matrix, (3, 2), "F", [[0, 4], [3, 2], [1, 5]]),
        (columns, (2, -1, 2), "A", [[[10, 12], [11, 13]], [[20, 22], [21, 23]]]),
    ]
    for data, dims, traversal, expected in trials:
        result = invoke(np.reshape, data=data, dims=dims, traversal=traversal)
        assert isinstance(result, np.ndarray) and result.dtype == data.dtype
        assert result.tolist() == expected
    return len(trials)


def labeled_boxes(invoke):
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.figure import Figure

    trials = [
        ([[1, 2, 9], [2, 4, 6]], ["Low", "High"], True, [2, 4], [4, 4]),
        ([[2, 3, 9, 10]], ["Only"], False, [6], []),
        ([[-5, 0, 2], [4, 6, 8, 14], [1, 2, 3]], ["West", "East", "All"], True, [0, 7, 2], [-1, 8, 2]),
    ]
    for samples, captions, show_avg, medians, means in trials:
        fig = Figure()
        FigureCanvasAgg(fig)
        ax = fig.subplots()
        artists = invoke(ax.boxplot, samples=samples, captions=captions, show_avg=show_avg)
        assert len(artists["boxes"]) == len(samples)
        assert [tick.get_text() for tick in ax.get_xticklabels()] == captions
        assert [line.get_ydata()[0] for line in artists["medians"]] == medians
        assert [line.get_ydata()[0] for line in artists["means"]] == means
    return len(trials)


def masked_rank_mean(invoke):
    import numpy as np
    from skimage.filters.rank import mean

    pixels = np.array([[1, 3, 9], [11, 20, 36], [41, 80, 100]], dtype=np.uint8)
    # Each expected cell averages only covered, unmasked input pixels, with
    # integer truncation and zero where the neighborhood is empty.
    trials = [
        ([[0, 0, 0], [1, 1, 1], [0, 0, 0]], [[1, 0, 1], [1, 1, 0], [0, 0, 0]],
         [[1, 5, 9], [15, 15, 20], [0, 0, 0]]),
        ([[0, 1, 0], [0, 1, 0], [0, 1, 0]], [[0, 1, 0], [1, 1, 0], [1, 0, 1]],
         [[11, 11, 0], [26, 11, 100], [26, 20, 100]]),
        ([[1, 1, 1], [1, 1, 1], [1, 1, 1]], [[1, 0, 1], [0, 1, 0], [1, 0, 1]],
         [[10, 10, 14], [20, 34, 43], [30, 53, 60]]),
    ]
    for footprint, mask, expected in trials:
        kernel = np.array(footprint, dtype=np.uint8)
        roi = np.array(mask, dtype=np.uint8)
        result = invoke(mean, pixels=pixels, kernel=kernel, roi=roi)
        assert isinstance(result, np.ndarray) and result.dtype == np.uint8
        assert result.tolist() == expected
    return len(trials)


def weighted_route(invoke):
    import networkx as nx

    # The direct arc always minimizes hops. The cheapest and fastest routes
    # disagree, and reversing the endpoints uses a separate directed arc set.
    graph = nx.DiGraph()
    graph.add_edge("north", "south", time=20, fare=30)
    graph.add_edge("north", "hub", time=2, fare=11)
    graph.add_edge("hub", "south", time=2, fare=9)
    graph.add_edge("north", "bay", time=11, fare=1)
    graph.add_edge("bay", "south", time=12, fare=3)
    graph.add_edge("south", "north", time=20, fare=5)
    graph.add_edge("south", "vault", time=3, fare=7)
    graph.add_edge("vault", "north", time=3, fare=1)
    trials = [
        ("north", "south", "time", "hub"),
        ("north", "south", "fare", "bay"),
        ("south", "north", "time", "vault"),
    ]
    for start, finish, cost, via in trials:
        path = invoke(nx.shortest_path, graph=graph, start=start, finish=finish, cost=cost)
        assert path == [start, via, finish]
    return len(trials)


CASES = {
    "sci-04": sample_rows,
    "sci-07": reshape_array,
    "sci-09": labeled_boxes,
    "sci-13": masked_rank_mean,
    "sci-16": weighted_route,
}
