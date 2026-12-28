# Pool Fluid Explorer

An explorable 3D swimming pool built with **Three.js WebGPU** and GPU **Position Based Fluids (PBF)**, featuring a playable character that walks around the deck, steps down into the water, swims with buoyancy, performs cannonball dives, and physically splashes and displaces the water in real time.

## Features

- **Real-Time WebGPU Fluid Physics:** Same GPU Position Based Fluids solver, spatial Morton hash grid, and ray-marched voxel surface renderer (`FluidSurfaceRenderer`) as `threejs-particle-fluids`.
- **Playable Character Interaction:** Walk around the pool deck, climb down the submerged steps, jump off the diving board, dive underwater, and drive swept GPU capsule colliders (`PrimitiveSet`) that push, splash, and carve the water surface.
- **Minimal Floating HUD:** Compact controls for Pause/Resume, Reset, Follow/Orbit camera toggle, Optimal **60 FPS** mode, and a collapsible water settings popover (particle count, viscosity, surface tension, particle debug view).

## Controls

| Key / Input | Action |
| --- | --- |
| `WASD` / Arrow Keys | Walk / swim |
| `Space` | Jump / swim up / hop out onto deck |
| `Shift` | Sprint / swim faster |
| `C` / `Ctrl` | Dive underwater |
| `F` | Cannonball dive |
| Mouse Drag + Scroll | Orbit / zoom camera |
| Click Water | Trigger water splash at cursor |
| `V` | Toggle Follow / Free Orbit camera |
| `P` / `R` | Pause / Reset |

## Getting Started

Requires **Node.js 20+** and a **WebGPU-enabled browser** (Chrome / Edge).

```bash
npm install
npm run dev
```

Or on Windows, double-click `start-pool-explorer.bat`.

---

## Credits & Attribution

The GPU particle fluid physics engine and ray-marched water surface renderer in [`src/engine/`](src/engine) are taken from **[threejs-particle-fluids](https://github.com/dgreenheck/threejs-particle-fluids)** by **Daniel Greenheck**, licensed under the **MIT License**.

- Original repository: <https://github.com/dgreenheck/threejs-particle-fluids>
- Author: **Daniel Greenheck** ([`dgreenheck`](https://github.com/dgreenheck))
- Underlying algorithms implemented in `threejs-particle-fluids`:
  - Position Based Fluids — Macklin & Müller (2013)
  - Surface Tension & Boundary Handling — Akinci et al. (2012, 2013)
  - Particle Surface Reconstruction — Zhu & Bridson (2005)
- Full license text is included in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
