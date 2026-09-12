from core.undo import UndoHistory


def snap(n, sel=None):
    return {"timeline": {"n": n}, "subtitles": None, "segments": [], "selected_sub": sel}


def test_record_dedupes_on_data_only():
    h = UndoHistory(limit=3)
    h.reset(snap(0))
    assert not h.can_undo() and not h.can_redo()
    assert h.record(snap(0, sel="x")) is False  # selection change alone: no point
    assert h.record(snap(1)) is True
    assert h.can_undo()


def test_undo_redo_branch_and_limit():
    h = UndoHistory(limit=3)
    h.reset(snap(0))
    h.record(snap(1))
    h.record(snap(2))
    assert h.undo() == snap(1)
    assert h.can_redo()
    assert h.redo() == snap(2)
    assert h.redo() is None
    h.undo()
    h.record(snap(9))  # drops the redo branch
    assert not h.can_redo() and [s["timeline"]["n"] for s in h.stack] == [0, 1, 9]
    h.record(snap(10))  # exceeds limit 3 -> oldest dropped
    assert [s["timeline"]["n"] for s in h.stack] == [1, 9, 10] and h.idx == 2
    assert h.undo() == snap(9) and h.undo() == snap(1) and h.undo() is None


def test_persist_roundtrip_and_bad_data():
    h = UndoHistory()
    h.reset(snap(0))
    h.record(snap(1))
    h.undo()
    d = h.to_dict()
    h2 = UndoHistory()
    assert h2.load(d) and h2.idx == 0 and h2.can_redo()
    assert h2.load({"stack": [], "idx": 0}) is False
    assert h2.load({"stack": [snap(0)], "idx": 5}) is False
    assert h2.load(None) is False
    assert h2.idx == 0  # untouched by failed loads
