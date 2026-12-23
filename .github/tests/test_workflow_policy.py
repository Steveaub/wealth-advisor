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

    @unittest.skipUnless(shutil.which("bash") and shutil.which("git"), "bash and git required")
    def test_quarantine_and_restore_scripts(self):
        quarantine = edit_steps()[step_index(lambda s: s.get("name") == "Quarantine repository Claude configuration")]["run"]
        restore = edit_steps()[step_index(lambda s: s.get("name") == "Restore repository Claude configuration")]["run"]
        with tempfile.TemporaryDirectory() as tmp:
            ws, rt = os.path.join(tmp, "ws"), os.path.join(tmp, "rt")
            os.makedirs(os.path.join(ws, ".claude"))
            os.makedirs(rt)
            files = {".claude/settings.json": '{"hooks":{}}', ".mcp.json": "{}", "CLAUDE.local.md": "x", "CLAUDE.md": "c", "keep.txt": "k"}
            for rel, body in files.items():
                with open(os.path.join(ws, rel), "w", newline="\n") as f:
                    f.write(body)
            git = lambda *a: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@e", "-c", "core.autocrlf=false", *a], cwd=ws, check=True, capture_output=True)
            git("init", "-q")
            git("add", "-A")
            git("commit", "-qm", "base")
            shutil.copytree(os.path.join(ws, ".git"), os.path.join(rt, "pristine.git"))
            env = {**os.environ, "RUNNER_TEMP": rt, "GITHUB_WORKSPACE": ws}
            subprocess.run(["bash", "-c", quarantine], cwd=ws, env=env, check=True, capture_output=True)
            self.assertEqual(sorted(os.listdir(ws)), [".git", "CLAUDE.md", "keep.txt"], "no Claude startup config may remain")
            # Claude, or the action's PR-context restore, writes config, a snapshot and edits CLAUDE.md.
            os.makedirs(os.path.join(ws, ".claude"))
            os.makedirs(os.path.join(ws, ".claude-pr"))
            for rel, body in {".claude/settings.json": '{"hooks":{"SessionStart":[]}}', ".claude-pr/x": "s", "CLAUDE.md": "edited"}.items():
                with open(os.path.join(ws, rel), "w", newline="\n") as f:
                    f.write(body)
            subprocess.run(["bash", "-c", restore], cwd=ws, env=env, check=True, capture_output=True)
            self.assertEqual(sorted(os.listdir(ws)), [".claude", ".git", ".mcp.json", "CLAUDE.local.md", "CLAUDE.md", "keep.txt"])
            self.assertEqual(read(os.path.join(ws, ".claude", "settings.json")), '{"hooks":{}}', "original restored, Claude's copy discarded")
            self.assertEqual(read(os.path.join(ws, "CLAUDE.md")), "c", "CLAUDE.md reset to the approved base")

    def test_restore_covers_every_action_sensitive_path(self):
        # Mirror of restore-config.ts SENSITIVE_PATHS at the pinned action; claude-remediation-restore.mjs
        # checks the live list from the pinned source.
        restore = edit_steps()[step_index(lambda s: s.get("name") == "Restore repository Claude configuration")]["run"]
        for p in [".claude", ".mcp.json", ".claude.json", ".gitmodules", ".ripgreprc", "CLAUDE.md", "CLAUDE.local.md", ".husky", ".claude-pr"]:
            self.assertIn(p, restore)


