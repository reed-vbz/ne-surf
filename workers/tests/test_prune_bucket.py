from nesurf.prune_bucket import runs_to_delete


def test_keeps_the_newest_and_the_served_run():
    names = ["2026112600-aaaaaaaa", "2026112606-bbbbbbbb", "2026112612-cccccccc", "2026112618-dddddddd", "2026112518-eeeeeeee"]
    assert runs_to_delete(names, "2026112518-eeeeeeee", 3) == ["2026112600-aaaaaaaa"]
    assert runs_to_delete(names, None, 3) == ["2026112518-eeeeeeee", "2026112600-aaaaaaaa"]


def test_ignores_folders_that_are_not_runs_and_never_deletes_with_few_runs():
    assert runs_to_delete(["latest", "tmp-upload", "2026112600-aaaaaaaa"], None, 3) == []
    assert runs_to_delete(["2026112600-aaaaaaaa", "2026112600-aaaaaaaa"], None, 0) == ["2026112600-aaaaaaaa"]
