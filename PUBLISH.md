# Publishing medusa-plugin-grades

npm trusted publishing (no stored token, with provenance) can only be attached to a package that already exists,
so the first release is manual. Everything after that is a tag push.

## One time

1. Check out the repo at the commit to release and run the checks:
   ```sh
   npm ci && npm run typecheck && npm test && npm run build
   npm pack --dry-run        # should list .medusa/server/**, README.md, LICENSE, package.json
   ```
2. Check the name is still free (`npm view medusa-plugin-grades` should answer 404), then sign in and publish the
   first version by hand (security key):
   ```sh
   npm login
   npm publish --access public
   ```
   `prepublishOnly` runs `medusa plugin:build`, so `.medusa/server` is always fresh.
3. On npmjs.com open the package > Settings > Trusted Publisher > GitHub Actions, and enter:
   - Organization or user: `smart-sites`
   - Repository: `grades-medusa`
   - Workflow filename: `publish.yml`
   - Environment name: `npm`
4. In the GitHub repo create an environment named `npm` (Settings > Environments). No secrets are needed.
5. Optional but recommended: in the package's Settings > Publishing access choose "Require two-factor
   authentication and disallow tokens".

## Every later release

```sh
npm version patch        # or minor / major; this commits and creates the vX.Y.Z tag
git push --follow-tags
```

The `Publish` workflow checks the tag matches `package.json`, runs the typecheck, tests and build, and publishes
with provenance.

## Medusa integrations listing

Nothing to submit. https://medusajs.com/integrations lists community plugins from npm by keyword; the package
carries `medusa-plugin-integration`, `medusa-plugin-other` and `medusa-v2` (plus `medusa-plugin`), so it should
appear after the first publish. If it has not appeared after a couple of weeks, ask in the Medusa Discord
(#community-plugins) or open an issue on medusajs/medusa with the npm link.
