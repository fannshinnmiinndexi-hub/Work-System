"""Remove only unchanged registrations recorded for this installation's Python.

No memory code is executed and no memory folder needs to exist. Older installations
without receipts are deliberately left alone rather than guessing who owns a hook.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "memory-system"))
import install as system
from memsys.registration import receipts, digest


def remove_hooks(path, owned):
    settings = system.load_settings(path)
    entries = settings.get("hooks", {}).get("SessionStart", [])
    kept = []
    for entry in entries:
        hooks = entry.get("hooks", [])
        left = [h for h in hooks if h not in owned]
        if left == hooks:
            kept.append(entry)
        elif left:
            kept.append(dict(entry, hooks=left))
    if kept != entries:
        settings["hooks"]["SessionStart"] = kept
        system.save_settings(path, settings)


# Work's agent tools and where Work keeps the receipts of the registrations it made
# (work/electron/agents.cjs).
AGENT_TOOLS = (("work-browser", "mcpAgentReceipts"), ("work-computer", "mcpComputerAgentReceipts"),
               ("minibrowser", "mcpMiniBrowserAgentReceipts"))


def remove_browser_tools():
    """Remove Work's browser and computer tools from the agents, each only if unchanged."""
    if os.name != "nt" or not os.environ.get("APPDATA"):
        return
    state = Path(os.environ["APPDATA"]) / "WorkSpace" / "state.json"
    try:
        saved = json.loads(state.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if isinstance(saved, dict):
        for mcp, key in AGENT_TOOLS:
            remove_agent_tool(mcp, saved.get(key, {}))


def remove_agent_tool(mcp, owned):
    """Check the receipt against the CLI's current entry before removing it."""
    install = Path(__file__).resolve().parents[1]
    helper = str(install / "work-mcp.exe")
    system_dir = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"

    def run(args):
        return subprocess.run(args, cwd=install, capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=15, check=True, creationflags=subprocess.CREATE_NO_WINDOW).stdout

    for name in ("claude", "codex", "grok"):
        receipt = owned.get(name) if isinstance(owned, dict) else None
        if not isinstance(receipt, dict) or str(receipt.get("helper")).lower() != helper.lower():
            continue
        try:
            candidates = run([str(system_dir / "where.exe"), "$PATH:" + name]).splitlines()
            cli = next(p for p in candidates if Path(p).is_absolute())

            def agent(args):
                invocation = [cli, "mcp", *args]
                if Path(cli).suffix.lower() in (".cmd", ".bat"):
                    if any(re.search(r'[%!"\r\n]', arg) for arg in invocation):
                        raise ValueError("invalid agent CLI path")
                    command = " ".join(f'"{arg}"' for arg in invocation)
                    invocation = f'"{system_dir / "cmd.exe"}" /d /s /v:off /c "{command}"'
                return run(invocation)

            output = agent(["list"] if name == "grok" else ["get", mcp]).strip()
            if name == "grok":
                output = next((line.strip() for line in output.splitlines() if mcp in line), "")
            if hashlib.sha256(output.encode("utf-8")).hexdigest() != receipt.get("digest"):
                continue
            agent(["remove", *([] if name == "codex" else ["-s", "user"]), mcp])
        except (OSError, ValueError, StopIteration, subprocess.SubprocessError) as error:
            print(f"Could not clean up the Work {mcp} registration for {name}: {error}")


def main():
    remove_browser_tools()
    root = receipts()
    records = list(root.glob("*.json"))
    if not records:
        print('No setup receipts for this Python; registrations left unchanged.')
        return
    receipts_data = [json.loads(f.read_text(encoding="utf-8")) for f in records]
    home = Path.home() / ".claude"
    for path in (home / "settings.json", system.codex_home() / "hooks.json"):
        remove_hooks(path, [r["hooks"][str(path)] for r in receipts_data if str(path) in r["hooks"]])

    def remove_file(path):
        if path.is_file() and any(r["files"].get(str(path)) == digest(path) for r in receipts_data):
            path.unlink()

    for rule in (system.grok_home() / "rules").glob("dreaming-*.md"):
        remove_file(rule)
    remove_file(system.launcher_path())
    remaining = any(system.memory_hooks(system.load_settings(f)) for f in
                    (home / "settings.json", system.codex_home() / "hooks.json"))
    if not remaining and not system.grok_rules():
        for skills in system.agent_skill_dirs(home):
            for name in system.SKILLS:
                remove_file(skills / name / "SKILL.md")
    for f in records:
        f.unlink()


if __name__ == "__main__":
    main()
