import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace

from scripts import check_environment as diagnostic


class DiagnosticTest(unittest.TestCase):
    def test_matching_local_environment(self):
        diagnostic.python_environment(Path(".venv"), Path("base"), "3.12.13", "3.12.13", Path(".venv"))

    def test_rejects_wrong_python(self):
        with self.assertRaises(diagnostic.Blocked):
            diagnostic.python_environment(Path(".venv"), Path("base"), "3.12.12", "3.12.13", Path(".venv"))

    def test_rejects_base_or_other_environment(self):
        for prefix in (Path("base"), Path("other")):
            with self.subTest(prefix=prefix), self.assertRaises(diagnostic.Blocked):
                diagnostic.python_environment(prefix, Path("base"), "3.12.13", "3.12.13", Path(".venv"))

    def test_cpu_only_wheel_fails_cuda_requirement(self):
        with self.assertRaisesRegex(RuntimeError, "CPU-only"):
            diagnostic.cuda_build_version(SimpleNamespace(version=SimpleNamespace(cuda=None)))
        self.assertEqual(diagnostic.cuda_build_version(SimpleNamespace(version=SimpleNamespace(cuda="12.8"))), "12.8")

    def test_check_reports_missing_dependency_and_failed_operator(self):
        def missing():
            raise ModuleNotFoundError("dependency")

        def failed():
            raise RuntimeError("operator")

        with redirect_stdout(StringIO()):
            self.assertEqual(diagnostic.check("Ok", lambda: {}), "PASS")
            self.assertEqual(diagnostic.check("Missing", missing), "BLOCKED")
            self.assertEqual(diagnostic.check("Error", failed), "FAIL")

    def test_verdict_prioritizes_runtime_failure(self):
        for checks, verdict, code in (
            (["PASS", "PASS"], "PASS", 0),
            (["PASS", "BLOCKED"], "BLOCKED", 2),
            (["BLOCKED", "FAIL"], "FAIL", 1),
        ):
            with self.subTest(checks=checks):
                self.assertEqual(diagnostic.overall_status(checks), verdict)
                self.assertEqual(diagnostic.EXIT_CODES[verdict], code)
