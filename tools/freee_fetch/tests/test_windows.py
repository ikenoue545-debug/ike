"""Windows の資格情報ファイルの権限（icacls）のテスト。Windows がなくても動くよう、icacls・whoami を偽物に差し替える。"""
import pathlib
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import freee_fetch as FF  # noqa: E402

ME = "S-1-5-21-1111111111-2222222222-3333333333-1001"
OTHER = "S-1-5-21-1111111111-2222222222-3333333333-1002"


class FakeWindows:
    """icacls と whoami の最小限のまね。ファイルごとに（継承の有無, [(種類, SID)]）を持つ。"""

    def __init__(self, sys32, aces, protected=False, remove_fails=False, sddl_extra=""):
        self.sys32, self.aces, self.protected = pathlib.Path(sys32), list(aces), protected
        self.remove_fails, self.sddl_extra, self.calls = remove_fails, sddl_extra, []

    def run(self, args, capture_output=True):
        self.calls.append(args)
        exe = pathlib.Path(args[0])
        ok = lambda out=b"": subprocess.CompletedProcess(args, 0, out, b"")  # noqa: E731
        ng = subprocess.CompletedProcess(args, 5, b"", b"")
        if exe.parent != self.sys32:
            return ng   # 場所を指定しないで呼んだ
        if exe.name == "whoami.exe":
            return ok(f'"office\\ikegami","{ME}"\r\n'.encode("cp932"))
        a = args[2:]
        if a[:1] == ["/save"]:
            sddl = "D:" + ("PAI" if self.protected else "AI") + "".join(f"({t};;FA;;;{s})" for t, s in self.aces) + self.sddl_extra
            pathlib.Path(a[1]).write_bytes(("﻿" + f"{pathlib.Path(args[1]).name}\r\n{sddl}\r\n").encode("utf-16-le"))
            return ok()
        if a[:1] == ["/inheritance:r"]:
            assert a[1] == "/grant:r" and a[2] == f"*{ME}:F", a
            self.protected = True
            self.aces = [x for x in self.aces if not x[0].endswith("ID")]   # 継承した項目は消える
            self.aces = [x for x in self.aces if x[1] != ME] + [("A", ME)]
            return ok()
        if a[:1] == ["/remove"]:
            if self.remove_fails:
                return ok()   # 成功と言うのに消えていない
            sid = a[1].lstrip("*")
            self.aces = [x for x in self.aces if x[1] != sid and FF.SDDL_ALIASES.get(x[1]) != sid]
            return ok()
        return ng


class Restrict(unittest.TestCase):
    def setUp(self):
        self.sys32 = tempfile.mkdtemp()
        for n in ("icacls.exe", "whoami.exe"):
            (pathlib.Path(self.sys32) / n).write_bytes(b"")
        self.dir = pathlib.Path(tempfile.mkdtemp())
        self.file = self.dir / "credentials.json"
        self.file.write_text("{}")

    def go(self, fake):
        with mock.patch.object(FF, "_system32", lambda: pathlib.Path(self.sys32)), mock.patch.object(FF.subprocess, "run", fake.run):
            FF._win_restrict_to_me(self.file)
        return fake

    def test_inherited_and_explicit_entries_of_others_are_removed(self):
        fake = self.go(FakeWindows(self.sys32, [("AID", "BU"), ("A", OTHER), ("A", "WD"), ("D", "AU"), ("A", ME)]))
        self.assertEqual(fake.aces, [("A", ME)])
        self.assertTrue(fake.protected)

    def test_tools_are_called_by_full_path_and_user_by_sid(self):
        fake = self.go(FakeWindows(self.sys32, [("A", OTHER)]))
        self.assertTrue(all(pathlib.Path(c[0]).parent == pathlib.Path(self.sys32) for c in fake.calls))
        grant = next(c for c in fake.calls if "/grant:r" in c)
        self.assertEqual(grant[-1], f"*{ME}:F")

    def test_stops_when_others_remain(self):
        with self.assertRaises(FF.Stop):
            self.go(FakeWindows(self.sys32, [("A", OTHER)], remove_fails=True))

    def test_stops_on_unknown_alias(self):
        with self.assertRaises(FF.Stop):
            self.go(FakeWindows(self.sys32, [("A", "ZZ")]))

    def test_stops_when_icacls_missing(self):
        (pathlib.Path(self.sys32) / "icacls.exe").unlink()
        with self.assertRaises(FF.Stop):
            self.go(FakeWindows(self.sys32, []))

    def test_stops_when_system_folder_unknown(self):
        with mock.patch.object(FF, "_system32", side_effect=FF.Stop(FF._WIN_FAIL)):
            with self.assertRaises(FF.Stop):
                FF._win_restrict_to_me(self.file)

    def test_temp_file_is_deleted_on_failure(self):
        tmp = self.dir / ".cred-abc.tmp"
        tmp.write_text("")
        store = FF.Store.__new__(FF.Store)
        with mock.patch.object(FF, "_win_restrict_to_me", side_effect=FF.Stop(FF._WIN_FAIL)):
            with self.assertRaises(FF.Stop):
                store._protect_windows(tmp)
        self.assertFalse(tmp.exists())

    def test_acl_dump_file_is_cleaned_up(self):
        self.go(FakeWindows(self.sys32, [("A", OTHER)]))
        self.assertEqual([p.name for p in self.dir.iterdir()], ["credentials.json"])


if __name__ == "__main__":
    unittest.main()
