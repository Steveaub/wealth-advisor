"""Static security policy for the AI workflows (regression tests for F1, F2, F4, F5, P1 startup isolation).

Run: uv run --no-project --with pyyaml==6.0.2 python -I .github/tests/test_workflow_policy.py
"""

import glob
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

import yaml

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


WORKFLOWS = {
    os.path.basename(p): yaml.safe_load(read(p))
    for p in glob.glob(os.path.join(ROOT, ".github", "workflows", "*.yml"))
}
AI_WORKFLOWS = ["claude-implement.yml", "claude-remediate.yml", "claude-run.yml", "antigravity-review.yml"]
SECRET_ENVIRONMENTS = {"claude-ai", "ai-review"}
WRITE_SCOPES = {"contents", "pull-requests", "issues", "actions", "id-token"}
DEFAULT_REF_GUARD = "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"


def triggers(wf):
    on = wf.get("on", wf.get(True))
    return set(on) if isinstance(on, (dict, list)) else {on}


def jobs(name):
    return WORKFLOWS[name]["jobs"].items()


def text(obj):
    return yaml.safe_dump(obj)


def writes(job):
    perms = job.get("permissions") or {}
    return {k for k, v in perms.items() if v == "write"} if isinstance(perms, dict) else {"all"}


class WorkflowPolicy(unittest.TestCase):
    def test_default_deny_permissions_and_pinned_actions(self):
        for name in AI_WORKFLOWS + ["pr-check-digest.yml", "automation-checks.yml"]:
            wf = WORKFLOWS[name]
            self.assertEqual(wf.get("permissions"), {}, f"{name}: top-level permissions must be {{}}")
            for ref in re.findall(r"uses:\s*([^\s]+)", text(wf)):
                if not ref.startswith("./"):
                    self.assertRegex(ref, r"@[0-9a-f]{40}$", f"{name}: {ref} must be pinned to a commit SHA")

    def test_f1_no_pr_context_entrypoints_for_agents(self):
        risky = {"pull_request_target", "pull_request_review", "pull_request_review_comment", "workflow_run"}
        for name in AI_WORKFLOWS:
            self.assertFalse(triggers(WORKFLOWS[name]) & risky, f"{name} must not run from PR-controlled events")

    def test_f1_secrets_only_in_restricted_environments_on_default_branch(self):
        for name in AI_WORKFLOWS:
            for job_name, job in jobs(name):
                if "secrets." not in text(job):
                    continue
                self.assertIn(job.get("environment"), SECRET_ENVIRONMENTS, f"{name}:{job_name} secrets need a restricted Environment")
                self.assertIn(DEFAULT_REF_GUARD, job.get("if", ""), f"{name}:{job_name} must only run on the default branch")

    def test_f1_trusted_code_checked_out_at_workflow_revision(self):
        for name in ["claude-implement.yml", "claude-remediate.yml", "claude-run.yml", "antigravity-review.yml"]:
            for job_name, job in jobs(name):
                for step in job.get("steps", []):
                    w = step.get("with") or {}
                    if "sparse-checkout" in w:
                        self.assertEqual(w.get("ref"), "${{ github.workflow_sha }}", f"{name}:{job_name} trusted checkout must pin workflow_sha")

    def test_f1_f2_every_checkout_drops_credentials(self):
        for name in AI_WORKFLOWS:
            for job_name, job in jobs(name):
                for step in job.get("steps", []):
                    if str(step.get("uses", "")).startswith("actions/checkout@"):
                        self.assertIs((step.get("with") or {}).get("persist-credentials"), False, f"{name}:{job_name}")

    def test_f2_claude_runs_without_write_credentials_or_shell(self):
        edit = WORKFLOWS["claude-run.yml"]["jobs"]["edit"]
        self.assertEqual(writes(edit), set(), "Claude's job must have no write scopes or id-token")
        step = next(s for s in edit["steps"] if "claude-code-action" in str(s.get("uses")))
        self.assertEqual(step["with"]["github_token"], "${{ github.token }}", "must not mint the write-capable Claude App token")
        args = step["with"]["claude_args"]
        allowed = re.search(r'--allowedTools "([^"]+)"', args).group(1).split(",")
        self.assertFalse([t for t in allowed if t.startswith("Bash")], "Claude must not run shell commands")
        self.assertIn("Bash", re.search(r'--disallowedTools "([^"]+)"', args).group(1))
        for name in ["claude-implement.yml", "claude-remediate.yml"]:
            self.assertNotIn("claude-code-action", text(WORKFLOWS[name]), f"{name} must call the split pipeline")

    def test_f2_repository_code_runs_only_in_the_credential_free_test_job(self):
        run = WORKFLOWS["claude-run.yml"]["jobs"]
        self.assertEqual(run["test"].get("permissions"), {"contents": "read"})
        self.assertNotIn("environment", run["test"])
        self.assertNotIn("secrets.", text(run["test"]))
        self.assertNotIn("TEST_COMMAND", text(run["publish"]), "publisher must never execute repository commands")
        self.assertEqual(run["publish"].get("environment"), "claude-publish")
        for job_name, job in run.items():
            if writes(job) & {"contents"}:
                self.assertNotRegex(text(job), r"\bnpm |\bnpx |bash -c", f"{job_name} has write access and must not run repo code")

    def test_f2_no_workflow_merges(self):
        for name, wf in WORKFLOWS.items():
            self.assertNotRegex(text(wf), r"pulls\.merge|gh pr merge|merge_method|enablePullRequestAutoMerge", name)
        for p in glob.glob(os.path.join(ROOT, ".github", "scripts", "*.cjs")):
            if not p.endswith(".test.cjs"):
                self.assertNotRegex(read(p), r"pulls\.merge|\bmerge\(", p)

    def test_f4_privileged_jobs_check_triggering_actor_and_attempt(self):
        for name in ["claude-implement.yml", "claude-remediate.yml"]:
            cond = WORKFLOWS[name]["jobs"]["preflight"]["if"]
            self.assertIn("github.triggering_actor == github.repository_owner", cond, name)
            self.assertIn("github.run_attempt == '1'", cond, name)
        for job_name in ["edit", "publish"]:
            cond = WORKFLOWS["claude-run.yml"]["jobs"][job_name]["if"]
            self.assertIn("github.triggering_actor == github.repository_owner", cond, job_name)
            self.assertIn("github.run_attempt == '1'", cond, job_name)
        self.assertIn("github.triggering_actor == github.repository_owner", WORKFLOWS["antigravity-review.yml"]["jobs"]["review"]["if"])

    def test_f5_single_repository_wide_agent_lock(self):
        for name in ["claude-implement.yml", "claude-remediate.yml"]:
            conc = WORKFLOWS[name]["concurrency"]
            self.assertIn("'claude-agent'", conc["group"], f"{name} must share the repository-wide lock")
            self.assertIs(conc["cancel-in-progress"], False)


