#!/usr/bin/env python3
"""Safety guard (Claude Code PreToolUse hook). Blocks, every time, a few things
that must never happen, so it doesn't depend on an agent remembering the rule.

Exit 2 = block (the reason goes back to Claude). Any other problem (bad input,
no timezone data) exits 0, so the guard can never stop the agents from working.

Blocks:
1. Gmail sends (send_message / reply / forward) during night quiet hours,
   11:30pm-6:30am local time.
2. An email sent straight to a family's texting address (Google Voice's SMS
   gateway), except the founder's own number. Texts must be QUEUED
   ("Send text:" email) so the laptop bridge can re-check the conversation.
3. Marking spam or deleting a Gmail label.
4. git commit / git push in a cloud run (CLAUDE_CODE_REMOTE=true).

Weekly and holiday blackout windows are not checked here (they need a
calendar API over the network); the laptop bridge and the wake-up script
enforce those, and both stay quiet if the API can't be reached.

Register in .claude/settings.json:
  {"hooks": {"PreToolUse": [{"matcher": "*", "hooks": [
      {"type": "command", "command": "python3 .claude/hooks/guard.py"}]}]}}
"""
import json
import os
import re
import sys

TIMEZONE = os.environ.get("GUARD_TZ", "America/New_York")
TEXT_GATEWAY = "txt.voice.google.com"          # Google Voice SMS-to-email gateway
FOUNDER_NUMBER = os.environ.get("FOUNDER_TXT_NUMBER", "")  # set privately; never in the repo


def block(reason):
    sys.stderr.write("guard: " + reason + "\n")
    sys.exit(2)


def local_minutes():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    now = datetime.now(ZoneInfo(TIMEZONE))
    return now.hour * 60 + now.minute


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        return
    tool = str(data.get("tool_name", ""))
    inp = data.get("tool_input") or {}
    low = tool.lower()

    if tool == "Bash":
        cmd = str(inp.get("command", ""))
        if "GUARD_SELFTEST" in cmd:
            block("self-test OK: the guard hook is running.")
        if os.environ.get("CLAUDE_CODE_REMOTE") == "true" and re.search(r"\bgit\s+(commit|push)\b", cmd):
            block("routines never commit or push to the repository (CLAUDE.md).")
        return

    if not low.startswith("mcp__"):
        return

    if re.search(r"mark_\w*spam$|delete_label$", low):
        block("never mark spam or delete labels (CLAUDE.md).")

    if re.search(r"(send_message|reply|forward)$", low):
        blob = json.dumps(inp)
        to_founder = bool(FOUNDER_NUMBER) and FOUNDER_NUMBER in blob
        if TEXT_GATEWAY in blob and not to_founder and low.endswith("send_message"):
            block("texts to families and tutors are QUEUED: send a 'Send text: <phone> | <Name>' email to the team inbox instead.")
        if os.environ.get("GUARD_NOW"):  # for testing: minutes after midnight, local time
            m = int(os.environ["GUARD_NOW"])
        else:
            try:
                m = local_minutes()
            except Exception:
                return
        if m >= 23 * 60 + 30 or m < 6 * 60 + 30:
            block("night quiet hours (11:30pm-6:30am): send nothing. Write a 'hold' line in the handoff log; it goes out on the first run after 6:30am.")


if __name__ == "__main__":
    main()
