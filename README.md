# Stunner

Stunner is a highly optimized cinematic renderer for the web.

This repository contains the closed-source library packages:

- `@dotdotdash/stunner-core` in `packages/stunner-core`
- `@dotdotdash/stunner-react` in `packages/stunner-react`
- `@dotdotdash/stunner-draco` in `packages/stunner-draco` (optional Draco-compressed glTF addon)
- `@dotdotdash/stunner-usd` in `packages/stunner-usd` (optional USD/USDZ loader addon)
- `@dotdotdash/stunner-gsplat` in `packages/stunner-gsplat` (optional Gaussian-splat addon)

## Quickstart

### With a coding agent

**Create a new project**

> Create a Vite TypeScript app in `my-stunner-app`. From that directory, run `npx skills add dotdotdashdev/stunner --skill stunner-setup` and use `stunner-setup` to render a lit first scene. Start the dev server and give me the local URL.

**Add Stunner to an existing project**

> From this project, run `npx skills add dotdotdashdev/stunner --skill stunner-setup`. Use `stunner-setup` to add a lit Stunner canvas to my app. Keep my existing framework and bundler, dispose the renderer when the canvas is removed, and verify the build.

### Set up manually

For a **new project**, create a Vite TypeScript app. For an **existing project**, start in its directory and skip to step 1. [Vite setup guide](https://vite.dev/guide/)

```sh
npx create-vite@latest my-stunner-app --template vanilla-ts --no-interactive
cd my-stunner-app
```

1. Install Stunner and the WebGPU types.

   ```sh
   npm install @dotdotdash/stunner-core
   npm install -D @webgpu/types
   ```

2. Copy the canvas and TypeScript into your app. In the Vite starter, replace the `#app` element in `index.html` with the canvas and replace `src/main.ts` with the renderer code. Add `/// <reference types="@webgpu/types" />` above the imports. In an existing app, start the renderer when the canvas mounts and call `engine.dispose()` when it unmounts. [First-scene example](packages/stunner-core/README.md#quick-start)
3. Run `npm run dev` in Vite or use your app’s dev command. Open the localhost or HTTPS URL in a WebGPU browser and look for a lit box.

## Agent Skills

Stunner **0.5.0** introduces a library of 14 agent skills for building and debugging Stunner apps. Start with the workflow that matches your task. Each skill points to relevant engine docs and includes examples where they help.

From your app project, install the skills you need from this repository. For example, to start with a Stunner canvas and add a React HUD:

```sh
npx skills add dotdotdashdev/stunner --skill stunner-setup stunner-react
```

To install the full Stunner catalog:

```sh
npx skills add dotdotdashdev/stunner --skill stunner-setup stunner-react stunner-load-assets stunner-cinematic stunner-gsplat stunner-diagnose stunner-landscape stunner-sky stunner-camera stunner-fluid stunner-dynamic-surfaces stunner-custom-post stunner-picking stunner-compute
```

Run `npx skills add dotdotdashdev/stunner --list` to see all the available skills, including the repository's GitHub workflow maintenance skills. For manual installation, copy a skill folder with its references and example assets from [`.agents/skills`](.agents/skills) into your agent's project skills directory.

| Skill | Example prompt |
| --- | --- |
| [`stunner-setup`](.agents/skills/stunner-setup/SKILL.md) | Use `stunner-setup` to build a lit first scene with Stunner in my Vite app and handle browsers without WebGPU. |
| [`stunner-react`](.agents/skills/stunner-react/SKILL.md) | Use `stunner-react` to add the Stunner HUD and keep one renderer alive as I switch scenes. |
| [`stunner-load-assets`](.agents/skills/stunner-load-assets/SKILL.md) | Use `stunner-load-assets` to load my Draco-compressed GLB and play its animation. |
| [`stunner-cinematic`](.agents/skills/stunner-cinematic/SKILL.md) | Use `stunner-cinematic` to light this product scene and tune its shadows, reflections, and depth of field. |
| [`stunner-gsplat`](.agents/skills/stunner-gsplat/SKILL.md) | Use `stunner-gsplat` to load my SOG scan and frame it for an orbiting camera. |
| [`stunner-diagnose`](.agents/skills/stunner-diagnose/SKILL.md) | Use `stunner-diagnose` to find why this scene looks smooth in the tick counter but stutters on screen. |
| [`stunner-landscape`](.agents/skills/stunner-landscape/SKILL.md) | Use `stunner-landscape` to build terrain from my heightmap and place props on its slopes. |
| [`stunner-sky`](.agents/skills/stunner-sky/SKILL.md) | Use `stunner-sky` to add my panorama as a backdrop and match it in reflections. |
| [`stunner-camera`](.agents/skills/stunner-camera/SKILL.md) | Use `stunner-camera` to switch from keyboard and touch navigation to a scripted camera shot and back. |
| [`stunner-fluid`](.agents/skills/stunner-fluid/SKILL.md) | Use `stunner-fluid` to add animated water and shoreline foam to this scene. |
| [`stunner-dynamic-surfaces`](.agents/skills/stunner-dynamic-surfaces/SKILL.md) | Use `stunner-dynamic-surfaces` to add a live status label and an in-scene monitor with a second camera. |
| [`stunner-custom-post`](.agents/skills/stunner-custom-post/SKILL.md) | Use `stunner-custom-post` to inject a toggleable cel-shading pass like the Crowd demo. |
| [`stunner-picking`](.agents/skills/stunner-picking/SKILL.md) | Use `stunner-picking` to show a speech bubble that follows the model instance under my pointer. |
| [`stunner-compute`](.agents/skills/stunner-compute/SKILL.md) | Use `stunner-compute` to render a fountain of up to 100,000 GPU-simulated particles. |

Installing the renderer from npm provides the runtime and its API docs. Installing skills from GitHub adds the workflows to your coding agent. For the mapping from tasks to API docs, start with the [engine context index](packages/stunner-core/documentation/context.md), which also ships with `@dotdotdash/stunner-core`.

## Install From npm

```bash
npm install @dotdotdash/stunner-core

# Optional addons
npm install @dotdotdash/stunner-draco
npm install @dotdotdash/stunner-usd fflate
npm install @dotdotdash/stunner-gsplat
npm install @dotdotdash/stunner-react
```

## Notes

- `@dotdotdash/stunner-react` depends on `@dotdotdash/stunner-core`.
- `@dotdotdash/stunner-draco` and `@dotdotdash/stunner-usd` are optional addons; `@dotdotdash/stunner-core` does not import them.
- Documentation for engine architecture and workflows is shipped in `packages/stunner-core/documentation`.

## Secure Context Requirement (HTTPS)

Stunner is built on WebGPU, which the browser only exposes in a [secure context](https://developer.mozilla.org/docs/Web/Security/Secure_Contexts). `http://localhost` and `http://127.0.0.1` are treated as secure, so a plain `vite`/`webpack-dev-server` on your own machine works out of the box. Any other origin — including a LAN IP like `http://192.168.1.42:5173` that you load on a phone, tablet, or another laptop — must be served over **HTTPS**, otherwise `navigator.gpu` is `undefined` and the renderer fails to initialize.

To test on other devices on your local network, run your dev script with TLS enabled. For Vite that means either passing `--https` (with a self-signed cert) or wiring in `@vitejs/plugin-basic-ssl`:

```
npm run dev -- --host 0.0.0.0 --https
```

Because the certificate is self-signed, the browser on the remote device will block the page on first load with a privacy warning ("Your connection is not private", "NET::ERR_CERT_AUTHORITY_INVALID", or similar). To proceed, tap the warning's **Advanced** option and then **Proceed** / **Continue to site** / **Visit this website** (the exact label varies by browser — Chrome and Edge use "Advanced → Proceed", Safari uses "Show Details → visit this website", Firefox uses "Advanced → Accept the Risk and Continue"). After accepting once, the device will remember the exception for the session and WebGPU will be available.