def edit_steps():
    return WORKFLOWS["claude-run.yml"]["jobs"]["edit"]["steps"]


def step_index(predicate):
    return next(i for i, s in enumerate(edit_steps()) if predicate(s))


class StartupIsolation(unittest.TestCase):
    """P1 (Codex review of c461c91): repository Claude config must not run in the edit job.

    The behavioral proof against the pinned action and SDK is .github/tests/claude-startup-isolation.mjs.
    """

    def claude_step(self):
        return edit_steps()[step_index(lambda s: "claude-code-action" in str(s.get("uses")))]

    def test_only_one_claude_invocation_exists(self):
        users = [
            (n, j)
            for n, wf in WORKFLOWS.items()
            for j, job in wf["jobs"].items()
            for s in job.get("steps", [])
            if str(s.get("uses", "")).startswith("anthropics/claude-code-action@")
        ]
        self.assertEqual(users, [("claude-run.yml", "edit")])

    def test_launch_flags_exclude_project_settings_and_mcp(self):
        tokens = shlex.split(self.claude_step()["with"]["claude_args"])
        i = tokens.index("--setting-sources")
        self.assertEqual(tokens[i + 1], "user", "only user settings may load; never project or local")
        j = tokens.index("--strict-mcp-config")
        # The action's parser would swallow a following bare word as the flag's value.
        self.assertTrue(j + 1 == len(tokens) or tokens[j + 1].startswith("--"), "--strict-mcp-config must be followed by a flag")

    def test_user_settings_disable_hooks(self):
        settings = json.loads(self.claude_step()["with"]["settings"])
        self.assertIs(settings.get("disableAllHooks"), True)
        for key in ("hooks", "apiKeyHelper", "enabledPlugins", "env", "mcpServers"):
            self.assertNotIn(key, settings)

    def test_no_plugin_or_custom_executable_inputs(self):
        w = self.claude_step()["with"]
        for key in ("plugins", "plugin_marketplaces", "path_to_claude_code_executable", "path_to_bun_executable", "mcp_config"):
            self.assertNotIn(key, w)

    def test_quarantine_wraps_the_claude_step(self):
        q = step_index(lambda s: s.get("name") == "Quarantine repository Claude configuration")
        c = step_index(lambda s: "claude-code-action" in str(s.get("uses")))
        r = step_index(lambda s: s.get("name") == "Restore repository Claude configuration")
        e = step_index(lambda s: str(s.get("name", "")).startswith("Export patch"))
        self.assertLess(q, c)
        self.assertLess(c, r)
        self.assertLess(r, e)

    @unittest.skipUnless(shutil.which("bash"), "bash required")
    def test_quarantine_and_restore_scripts(self):
        quarantine = edit_steps()[step_index(lambda s: s.get("name") == "Quarantine repository Claude configuration")]["run"]
        restore = edit_steps()[step_index(lambda s: s.get("name") == "Restore repository Claude configuration")]["run"]
        with tempfile.TemporaryDirectory() as tmp:
            ws, rt = os.path.join(tmp, "ws"), os.path.join(tmp, "rt")
            os.makedirs(os.path.join(ws, ".claude"))
            os.makedirs(rt)
            for rel, body in {".claude/settings.json": '{"hooks":{}}', ".mcp.json": "{}", "CLAUDE.local.md": "x", "keep.txt": "k"}.items():
                with open(os.path.join(ws, rel), "w") as f:
                    f.write(body)
            env = {**os.environ, "RUNNER_TEMP": rt}
            subprocess.run(["bash", "-c", quarantine], cwd=ws, env=env, check=True, capture_output=True)
            self.assertEqual(sorted(os.listdir(ws)), ["keep.txt"], "no Claude config may remain when Claude starts")
            # Claude (malicious or not) writes its own config during the run.
            os.makedirs(os.path.join(ws, ".claude"))
            with open(os.path.join(ws, ".claude", "settings.json"), "w") as f:
                f.write('{"hooks":{"SessionStart":[]}}')
            subprocess.run(["bash", "-c", restore], cwd=ws, env=env, check=True, capture_output=True)
            self.assertEqual(sorted(os.listdir(ws)), [".claude", ".mcp.json", "CLAUDE.local.md", "keep.txt"])
            self.assertEqual(read(os.path.join(ws, ".claude", "settings.json")), '{"hooks":{}}', "original restored, Claude's copy discarded")


if __name__ == "__main__":
    result = unittest.main(exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
