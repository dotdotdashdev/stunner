---
on:
  schedule:
    - cron: "daily"
      timezone: "America/Los_Angeles"
  workflow_dispatch:

engine: copilot

permissions:
  contents: read
  issues: read
  pull-requests: read
  copilot-requests: write

network:
  allowed:
    - defaults
    - node

tools:
  edit:
  bash:
    - "npm:*"
    - "node:*"
    - "git status"
    - "git diff"
    - "git log"

safe-outputs:
  concurrency-group: "dependency-maintenance-${{ github.repository }}"

  github-app:
    client-id: ${{ vars.AUTOMATION_APP_CLIENT_ID }}
    private-key: ${{ secrets.AUTOMATION_APP_PRIVATE_KEY }}

  create-pull-request:
    title-prefix: "[deps] "
    labels: [agent-dependencies, dependencies]
    draft: false
    base-branch: main
    allowed-branches:
      - "agent/dependency-maintenance-*"
    github-token-for-extra-empty-commit: app
    protected-files:
      policy: fallback-to-issue
      exclude:
        - package.json
        - package-lock.json
        - npm-shrinkwrap.json

  create-issue:
    title-prefix: "[dependency-maintenance] "
    labels: [automation-failure, dependencies]
    deduplicate-by-title: true

  report-failure-as-issue:
    - agent_failure
    - timed_out
    - missing_safe_outputs
    - missing_tool
    - missing_data
    - code_push_failures
---

# Daily npm dependency maintenance

Work only in this repository.

## Hard constraints

- Never publish to npm.
- Never create or push a tag.
- Never create a GitHub Release.
- Never push directly to `main`.
- Never edit anything under `.github/workflows/`.
- Never modify this workflow or its compiled workflow.
- Never run `npm audit fix --force`.
- Never request or expose npm publishing credentials.
- Do not make unrelated refactors.
- Do not update dependencies merely because a newer version exists. An update
  must address a vulnerability, deprecation, or compatibility requirement
  caused by another required update.

## Procedure

1. Read `package.json`, the lockfile, `README.md`, `CONTRIBUTING.md`, and the
   existing CI workflows. Determine:
   - The supported Node versions.
   - The package manager and lockfile.
   - All lint, type-check, test, build, and packaging commands.
   - Whether the repository uses npm workspaces.

2. Install the current locked dependency tree with:

       npm ci

3. Audit the current dependencies.

   Run and capture:

       npm audit --json
       npm outdated --json

   A nonzero exit status from `npm audit` or `npm outdated` is a finding, not
   an execution failure.

   Enumerate every direct dependency and direct development dependency from
   `package.json`. For each package, find its currently resolved version in
   the lockfile and query:

       npm view "<package>@<resolved-version>" deprecated --json

   Also investigate deprecation warnings produced during installation.

4. Classify the result.

   Actionable findings include:
   - Known security vulnerabilities.
   - A directly used package version marked deprecated.
   - A deprecated transitive package that can be removed through a safe
     direct dependency update.
   - A compatibility update required to complete one of those remediations.

   If there are no actionable findings, call `noop` and summarize the audit.

5. Remediate findings using the smallest reasonable update.

   - Prefer updates within the existing dependency range.
   - Use a major update only when it is required to remove the vulnerability
     or deprecation.
   - Update source, configuration, types, and tests when required by changed
     dependency APIs.
   - Preserve existing behavior.
   - Do not suppress compiler, linter, or test failures merely to make the
     update pass.

6. Validate the remediation.

   Start from a clean dependency installation and run the repository's full
   validation suite. At minimum run:

       npm ci
       npm audit --audit-level=high
       npm run lint --if-present
       npm run typecheck --if-present
       npm run test --if-present
       npm run build --if-present
       npm pack --dry-run

7. If validation fails, attempt a focused compatibility fix and rerun the
   complete validation suite.

   If validation still fails:
   - Do not create a pull request.
   - Call `create_issue`.
   - Include the vulnerability or deprecation found.
   - Include the old and attempted dependency versions.
   - Include every code change attempted.
   - Include the exact failing commands and relevant error output.
   - Include a recommended manual next step.

8. After validation passes, inspect `git diff`.

   If no files changed, call `noop`.

   If files changed, increment the patch version everywhere it must stay in
   lockstep by running:

       node scripts/sync-version.mjs patch

   Do not bump the version any other way (for example `npm version`), and do
   not hand-edit version fields or the `STUNNER_VERSION` /
   `STUNNER_USD_VERSION` constants. This script is the single source of truth
   for the version bump: it updates the root `package.json`, every
   `packages/*/package.json`, the `STUNNER_VERSION` and `STUNNER_USD_VERSION`
   exports, every internal `@dotdotdash/*` peer/dev dependency reference, and
   the root `package-lock.json`.

   Confirm via `git diff` that all of the above files changed to the same new
   version and that no other version strings were left behind.

9. Rerun the complete validation suite after the version change.

   If this validation fails, call `create_issue` and do not create a pull
   request.

10. Call `create_pull_request` using a source branch named:

        agent/dependency-maintenance-YYYY-MM-DD

    The pull request body must include:
    - Previous and new software versions.
    - Each dependency changed and its old/new version.
    - The vulnerability or deprecation addressed.
    - Any compatibility code changes.
    - Audit results.
    - Every validation command and result.
    - Known risks and rollback instructions.