# master-bar

A Claude Code mod that adds one bar above the prompt box:

- **Rings** for how full the context window is (`ctx`) and how much of the 5-hour (`5h`) and 7-day (`7d`) usage limits you have used. Green under 50%, amber under 80%, red from 80%. A ring shows `—` until Claude Code has a reading (the usage limits only exist on a Claude subscription, after the first reply).
- **Prompt cache**: `cache warm 47m` with the minutes left before it expires, or `cache cold`. The expiry is Claude Code's own (`expiresAt`), moved by every request, so it follows the cache's real TTL.
- **Master prompt**: rewrites the draft in your prompt box into a stronger, more ambitious prompt and puts it back in the box for you to read before sending. **Undo** puts your original draft back. If you edit the draft while it is rewriting, your edits are kept and nothing is replaced.

- **Council**: the [LLM Council](https://github.com/karpathy/llm-council) idea applied to your draft. Three stages: Opus, Sonnet and Haiku each rewrite the draft on their own; each then reviews and ranks the rewrites, anonymized as Candidate A, B, C so nobody can favour its own; finally a chairman (your session's model, Opus if that name is refused) reads the rewrites, the reviews and the combined ranking and writes the final prompt into the box. The bar shows the ranking (e.g. `council: sonnet 1.3 › opus 1.7 › haiku 3.0`) and **Undo** puts your draft back. A member that fails is left out; if the chairman fails, the best-ranked rewrite goes in instead. It costs about 7 model calls, against 1 for Master prompt.

The bar only reads Claude Code's own numbers (`$.session.usage()`, which sends nothing). The only model calls are the ones a press of Master prompt or Council makes, with your draft and the last few messages of the conversation as context.

## Using it

- Desktop app: click **Master prompt** or **Council**.
- Terminal: click them (fullscreen mode), or press **Ctrl+X then M** (Master prompt) or **Ctrl+X then C** (Council) at the prompt, or **Ctrl+X Tab** to focus the bar and **Enter** on a button.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install master-bar --marketplace floreanalexandru54-sketch/Bar
```

Answer `y` to add the marketplace, then pick a scope (user installs it for every session).

From a shell:

```
claude plugin install master-bar --marketplace floreanalexandru54-sketch/Bar
```

In the Desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `floreanalexandru54-sketch/Bar`, then Add plugin.

This repository is private: installing needs read access to it on GitHub and a git credential for github.com on the computer (an SSH key, or `gh auth login` then `gh auth setup-git`).

## The LLM Council web app

[`llm-council/`](llm-council/) holds a copy of [karpathy/llm-council](https://github.com/karpathy/llm-council) (upstream commit `92e1fcc`, 22 Nov 2025), unchanged: a local web app (FastAPI + React) that sends a question to several LLMs through OpenRouter, has them rank each other's answers anonymously, and has a chairman model write the final answer. It is separate from the mod and runs on its own:

```
cd llm-council
echo "OPENROUTER_API_KEY=sk-or-v1-..." > .env   # never commit this file; .gitignore covers it
uv sync
(cd frontend && npm install)
./start.sh                                      # then open http://localhost:5173
```

Change the council's models in `llm-council/backend/config.py`. Upstream has no license file, so the code stays its author's; it is kept here for personal use, as the upstream README invites.
