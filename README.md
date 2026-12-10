# master-bar

A Claude Code mod that adds one bar above the prompt box:

- **Rings** for how full the context window is (`ctx`) and how much of the 5-hour (`5h`) and 7-day (`7d`) usage limits you have used. Green under 50%, amber under 80%, red from 80%. A ring shows `—` until Claude Code has a reading (the usage limits only exist on a Claude subscription, after the first reply).
- **Prompt cache**: `cache warm 47m` with the minutes left before it expires, or `cache cold`. The expiry is Claude Code's own (`expiresAt`), moved by every request, so it follows the cache's real TTL.
- **Master prompt**: rewrites the draft in your prompt box into a stronger, more ambitious prompt and puts it back in the box for you to read before sending. **Undo** puts your original draft back. If you edit the draft while it is rewriting, your edits are kept and nothing is replaced.

The bar only reads Claude Code's own numbers (`$.session.usage()`, which sends nothing). The only model call is the one a press of Master prompt makes: your session's model (Opus if that name is refused), with your draft and the last few messages of the conversation as context.

## Using it

- Desktop app: click **Master prompt**.
- Terminal: click it (fullscreen mode), or press **Ctrl+X then M** at the prompt, or **Ctrl+X Tab** to focus the bar and **Enter** on the button.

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
