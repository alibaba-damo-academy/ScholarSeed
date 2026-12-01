# GitHub CI and Packaging

English | [简体中文](CI_zh.md)

## Workflows

| Workflow | Trigger | Artifacts and verification |
| --- | --- | --- |
| CI | Pull requests, pushes to main | Compiles the public source and checks the release contract; separately validates workflow syntax and artifact filtering logic |

Packaging workflows have been removed: `signed-macos.yml`, the manual `release.yml`, and the disabled `package.yml`. This repository builds, signs, and publishes no installers from GitHub Actions; `ci.yml` is the only remaining workflow.

## Windows

The Windows development package matrix entry and build steps are commented out, and Windows packaging does not run for now; uncomment them to restore it. Proper Windows packages still require a project-specific signing client, a reachable signing service, update payload signing, and component distribution configuration; Apple's five secrets do not provide any of these. This change does not mark the Windows development package as a production-signed package.

## Local checks

```bash
actionlint .github/workflows/*.yml
node --test .github/scripts/*.test.cjs
```

Full source compilation and release contract commands are in `workflows/ci.yml`. Passing syntax, unit tests, or compilation does not mean any packaging entry point has been accepted; packaging is no longer performed in this repository's Actions.