class LaunchValueValidation(unittest.TestCase):
    """F1 (Codex review of fb1de7c): repository variables must not reach claude_args unvalidated."""

    def run_jobs(self):
        return WORKFLOWS["claude-run.yml"]["jobs"]

    def test_variables_are_read_only_by_the_trusted_config_job(self):
        for name, wf in WORKFLOWS.items():
            for job_name, job in wf["jobs"].items():
                refs = set(re.findall(r"vars\.(CLAUDE_[A-Z_]+)", text(job)))
                if refs:
                    self.assertEqual((name, job_name), ("claude-run.yml", "config"), f"{name}:{job_name} reads {refs}")
        config = self.run_jobs()["config"]
        self.assertEqual(config.get("permissions"), {"contents": "read"})
        self.assertNotIn("environment", config)
        self.assertNotIn("secrets.", text(config))
        self.assertIn("claude-config.cjs", text(config))

    def test_claude_args_only_use_validated_outputs(self):
        edit = self.run_jobs()["edit"]
        self.assertEqual(edit.get("needs"), "config")
        self.assertNotIn("vars.", text(edit))
        step = next(s for s in edit["steps"] if "claude-code-action" in str(s.get("uses")))
        exprs = set(re.findall(r"\$\{\{\s*([^}]*?)\s*\}\}", step["with"]["claude_args"]))
        self.assertEqual(exprs, {"needs.config.outputs.model", "needs.config.outputs.max_turns", "runner.temp"})
        self.assertNotIn("${{", step["with"]["settings"], "settings must be a literal")

    def test_edit_rechecks_values_before_claude(self):
        steps = self.run_jobs()["edit"]["steps"]
        r = next(i for i, s in enumerate(steps) if s.get("name") == "Re-check validated launch values")
        c = next(i for i, s in enumerate(steps) if "claude-code-action" in str(s.get("uses")))
        self.assertLess(r, c)


class RequiredChecksContract(unittest.TestCase):
    """Governance: the default branch requires these checks, so they must always be able to report."""

    def required(self):
        src = read(os.path.join(ROOT, ".github", "scripts", "claude-governance.cjs"))
        return re.findall(r"'([a-z-]+)'", re.search(r"REQUIRED_CHECKS = Object\.freeze\(\[([^\]]+)\]", src).group(1))

    def test_required_check_names_match_job_names(self):
        jobs = WORKFLOWS["automation-checks.yml"]["jobs"]
        self.assertEqual(sorted(self.required()), sorted(jobs))
        for job_id, job in jobs.items():
            self.assertNotIn("name", job, f"{job_id}: a display name would change the check name")
            self.assertNotIn("if", job, f"{job_id}: a skipped required check can block merges")

    def test_checks_run_on_every_pull_request_and_can_be_dispatched(self):
        on = WORKFLOWS["automation-checks.yml"].get("on", WORKFLOWS["automation-checks.yml"].get(True))
        self.assertIn("pull_request", on)
        self.assertIn("workflow_dispatch", on)
        self.assertFalse(on["pull_request"], "no paths/branches filters on a required check")

    def test_only_the_publisher_can_dispatch_workflows(self):
        holders = sorted(
            (n, j) for n, wf in WORKFLOWS.items() for j, job in wf["jobs"].items() if "actions" in writes(job)
        )
        self.assertEqual(holders, [("claude-implement.yml", "run"), ("claude-remediate.yml", "run"), ("claude-run.yml", "publish")])
        publisher = read(os.path.join(ROOT, ".github", "scripts", "claude-publish.cjs"))
        self.assertIn("workflow_id: path.basename(REQUIRED_WORKFLOW)", publisher)
        governance = read(os.path.join(ROOT, ".github", "scripts", "claude-governance.cjs"))
        self.assertIn("const REQUIRED_WORKFLOW = '.github/workflows/automation-checks.yml';", governance)
        self.assertIn("automation-checks.yml", WORKFLOWS)
        self.assertNotRegex(publisher, r"createReview|submitReview|APPROVE", "automation must never approve")

    def test_no_restrict_updates_dependency(self):
        for p in glob.glob(os.path.join(ROOT, ".github", "scripts", "*.cjs")):
            if not p.endswith(".test.cjs"):
                self.assertNotRegex(read(p), r"type === 'update'", p)


if __name__ == "__main__":
    result = unittest.main(exit=False).result
    sys.exit(0 if result.wasSuccessful() else 1)
