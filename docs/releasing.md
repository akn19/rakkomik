# Continuous integration and releases

## Workflows

| Workflow | Runs on | What it does |
|---|---|---|
| `ci.yml` | pushes to `main` and `*.*.*` branches, pull requests | lint, deprecated dependency check and web build once (on Linux) and the unit tests on Linux and Windows. A push then [publishes the web part](#web-part); a pull request gets a [git-cliff](https://git-cliff.org) preview of the changes since the last release in its job summary |
| `macos.yml` | the same as `ci.yml` | the unit tests on macOS, optional: neither the publishing of the web part nor a release waits for them (the runners of macOS are often not to be had for a quarter of an hour, and GitHub then cancels the job). A failure here is worth a look all the same: the tests of the configuration of macOS only run here |
| `security.yml` | pushes to `main` and `*.*.*` branches, pull requests, every Monday | CodeQL for the JavaScript and for the workflows, and a Trivy scan of the dependencies and of the files for secrets. The results are in the Security tab. Both leave out the connectors (`src/web/mjs/connectors`): for CodeQL that is set in `.github/codeql/codeql-config.yml`, for Trivy in `skip-dirs` of the workflow |
| `release.yml` | tags `vX.Y.Z`, by hand | waits for CI and Security of the tagged commit and stops unless they passed; the installers (the version is the tag) and their tests; only when all passed, release notes and the GitHub release with the installers; the installers of macOS, optional, added to the release when they are built; the version of the tag committed to the default branch; the AUR package when that is switched on |
| `build-app.yml` | `release.yml`, by hand | builds the installers of Windows and Linux for x86-64 and ARM64, of macOS for Apple Silicon (optional: its job may fail without failing the workflow; input `platforms`: `all`, `main` or `macos`) and the package of Arch Linux. Windows and the Debian packages are built on a runner of each architecture (`windows-latest` and `windows-11-arm`, `ubuntu-latest` and `ubuntu-24.04-arm`, `node build-app.js <target> --arch=<x64\|arm64>`), which runs the end-to-end tests on its own package (`pnpm run test:package`); the RPM packages hold the same application and are built for both architectures on one runner without them. The packages are uploaded as artifacts (only the `.deb`, `.rpm`, `.exe`, `.zip`, `.dmg` and `.pkg.tar.zst` files) |

A push builds the web part and nothing else: **installers are built for tags only** (or by hand from the Actions tab,
to try the packagers). Nothing runs twice. The checks that are the same on every system run once, and the web part is
built once, by `ci.yml`, and handed to the job that publishes it. A release does not check the code again: it waits
for the runs of `ci.yml` and `security.yml` that the push of the tagged commit started, and stops unless they passed.
Changes that only touch Markdown files or `docs/` start neither `ci.yml` nor `security.yml`, so such a commit cannot
be released. A newer push to a pull request cancels the older run; the run of a push to a branch is never cancelled
nor replaced by a later push (every commit has a concurrency group of its own), because a release waits for it. Every
job has a time limit (`timeout-minutes`), so a step that hangs fails within minutes instead of holding a runner for six
hours.

The jobs install pnpm 12 and Node.js 24 and the packages with the local action `.github/actions/setup-node-pnpm`, which
also keeps the download of Electron in the Actions cache (by system and lockfile); no minor version is pinned.

## Releases

A release is a tag `vX.Y.Z` (no suffix: the number becomes the AUR `pkgver`), and **the number of the tag is the
version of the application**: nobody edits the `version` of `package.json` or `src/app/package.json` for a release.
To release, push the commit to `main` and tag it (`git tag -m vX.Y.Z vX.Y.Z && git push origin main vX.Y.Z`): the
release waits for the checks of the commit.

The builds take the version from the tag. `scripts/set-version.js` writes it into both files of the checkout before
the installers and the Arch package are built (and the `PKGBUILD` of the Arch package does the same when it builds
from the tag), so the
installers carry it in their names and metadata and `app.asar` in its `package.json`. A run without a tag (a local
build, or a run from the Actions tab on a branch) carries the version that the files have.

`release.yml` then

1. checks the form of the tag, and waits for the latest runs of `ci.yml` and `security.yml` of the tagged commit
   (pushed to a branch, not only docs): it stops when one did not pass, or when CI did not run for the commit;
2. builds the installers from the tag (it calls `build-app.yml`: a runner of each architecture for Windows and for the
   Debian packages, one for the RPM packages, and the official Arch Linux image), and tries them: the end-to-end tests
   run on the packages, on Windows the installer installs, updates and starts the application, and the Debian and the
   RPM package are installed, upgraded and removed (`scripts/test-linux-package.sh`, the RPM in a container of Fedora). The installers of macOS are built at the same time on their own, and the release does not wait for them: when they are
   built they are added to the release (job "macOS installers (optional)"), otherwise the run says so and a run by hand
   with the tag and the platforms `macos` adds them later (it builds only those);
3. only when all of them succeeded, writes the release notes with git-cliff from the conventional commit messages
   since the previous `v` tag (`cliff.toml`; groups: features, bug fixes, performance, refactoring, documentation,
   build/CI/tests, maintenance; commits that are not conventional are left out), and creates the GitHub release with
   those notes and the installers (or updates it), as the latest release when its tag is the newest `vX.Y.Z` tag (a new
   tag is; publishing an older tag again leaves the latest release as it is), which the rolling `web-<channel>`
   releases of the web part must not take over: `.exe` and `.zip` for Windows and `.deb` and `.rpm` for Linux, each for
   x86-64 and ARM64, `windows-update.json` (signed with the key of the web part by `scripts/windows-update.js`), from which
   the applications that are installed on Windows [update themselves](architecture.md#updates-of-the-application-on-windows),
   a `.dmg` for macOS on Apple Silicon (when it was built), and one `.pkg.tar.zst` for Arch Linux (the same package for every architecture, it runs
   on the `electron` package of the system). A failed check or installer leaves no release behind (but macOS, which is
   optional);
4. publishes [the AUR package](#aur-package) `rakkomik-bin`, when that is switched on and the release is the latest one;
5. when the release is made, commits the version of the tag to the two files on the default branch
   (`chore(release): set the version to X.Y.Z`, by `github-actions[bot]`), so that they say which release was the last.
   It does nothing when the tag is not in the history of the default branch, or when its number is not greater than
   the version the files have, so publishing an old tag again never takes them back. A push with the token of the
   workflow starts no workflow, so `ci.yml` does not run on that commit, and git-cliff leaves it out of the notes.

The installers carry the web part and do not depend on the [web part release](#web-part), so a release is complete
without it. They carry the version of the tag in their names and metadata.

The commit of step 5 needs a default branch that accepts a push of the workflow: with a rule that requires a pull
request, allow `github-actions` to bypass it, or the step fails after the release is complete and the files get the
version by hand (`node scripts/set-version.js --if-newer vX.Y.Z`).

Start the workflow by hand with an existing tag to publish it again: the platforms `all` build the installers again and
replace the assets, `macos` only adds the installers of macOS to the release. Preview the notes locally with
`git cliff --unreleased` (what the next release will contain) or `git cliff --latest` (the newest tag); install
git-cliff from your distribution or run `pnpm dlx git-cliff`.

## Web part

The job `publish-web` of `ci.yml` runs `node deploy-web.js` on every push to `main` or to a `*.*.*` branch, once the
checks have passed. It publishes the `build/web` that the job `check` built (`pnpm run deploy:web` builds the web part
and publishes it from a checkout):

- the **channel** is the branch name (slashes become `-`); `CHANNEL=<name>` sets it for a manual run;
- `build/web` is zipped as `<TIMESTAMP>.zip`, the archive is signed with the private key and the meta file `latest`
  is written (`<archive>?signature=<signature>`);
- both files are uploaded to the rolling GitHub release `web-<channel>` (created on first use), so
  `https://github.com/<owner>/<repo>/releases/download/web-<channel>/latest` always names the newest archive. That
  URL is the default update URL of the application (`main` channel);
- then the archives of the earlier deployments are deleted from the release, so that only the newest one is left next
  to `latest`. The meta file decides what stays: it is read after the upload, and when it cannot be read, or names an
  archive that is not in the release, nothing is deleted. A failed clean-up is a warning in the log of the job, not a
  failure: the next deployment removes what is left. An application that read `latest` just before a deployment and
  asks for the archive just after it finds none, and updates at its next start.

The private key must belong to the public key in `src/app/Configuration.js`; an archive that does not verify is
rejected by the application.

### Signing key

The application extracts an archive only when its signature verifies against the public key in
`src/app/Configuration.js`. Whoever holds the private key can publish code to every application that updates its web
part, so the private key never goes into the repository, not even encrypted (git ignores `*.pem`, which is a safety
net and not a place to keep it). It lives in the secrets of the repository (see [secrets](#secrets)) and in a safe
place of its own: without it no update can be signed. The public key is public by design.

Create the pair outside of the working tree; the first command asks for the passphrase:

```sh
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -aes-256-cbc -out ~/rakkomik-update-key.pem
openssl pkey -in ~/rakkomik-update-key.pem -pubout
```

Put the output of the second command into `publicKey` in `src/app/Configuration.js` and update the fingerprint that
`Configuration.test.js` pins on purpose. Put the contents of the `.pem` file and its passphrase into the secrets
`RAKKOMIK_PRIVATE_KEY` and `RAKKOMIK_PASSPHRASE`. An application trusts the key it was built with: after a replacement,
applications built before it reject the archives with the new signature until they are replaced by another way.

## AUR package

The [AUR](https://aur.archlinux.org) has the package prebuilt as
[`rakkomik-bin`](https://aur.archlinux.org/packages/rakkomik-bin). The job `aur` of `release.yml` publishes it when the
repository variable `PUBLISH_AUR` is `true` (Settings, Secrets and variables, Actions, Variables) and the secret
`AUR_SSH_PRIVATE_KEY` is set. Every release also has the Arch package attached as a `.pkg.tar.zst` (`sudo pacman -U`).
The AUR package `rakkomik`, which built the release from source, is not published any more.

`packaging/aur-bin/PKGBUILD` is the AUR package. It downloads `rakkomik-<version>-1-any.pkg.tar.zst` of the release
and installs its files (`usr`) as they are, without the metadata of pacman, so it has no build dependencies. It
`provides` and `conflicts` with `rakkomik`, the name of the package it repacks.

`packaging/arch` holds the Arch package that the job `arch` of `build-app.yml` builds (through
`scripts/build-arch.sh`) and every release has attached:

- `PKGBUILD` builds from the git tag (`git+https://github.com/akn19/rakkomik.git#tag=v$pkgver`) and the package is
  self-contained: `app.asar` (the shell `src/app`, packed by `scripts/pack-app.js` like the installers pack it) and the
  web part (`build/web`, built from the same tag) are installed in `/usr/lib/rakkomik`, next to the icons and the
  desktop entry. The build needs network access (pnpm).
- `rakkomik.sh` is the launcher (`/usr/bin/rakkomik`); it starts the system Electron with `app.asar`. The application
  finds the `web` folder next to it and copies it into its cache directory when the cache is empty (see
  [architecture](architecture.md#delivery-and-updates-of-the-web-part)), so the first start works without the web
  part release. The updates of the web part come from that release, like for the installers.
- The package runs on the system `electron` package and so follows Arch's Electron releases; no Electron version is
  pinned. Keep the application compatible with the current Electron.
- `rakkomik.desktop` is the desktop entry.
- Three environment variables serve local builds and leave the release alone: `RAKKOMIK_SOURCE` replaces the git
  source, `RAKKOMIK_BRANCH` the branch name that the About dialog shows (`v$pkgver` otherwise) and
  `RAKKOMIK_PNPM_STORE` the store of pnpm.

Once the installers are attached, `release.yml` sets `pkgver` of `packaging/aur-bin/PKGBUILD` from the tag, lets the
deploy action fill in the checksum of the download (`updpkgsums`), build the package once in a clean Arch container
(`makepkg --syncdeps`) and push the `PKGBUILD` and the generated `.SRCINFO` to
`ssh://aur@aur.archlinux.org/rakkomik-bin.git`. The first push creates the package when the name is free. The job
takes the `PKGBUILD` of the workflow's commit and not of the tag, so a release from before `packaging/aur-bin` is
published by running the workflow by hand from the default branch with that tag. The job only runs for the latest
release (the newest `vX.Y.Z` tag), so publishing an older tag again never takes the AUR package back.

**Build the package locally** with `pnpm run build:arch`, see [development](development.md#building-the-arch-package).
It runs this `PKGBUILD` on a copy of the working tree. Check the result with `namcap build/rakkomik-*.pkg.tar.zst`:
"Dependency included, but may not be needed ('electron')" is the only warning to expect.

## Secrets

Repository settings, _Secrets and variables_, _Actions_:

| Secret | Used by | Content |
|---|---|---|
| `RAKKOMIK_PRIVATE_KEY` | `ci.yml` (job `publish-web`) | PEM private key that signs the web part |
| `RAKKOMIK_PASSPHRASE` | `ci.yml` (job `publish-web`) | passphrase of that key |
| `AUR_SSH_PRIVATE_KEY` | `release.yml` (job `aur`) | private SSH key whose public half is added to the AUR account |

The repository variable `PUBLISH_AUR` (`true`) switches the job `aur` on; it is off while the variable is not set.

`GITHUB_TOKEN` is provided by the runner. The actions of GitHub are used with the newest major version (`@v7`, `@v8`,
...). The others are pinned to the commit of a release, with its version in a comment (`@<commit> # vX.Y.Z`):
`pnpm/action-setup` (in `.github/actions/setup-node-pnpm`), `orhun/git-cliff-action`, `aquasecurity/trivy-action` (no
tag for a major version, its releases are immutable) and `KSXGitHub/github-actions-deploy-aur`, which receives the AUR
key. The checkouts keep no credentials (`persist-credentials: false`), except the one of the job that commits the
version.

## When a release fails

- _"…" is not the tag of a release_ (`scripts/set-version.js`): the tag has a suffix or is not of the form `vX.Y.Z`;
  release the next number instead.
- _the step that commits the version fails with a rejected push_: the default branch does not accept pushes of the
  workflow (see above), or it moved in the very moment; run the workflow again by hand with the tag, or set the
  version of the files yourself.
- _AUR job fails in `updpkgsums` or `makepkg`_: the release has no `rakkomik-<version>-1-any.pkg.tar.zst` (the job
  `archlinux` failed, or the installers were not attached), or its package does not install; reproduce the package
  with `pnpm run build:arch`. The log of the action shows the build output.
- _AUR push is rejected_: the key is not registered in the AUR account, or the package belongs to another account.
- _an installer job fails_: the log shows the packager; re-run the failed job, and _Attach the installers_ runs once
  all platforms succeeded. Reproduce a package locally with `pnpm run build:win`, `pnpm run build:mac` or
  `pnpm run build:app`, see [development](development.md#building-the-installers).
