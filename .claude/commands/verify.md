---
description: Which checks to run before a commit
---
Run `make check-changed` and read its own exit code. It formats, lints and runs the tests of
what you changed.

- If another agent is using the database, do not reset it. Say so and wait.
- Report each check that failed or did not run, with its output. A partial pass is not a pass.
- Do not change a test to make it pass.
