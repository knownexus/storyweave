# Keeping stories up to date

## Once per story

In the story repository, enable GitHub Actions and select **Settings → Actions →
General → Workflow permissions → Allow GitHub Actions to create and approve pull
requests**. The workflow only opens PRs. It never approves or merges them.
Organization policy can restrict this setting. No personal token is needed.

**Actions → Update Storyweave → Run workflow** checks immediately on the default
branch. It also runs daily at 05:23 UTC. Each story looks for the newest published
stable release of the public `knownexus/storyweave` repository. The framework
repository skips this job. GitHub can disable schedules on inactive public repos.

Review each PR before merging. Check the release notes for manual configuration
changes. A PR opened by the Actions token may not trigger CI. After reviewing the
code, run these checks on its branch with Python 3.12, PyYAML and Node 22+:

```sh
python3 scripts/validate_storyweave.py
python3 -m unittest discover -s control/tools
python3 -m unittest discover -s tests
npm --prefix server test
python3 scripts/build_hosts.py --host all
```

Rebuild and redeploy any hosted copies separately. Closing a PR skips that
version. Reopen it to reconsider. If several versions are pending, review the
newest and close superseded PRs.

## What changes

Only `control/tools/`, `hosts/`, `schemas/`, `scripts/`, `server/`, `skills/`,
`tests/` and the version lock are managed. Updates can add, replace or remove
framework files. Your canons, chapters, checkpoints, transcripts, reference
material, story.yaml, config, branch registry, templates and workflows stay
local to the story. Review workflow changes separately.

The updater compares the installed file hashes and modes with the release and
the story. If a changed upstream file conflicts with a local customization,
the job stops before staging any files. Save your customization, reconcile
the listed paths with the old or new release, then retry. Never regenerate
the lock in a story to suppress conflicts.

To update manually, use a clean branch in the story repository and substitute
the published version for the example tag. Review the staged diff and commit it.

```sh
tag=v0.2.0
git fetch --no-tags https://github.com/knownexus/storyweave.git "refs/tags/$tag:refs/tags/$tag"
python3 scripts/update_framework.py "$tag"
git diff --cached --stat
```

Older stories need a one-time migration. Copy the workflow, updater and lock
from the same trusted framework release. Compare all managed directories
against that release and reconcile differences before committing the baseline.
GitHub does not propagate new files to previously generated repositories.

## Publishing from the framework repository

The initial baseline is `v0.1.0`. Stage all intended framework files first.
Choose an increasing stable version and run the following from the root:

```sh
python3 scripts/update_framework.py --record v0.1.0
git add storyweave.lock.json
git diff --cached --stat
```

Commit and merge the reviewed changes, then publish a GitHub Release with
that exact tag on the matching commit. A tag alone does not trigger updates.
Keep the lock synchronized on the template default branch when changing
managed files so new stories have an accurate baseline. Never reuse a
published version. A mismatched release lock stops the update.
