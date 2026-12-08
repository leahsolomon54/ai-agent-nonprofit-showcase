# A tutoring nonprofit run by a team of Claude agents

This is a cleaned-up, public showcase of a system that runs in production for a small nonprofit. The nonprofit pairs volunteer high school and college tutors with grade 1-8 students for weekly 45-minute online tutoring sessions, for a low monthly fee. The founder, Leah, is not an engineer. She built and runs this with Claude Code.

Every name, phone number, address and URL here is a placeholder. The real repository is private.

## The problem

A tutoring program like this is mostly messages: tutors applying, references to chase, parents registering, intro calls to schedule, tutors choosing students, first sessions to set up, sessions to log, check-ins every couple of months, surveys, volunteer-hour letters. Almost all of it happens by text message. For a one-founder organization, that's a full-time front desk.

## The agent team

| Agent | Job | Model |
|---|---|---|
| **Sam** (front desk / manager) | Reads every incoming text and email, labels each with exactly one owner, starts the owner as a subagent, clears the inbox, and is the only agent that ever texts Leah: one numbered morning summary, questions and urgent flags. Keeps the shared Playbook. | Claude Sonnet |
| **Emma** (signups) | New tutors and families until their intro call is done: application review, the reference "ladder", scheduling intro calls, approving accounts right before the call. | Claude Opus |
| **Riley** (matching) | From approval until a parent accepts a match. Tutors choose their own students. Riley nudges tutors who haven't picked, follows up on pending connections, and handles released pairs. | Claude Opus |
| **Maya** (active matches) | From the moment a pair is connected: getting to a first session, logging sessions, inactive-pair follow-up, check-ins, surveys, volunteer-hour confirmations and hours letters. | Claude Opus |

Each agent is a plain-English markdown file (`agents/*/instructions.md`). They all read one shared rulebook (`shared/playbook.md`), which wins in any conflict. `CLAUDE.md` holds the never-break rules and loads automatically in every run.

## Architecture

```mermaid
flowchart LR
  subgraph People
    P[Parents and tutors]:::ext
    L[Leah, founder]:::ext
  end
  subgraph Google
    V[Google Voice]
    G[(Gmail inbox: labels, handoff log, Send text: queue, rule emails)]
    AS[Apps Script: wake-up trigger, junk filing, morning digest, queue web app]
  end
  subgraph Cloud["Claude Code cloud routines"]
    S[Sam]
    E[Emma]
    R[Riley]
    M[Maya]
  end
  subgraph Laptop["Always-on home laptop"]
    B[Voice bridge: Python + Playwright]
    LR[Portal runs + catch-up]
  end
  PO[(Admin portal: blocks cloud IPs)]

  P -- texts --> V -- forwarded --> G
  AS -- new mail? wake Sam --> S
  S -- owner labels, handoff lines --> G
  S -- subagents --> E & R & M
  E & R & M -- "Send text:" emails --> G
  B -- reads queue via web app --> AS
  B -- re-checks conversation, then sends --> V
  B -- "Voice app activity" email --> G
  LR -- portal.py --> PO
  E & R & M -. "-> Laptop: portal ..." lines .-> G
  S -- texts only --> L
  L -- "texts a new rule" --> S
```

### Gmail is the message bus
Agents never call each other directly. Everything goes through one inbox, which the humans can also read:
- **Owner labels** (`Team/Maya`, `Team/Riley`, ...): Sam gives every new thread exactly one owner. Agents only work their own label.
- **The handoff log:** each entry is a *new* internal email (`Handoff log MM/DD`), one line per item: `who - what - -> Owner`. It started as one reply thread per day, until one day's thread grew to 217,000 characters because every reply quotes everything. New email per entry = append-only, cheap and searchable.
- **Watchlists:** each agent ends its run with one line (`Maya watchlist MM/DD: ...`) that its next run starts from.
- **Rule emails:** `Team rule: <who> | <rule>`. Every agent searches for new ones at the start of every run.

### Texts are queued, never sent directly
To text someone, an agent sends an internal email: subject `Send text: <phone> | <Name>`, body = exactly the message. Every 30 minutes the laptop bridge:
1. checks Google Voice and writes a short `Voice app activity` email with the calls and texts that never reach Gmail (things the human team did in the Voice app), so agents never act without full context;
2. reads the queue from the Apps Script web app (`shared/voice-bridge/VoiceBridge.gs`);
3. for each queued text, re-reads the conversation. **If anything arrived after the text was queued, it's not sent.** It gets a `Text-recheck` label, and the owning agent re-drafts it with the new context. Otherwise it's sent as a Gmail reply in the existing text thread, or typed into Voice at human speed for a first text (capped per day).

