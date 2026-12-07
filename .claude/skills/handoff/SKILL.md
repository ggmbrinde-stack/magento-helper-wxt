---
name: handoff
description: Write a short, verified checkpoint from Git evidence. Plain /handoff rewrites HANDOFF.md with the project state (Command Center). "/handoff role" writes this session's own role handoff to coordination/handoffs/ before the session is renewed. Use at a milestone, before pausing, archiving or renewing a session, or when the user asks. Never commits.
---

# Handoff

Write a factual checkpoint so the next session can continue without reading this conversation.
A handoff is still a summary: only what was checked goes under "Verified".

## 1. Collect evidence (do not rely on memory)

```bash
git branch --show-current
git rev-parse --short HEAD
git rev-parse --short origin/experimental origin/main
git status --short | wc -l
git status --short | cut -c1-2 | sort | uniq -c
git log --oneline origin/experimental..HEAD
git for-each-ref refs/tags --sort=-v:refname --count=5 --format='%(refname:short)'
node -p "require('./package.json').version"
```

Add the exit codes and Node version of any checks run in this session (Node 22 only counts).

## 2a. Project handoff: rewrite HANDOFF.md (Command Center only)

Keep the existing section order and replace stale content:

1. **Current state:** date, branch, HEAD, unpushed commits, `main`, tags, version, uncommitted entries.
2. **Verified:** commands with exit codes, from this session or a named earlier date.
3. **Not verified:** authenticated Magento, live Notion, anything else not run.
4. **Decisions** and **Open decisions** (change these only when the user decided).
5. **Next actions:** at most three bounded steps, each with its role and what needs approval.

## 2b. Role handoff: "/handoff role" (any role, before renewal)

Write `coordination/handoffs/<role>.md` (the folder is ignored by Git; create it if missing; one
file per role, overwritten each time). About 60 lines at most, in this order:

1. **Role and date**, branch and HEAD.
2. **Task in hand:** the brief's goal and done-when, and how far it is.
3. **Verified:** what you checked, each with its command and exit code or the file and line.
4. **Not verified:** what you believe but did not check. Say so plainly.
5. **Decisions:** what the user or the Command Center decided, with the date.
6. **Wrong turns:** things you tried that failed or were wrong, so the next session does not
   repeat them. One line each.
7. **Next action:** one step, and what needs approval.

Then tell the user: the handoff is written, where it is, and that they should read it before the
session is archived and a fresh one starts with the same name, model and effort.

## Rules

- English, facts only. Mark claims not checked this session as "reported" with their date.
- No dated snapshot files; delete sections that are no longer true (Git keeps history).
- Never include credentials, tokens, Magento admin URLs or customer data.
- Do not commit or push. Tell the user the handoff is written and what changed.
