#!/usr/bin/env python3
"""Illustrative stub of the agents' portal helper (the real one is private).

The real helper wraps a server-rendered admin portal (no API) in a few short,
safe commands, so agents never scrape whole pages, write their own form code or
see credentials. This stub keeps the PATTERNS and replaces the portal with a
tiny in-memory fake, so it runs as-is:

    python portal_example.py log-session T1 Lily 2026-01-05 19:00 45 Zoom
    python portal_example.py log-session T1 Lily 2026-01-05 19:00 45 Zoom   # -> ALREADY LOGGED
    python portal_example.py add-note students S1 "01/05/26 - real check-in sent."

Patterns worth copying:
1. Short output. Every command prints a few plain lines (the agent's context is
   precious), never raw HTML.
2. Idempotent writes. Agents retry and runs overlap, so every write checks first
   and prints ALREADY LOGGED / ALREADY THERE instead of writing twice.
3. Verify after writing. Submit once, re-read, and print LOGGED or FAILED: why.
4. Fingerprint before replace. Replacing a whole field (the portal's notes form
   replaces everything) requires the fingerprint from the last read, so anything
   added in between is never lost. A backup is saved first.
5. Credentials from the environment only, never printed.
6. Fail loudly on a firewall page: print PORTAL BLOCKED, so the agent writes a
   "-> Laptop: portal ..." handoff line instead of guessing.
"""
import hashlib
import json
import os
import sys

STATE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".fake_portal.json")
# Real helper: BASE = os.environ["PORTAL_BASE_URL"]; login from PORTAL_EMAIL / PORTAL_PASSWORD (never printed).


def load():
    if os.path.exists(STATE):
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    return {"sessions": [], "notes": {}}


def save(db):
    with open(STATE, "w", encoding="utf-8") as f:
        json.dump(db, f, indent=1)


def out(lines):
    print("\n".join(lines[:60]))


def fingerprint(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def cmd_log_session(tutor, student, day, hm, minutes, platform):
    db = load()
    for s in db["sessions"]:
        if s["tutor"] == tutor and s["student"] == student and s["day"] == day and s["platform"] == platform:
            return out(["ALREADY LOGGED: %s %s %s (%s min, %s)" % (student, day, s["time"], s["minutes"], platform)])
    db["sessions"].append({"tutor": tutor, "student": student, "day": day, "time": hm,
                           "minutes": int(minutes), "platform": platform})
    save(db)
    # Real helper: submit the form once, then re-read the sessions table to confirm.
    ok = any(s["day"] == day and s["student"] == student for s in load()["sessions"])
    out(["LOGGED: %s %s %s, %s min, %s" % (student, day, hm, minutes, platform)] if ok else ["FAILED: not found after submit"])


def cmd_add_note(kind, pid, text):
    db = load()
    key = "%s/%s" % (kind, pid)
    notes = db["notes"].get(key, "")
    if text.strip() in notes.splitlines():
        return out(["ALREADY THERE"])
    db["notes"][key] = (notes + "\n" + text.strip()).strip()   # the form replaces the whole field: re-send it all
    save(db)
    out(["NOTE ADDED (%d lines)" % len(db["notes"][key].splitlines())])


def cmd_notes_dump(kind, pid):
    notes = load()["notes"].get("%s/%s" % (kind, pid), "")
    out(["%d lines | FINGERPRINT %s" % (len(notes.splitlines()), fingerprint(notes)), notes])


def cmd_replace_note(kind, pid, newfile, fp):
    db = load()
    key = "%s/%s" % (kind, pid)
    cur = db["notes"].get(key, "")
    if fingerprint(cur) != fp:
        return out(["FAILED: notes changed since notes-dump (fingerprint mismatch). Dump again."])
    with open(newfile, encoding="utf-8") as f:
        new = f.read().strip()
    if not new.startswith("SUMMARY (tidied"):
        return out(["FAILED: new notes must start with 'SUMMARY (tidied'"])
    with open(STATE + ".%s.bak" % fp, "w", encoding="utf-8") as f:
        f.write(cur)
    db["notes"][key] = new
    save(db)
    out(["NOTES REPLACED (old %d lines -> new %d lines)" % (len(cur.splitlines()), len(new.splitlines()))])


def main(a):
    cmds = {"log-session": (cmd_log_session, 6), "add-note": (cmd_add_note, 3),
            "notes-dump": (cmd_notes_dump, 2), "replace-note": (cmd_replace_note, 4)}
    if not a or a[0] not in cmds or len(a) - 1 != cmds[a[0]][1]:
        sys.exit(__doc__)
    cmds[a[0]][0](*a[1:])


if __name__ == "__main__":
    main(sys.argv[1:])
