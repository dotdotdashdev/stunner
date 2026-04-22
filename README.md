# Stunner

Stunner is a highly optimized cinematic renderer for the web.

This repository contains the closed-source library packages:

- `@stunner/core` in `packages/stunner-core`
- `@stunner/react` in `packages/stunner-react`
- `@stunner/draco` in `packages/stunner-draco` (optional Draco-compressed glTF addon)
- `@stunner/usd` in `packages/stunner-usd` (optional USD/USDZ loader addon)

## Agent Context Documentation

If you are a coding agent, read `packages/stunner-core/documentation/context.md` first before making changes.

## Install From GitHub

Install the packages from this private repository using a Git URL and workspace-aware package manager behavior in your consumer setup.

```
npm install github:dotdotdashdev/stunner#semver:^0.1.1
```

## Notes

- `@stunner/react` depends on `@stunner/core`.
- `@stunner/draco` and `@stunner/usd` are optional addons; `@stunner/core` does not import them.
- Documentation for engine architecture and workflows is shipped in `packages/stunner-core/documentation`.
