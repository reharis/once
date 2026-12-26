# Release the SDKs

Each SDK has its own version, changelog and tag. A release of one SDK does
not change the other.

| SDK | Published as | Tag |
| --- | --- | --- |
| TypeScript | `@reharis/once-sdk` on npm | `sdks/typescript/v0.1.0` |
| Go | `github.com/reharis/once/sdks/go` | `sdks/go/v0.1.0` |

Go requires this tag format for a module in a subdirectory. The specs have
their own tags, such as `spec-v1`. The servers and the web app have no
releases. They deploy from `main`.

## Versions

SDK versions follow semantic versioning. They are not the protocol version.
Before 1.0.0, a minor version can break the SDK's API. A patch version cannot.
For a prerelease, use a version such as `0.2.0-rc.1`. npm gives it the `next`
tag, so a normal install does not select it.

## Release

1. Add a `## <version>` section to the SDK's `CHANGELOG.md`.
2. For TypeScript, run `npm version <version> --no-git-tag-version` in
   `sdks/typescript`.
3. Merge to `main`.
4. Run the **Release** workflow on GitHub, or use this command:

   ```sh
   gh workflow run release.yml -f sdk=go -f version=0.1.0
   ```

5. For TypeScript, approve the staged package on npmjs.com, or run
   `npm stage list @reharis/once-sdk` and `npm stage approve <id>`. npm asks
   for two-factor authentication.

The [workflow](.github/workflows/release.yml) runs all SDK tests first. Then
it publishes, creates the tag and creates the GitHub release. Do not create
release tags by hand.

Never move or reuse a released tag. npm and the Go module proxy keep each
version permanently. To fix a bad release, publish a new patch version. Then
run `npm deprecate`, or add a `retract` line to `go.mod`.

## Set up npm once

npm accepts a trusted publisher only for a package that exists. Publish a
release candidate by hand with `--tag next`. Then connect the workflow:

```sh
npm trust github @reharis/once-sdk --repo reharis/once --file release.yml --allow-stage-publish
```

Complete the first release from the workflow within 2 days, or npm drops the
connection. Then open the package settings on npmjs.com and select **Require
two-factor authentication and disallow tokens**. The workflow stores no npm token.
