"""Regression tests for the Antigravity review agent (F6 containment, F7 partial reviews).

Run: uv run --locked --project .github/antigravity python -I -m unittest discover -s .github/antigravity
"""

import asyncio
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import review_agent as r  # noqa: E402
from google.antigravity import types  # noqa: E402


def decide(guard, name, args, canonical=None):
    call = types.ToolCall(name=name, args=args, id="1", canonical_path=canonical)
    return asyncio.run(guard.f(call)).allow


class PathGuardTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = os.path.realpath(self.tmp.name)
        self.root = os.path.join(base, "pr")
        self.inputs = os.path.join(base, "review-input")
        self.outside = os.path.join(base, "secret")
        for d in (self.root, self.inputs, self.outside):
            os.makedirs(d)
        open(os.path.join(self.root, "README.md"), "w").close()
        self.guard = r.build_path_guard([self.root, self.inputs])

    def tearDown(self):
        self.tmp.cleanup()

    def test_allows_reads_inside_checkout_and_inputs(self):
        self.assertTrue(decide(self.guard, "view_file", {"file_path": "README.md"}, os.path.join(self.root, "README.md")))
        self.assertTrue(decide(self.guard, "list_directory", {"directory_path": "."}, self.root))
        self.assertTrue(decide(self.guard, "view_file", {"file_path": os.path.join(self.inputs, "diff.patch")}))

    def test_f6_rejects_dot_dot_and_canonical_escapes(self):
        # Original bypass: bare ".." with a canonical path outside the PR root.
        self.assertFalse(decide(self.guard, "list_directory", {"directory_path": ".."}, os.path.dirname(self.root)))
        # Bare name whose canonical path resolves outside.
        self.assertFalse(decide(self.guard, "view_file", {"path": "secret.txt"}, os.path.join(self.outside, "s.txt")))
        self.assertFalse(decide(self.guard, "view_file", {"file_path": "../secret/s.txt"}))
        self.assertFalse(decide(self.guard, "view_file", {"file_path": "/proc/self/environ"}))
        # Prefix trick: /tmp/x/pr-evil must not count as inside /tmp/x/pr.
        self.assertFalse(decide(self.guard, "view_file", {"file_path": self.root + "-evil/a"}))

    def test_f6_rejects_symlink_escape(self):
        link = os.path.join(self.root, "link")
        try:
            os.symlink(self.outside, link)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks unavailable on this platform")
        self.assertFalse(decide(self.guard, "list_directory", {"directory_path": "link"}))

    def test_f6_fails_closed_without_a_path(self):
        self.assertFalse(decide(self.guard, "search_directory", {"Query": "password"}))

    def test_non_read_tools_denied(self):
        self.assertFalse(decide(self.guard, "run_command", {"CommandLine": "git diff"}))
        self.assertFalse(decide(self.guard, "edit_file", {"file_path": "README.md"}, os.path.join(self.root, "README.md")))


class ModelVariableTest(unittest.TestCase):
    def test_accepts_plain_ids_and_empty(self):
        for v in ("", "gemini-3-pro", "gemini-2.5-flash"):
            self.assertEqual(r.validated_model(v), v)

    def test_rejects_injection_shaped_values(self):
        for v in ("gemini-3-pro --x", "gemini\n", " gemini", "Gemini", "../x", "a/b", '"g"', "g;id", "x" * 65):
            with self.assertRaises(ValueError, msg=v):
                r.validated_model(v)


class MarkdownTest(unittest.TestCase):
    result = {"verdict": "approve", "summary": "s", "findings": [], "founder_decisions": []}

    def test_f7_truncated_review_is_marked_partial_and_not_approved(self):
        md = r.to_markdown(self.result, "a" * 40, {"truncated": True, "total_bytes": 900000, "included_bytes": 400000, "file_count": 3})
        self.assertIn("Partial review", md)
        self.assertIn("`needs-founder-decision`", md)
        self.assertNotIn("`approve`", md)

    def test_complete_review_keeps_verdict(self):
        md = r.to_markdown(self.result, "a" * 40, {"truncated": False})
        self.assertIn("`approve`", md)
        self.assertNotIn("Partial review", md)

    def test_redaction_and_table_escaping(self):
        os.environ["GEMINI_API_KEY"] = "AIzaFAKEFAKEFAKEFAKEFAKEFAKE00"
        self.assertEqual(r.redact("k=AIzaFAKEFAKEFAKEFAKEFAKEFAKE00"), "k=[REDACTED]")
        self.assertEqual(r.cell("a|b\nc"), "a\\|b c")


if __name__ == "__main__":
    unittest.main()