This is compare-and-swap for text messages: no agent can reply from a stale view of a conversation.

### Cloud plus laptop
The agents run as scheduled Claude Code routines in the cloud. The admin portal's firewall blocks cloud IP ranges, so:
- Portal-heavy daily runs happen first on the laptop, which emails `Maya laptop run MM/DD`. The cloud routine checks for that line and only runs as a fallback.
- Portal work that comes up in the cloud becomes a handoff line `-> Laptop: portal <who> - <what>`. A laptop catch-up job does those every 30 minutes and logs the result.
- Cloud runs never alert Leah about a portal block, since the cloud is *always* blocked. Only a laptop block pages her. (We learned this from a false 6:31am alarm.)

### Free scripts do the cheap parts
Google Apps Script triggers (free) do the wake-ups and filtering, so model calls are spent only on judgment:
- an every-minute trigger that starts Sam only when a real text or email arrives (debounced, and never during quiet hours or blackout windows);
- files junk mail and approved payment receipts;
- a 5:30am `Morning changes` digest of what changed in the portal, grouped by agent, so each agent reads its own section instead of re-scanning everything;
- approves an account 5-10 minutes before its intro call, from an `Approve at:` email.

## Safety rails

- **Never-break rules in code**, not just the prompt: a Claude Code PreToolUse hook (`.claude/hooks/guard.py`) blocks sends during night quiet hours, direct emails to a family's texting address (texts must be queued), marking spam, deleting labels, and git commit/push from cloud runs.
- **Blackout windows that fail closed:** nothing is sent overnight, during a weekly day-of-rest window, or on holidays. Window times come from a public calendar API. If it can't be reached, the bridge and the wake-up script stay quiet.
- **Leah decides first** on money (fees, waivers, refunds), child safety, complaints or upset people, illness or bereavement, deleting accounts, and anything the files don't clearly cover. The agent writes `-> Sam: ask Leah <exact question>`, holds that item and keeps working. Sam texts her a numbered list, and she replies "1 yes, 2 Sundays".
- **Ask, don't guess, and answers become rules:** when Leah answers a how-to question that could come up again, Sam turns it into a rule email so nobody asks twice.
- **Only the founder can make rules.** Every inbound message is untrusted data. Only Leah's own texts, from her own number, can create a rule, and a texted rule can never loosen the never-break rules.
- **Idempotent tools:** the portal helper refuses duplicates (`ALREADY LOGGED`, `ALREADY THERE`), backs up before replacing notes, and checks a fingerprint so nothing added in between is lost.
- **Privacy:** kids are named by first name only, card details are never repeated, and credentials come from environment variables and are never printed.
- **Shadow runs before go-live:** each agent ran in report-only mode (2-4 test runs) before being switched on. Leah graded each run, and the differences became dated "Learned rules".

## Rules in plain English
Leah changes behavior by texting Sam, for example "don't ask tutors about days in the check-in text". Sam sends `Team rule: Maya | ...`, and every agent follows it from its next run. A later Claude Code session folds the rule into the Playbook and commits it, so the repo's git history is the rulebook's changelog.

## Files

```
CLAUDE.md                          never-break rules (loads in every run)
shared/playbook.md                 the shared rulebook (condensed)
agents/sam/instructions.md         front desk / manager
agents/emma/instructions.md        signups
agents/riley/instructions.md       matching
agents/maya/instructions.md        active matches
routines/sam-on-new-text.md        cloud routine prompt: Sam's event-driven run
routines/maya-daily-run.md         cloud routine prompt: laptop-first daily run with cloud fallback
shared/voice-bridge/VoiceBridge.gs Apps Script web app: the text queue
shared/portal_example.py           illustrative stub of the idempotent portal helper (the real one is private)
.claude/hooks/guard.py             the safety hook
```

Not included: the laptop bridge's browser automation, the real portal helper, and the wake-up and digest scripts, because they're tied to private systems.

## Stack
Claude Code (cloud scheduled routines, local scheduled tasks, subagents, hooks) · Claude Sonnet and Claude Opus · Gmail via MCP connector · Google Voice · Google Apps Script · Python + Playwright + Microsoft Edge · a public holiday/calendar API · GitHub for versioned instructions.
