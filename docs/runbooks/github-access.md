# GitHub access: what holds a merge and a push

Three things hold what a local Claude session can write to this repository:

- **The `develop` ruleset** (ruleset 21929055) requires a pull request on
  `develop`. GitHub enforces it on the server, for every client.
- **A restricted token for `gh`**, set as `GH_TOKEN` in each local session. It has no
  Contents write, so it cannot merge a pull request, write a branch or a file,
  or create a ref.
- **`.githooks/pre-push`** refuses a push to `develop` or `main` from this
  checkout, and a delete of either always. `main` is promoted only with
  `TYRE_PROMOTE=1`, from the owner's own terminal.

The rulesets and the owner's production approval hold on GitHub's side. The token
and the hook are there to stop a mistake in a session.

A cloud session is held differently: see The cloud close-out needs no token.

`make guard-check` reads each of them and prints one line per row: `OK`;
`FAIL`, with what installs the missing control; or `UNCHECKED` when GitHub gave
the row no answer, with a re-run first and the section to read if it repeats.
`make guard-check CLOUD=1`, the cloud close-out's check, reads rows 1 to 3 only.
`make check` and `make pipeline` run `make hooks-install`, which installs
the push hook (guard-check row 1). Every step below runs in the owner's own
terminal, never in a Claude session, unless its check says "in a Claude
session".

## 1. The ruleset

In the repository's Settings, Rules, Rulesets, open "Protect develop from
deletion" and add the rule "Require a pull request before merging" with 0
required approvals. The bypass list stays empty and the target stays
`refs/heads/develop`. The owner still merges with the rebase or squash button.

Then add "Require status checks to pass" with the one check `CI result`, its
source set to GitHub Actions, so a status of that name posted by any other
token does not count. It passes when every CI job passed, or was skipped
because the pull request changes only documents (`scripts/ci-changes.sh`), so a
close-out does not wait for the slow jobs. Add no other check: a skipped job
counts as passed to GitHub, and only `CI result` judges whether a skip was
allowed.

Check: `make guard-check`, row 3, for the pull request rule. It does not read
the required check: open a pull request and see `CI result` listed as
required.

## 2. Git's own credential

Git must sign in by Git Credential Manager here, not by the `gh` helper, or a
push would run on the stored `gh` login. Two local settings move this
repository off it:

```bash
git config --local credential.https://github.com.helper ""
git config --local --add credential.https://github.com.helper manager
```

The empty value resets the helper list, which also keeps a global `store`
helper from saving GitHub's credential in plaintext. Then sign in once, with a
push that writes nothing:

```bash
git push --dry-run origin HEAD:refs/heads/tyre-473-sign-in
```

Git Credential Manager opens the browser.

Check: `git config --get-all credential.https://github.com.helper` ends in
`manager`, and then the dry-run push exits 0. The dry run alone proves
nothing, since it passes on the `gh` helper too. `make guard-check` row 6 fails
when the list ends in the `gh` helper; otherwise it makes the dry run. It does
not look for `manager`, so read the list yourself.

## 3. The local token

Create a fine-grained token named `tyre-claude-local`: repository access only
`Rourke9001/TyrePlatform`; Contents read; Pull requests, Issues and Actions
read and write; Metadata read (GitHub adds it); expiry one year. With Contents read it can neither
merge a pull request nor take one out of draft: the owner presses both buttons.

Put it in `.claude/settings.local.json`, beside any keys the file already has:

```json
{ "env": { "GH_TOKEN": "<token>" } }
```

Do this after step 2, never before. A running session reloads its settings, so
the other order would send every push on the token and break them at once. The
file is ignored by git (`.gitignore`); never commit it, and never paste the
token into a chat, a ticket or a log.

A linked worktree whose sessions have `gh` refused gets the same `env` block in
its own `.claude/settings.local.json`.

Check, in a Claude session: `make guard-check` prints six `OK` lines.

## 4. The cloud close-out needs no token

The cloud uses no token: the routine's environment sets no `GH_TOKEN`. GitHub sees a credential of
the cloud's own, which acts as the owner's user. So `make guard-check CLOUD=1` reads rows 1 to 3
only, and the `gh` hook passes when `CLAUDE_CODE_REMOTE` is `true`.

What holds a cloud session:

| A cloud session tries | What answers |
| --- | --- |
| A push to `develop` | GitHub refuses: ruleset 21929055 requires a pull request, and the cloud's login cannot bypass it (row 3, read in the cloud) |
| A REST ref write, a branch delete, a push of a tag | The cloud's proxy refuses |
| A merge of an open pull request | Only the owner merges. Production waits for the owner's approval |
| A fast-forward of `main` | `.githooks/pre-push`, which cloud mode installs, refuses without `TYRE_PROMOTE=1`; a production deploy waits for the owner's approval |

Check: in a cloud session on this repository, `gh api user --jq .login` prints
the owner's login, which shows the `gh` hook let `gh` through with no token;
and the next cloud close-out posts its usual report on the merged pull request.
If `make guard-check CLOUD=1` exits non-zero, that report is the check's output
instead, or, when `gh` is refused, you get a push notification and no report
(`.claude/commands/close-out.md`, cloud mode).

Set and check a routine's trigger filters on its claude.ai page, never
through the API. Never add a second trigger to correct the first: the API
cannot delete one, and both fire. Run now starts on `main`, so test a routine
with a real merge into `develop`.

A routine keeps its own list of connectors. When a connector is renamed or added
again, update each routine's list too. If a close-out cannot reach Jira, look
there first.

## 5. Remove the plaintext credentials

Remove the `github.com` lines from `~/.git-credentials` and revoke those tokens
on GitHub. The check counts and never prints:

- Git Bash: `grep -c 'github\.com' ~/.git-credentials`
- PowerShell: `(Select-String -Path ~/.git-credentials -Pattern 'github\.com').Count`

Each should say 0.

## 6. When a token expires or leaks

Revoke it, create its replacement with the same permissions, and put it in place
as The local token says.
An expired token answers 401, which `make guard-check` reads as a failure, so
expiry stops the pipeline at its first check, and a close-out run by hand gets
the same 401 from `gh`; it never fails open.

## The hooks in a Claude session

Four hooks in `.claude/hooks/` refuse a command or an edit instead of warning after it:

- `gate-not-piped.sh` refuses a gate piped into anything, because the exit code would be the
  pipe's.
- `migration-immutable.sh` refuses an edit to a migration already on `origin/develop`.
- `gh-token-required.sh` refuses `gh` in a local session without the restricted token. In a
  cloud session GitHub sees the cloud's own login, whatever the token is.
- `visual-gate.sh` refuses to open a pull request that is not a draft, and to take one out of
  draft while a screen change has not been looked at (`docs/how-work-runs.md`, Visual check).

They need `jq` on `PATH`.
