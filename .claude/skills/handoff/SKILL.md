---
name: handoff
description: Rewrite HANDOFF.md with a short, verified checkpoint of the current BOG Studio state from Git evidence. Use at a milestone, before pausing or archiving a session, before switching agents, or when the user asks for a handoff. Never commits.
---

# Handoff

Write a factual checkpoint so the next session can continue without reading this conversation.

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

## 2. Rewrite HANDOFF.md

Keep the existing section order and replace stale content:

1. **Current state:** date, branch, HEAD, unpushed commits, `main`, tags, version, uncommitted entries.
2. **Verified:** commands with exit codes, from this session or a named earlier date.
3. **Not verified:** authenticated Magento, live Notion, anything else not run.
4. **Decisions** and **Open decisions** (change these only when the user decided).
5. **Next actions:** at most three bounded steps, each with its role and what needs approval.

## Rules

- English, facts only, about 100 lines at most. Mark claims not checked this session as "reported"
  with their date.
- No dated snapshot files; delete sections that are no longer true (Git keeps history).
- Never include credentials, tokens, Magento admin URLs or customer data.
- Do not commit or push. Tell the user the handoff is written and what changed.
