import {
  ACESFilmicToneMapping,
  PerspectiveCamera,
  Scene,
  Vector2,
  Vector3,
  type InstancedMesh,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { Fn, If, float, instanceIndex, uniform, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  FluidSurfaceRenderer,
  FluidSystem,
  FrameStepper,
  ParticleSystem,
  PrimitiveSet,
  SimLoop,
  createParticleMesh,
  createParticleRenderer,
  type ParticleInit,
} from './engine/index.js';
import {
  FLUID_BOUNDS,
  POOL,
  POOL_STEPS,
  isInsidePoolStep,
  isInsidePoolXZ,
} from './poolConfig.js';
import { buildPoolEnvironment, type PoolEnvironmentHandle } from './poolScene.js';
import { PlayerController, type PlayerInput, type PlayerStateSnapshot } from './player.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type QualityPreset = 'low' | 'medium' | 'high';
export type CameraMode = 'follow' | 'orbit';

export const QUALITY_PARTICLES: Record<QualityPreset, number> = {
  low: 5000,
  medium: 10000,
  high: 20000,
};

export interface SimStats {
  fps: number;
  particles: number;
  substeps: number;
  player: PlayerStateSnapshot;
}

export interface FluidSettings {
  quality: QualityPreset;
  viscosity: number;
  surfaceTension: number;
  showParticles: boolean;
  performanceMode: boolean;
}

/** Particles on a cubic lattice filling a box, optionally clipped by `accept`. */
function lattice(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  spacing: number,
  accept?: (x: number, y: number, z: number) => boolean,
): ParticleInit[] {
  const points: ParticleInit[] = [];
  for (let y = min[1] + spacing / 2; y < max[1]; y += spacing) {
    for (let z = min[2] + spacing / 2; z < max[2]; z += spacing) {
      for (let x = min[0] + spacing / 2; x < max[0]; x += spacing) {
        if (!accept || accept(x, y, z)) points.push({ position: [x, y, z] });
      }
    }
  }
  return points;
}

/** Finds particle radius whose lattice fill matches `target` particles. */
function fitRadius(
  fill: (radius: number) => readonly unknown[],
  target: number,
  guess: number,
): number {
  let radius = guess;
  for (let i = 0; i < 6; i++) {
    radius *= Math.cbrt(Math.max(1, fill(radius).length) / target);
  }
  return radius;
}

function scaledSubsteps(base: number, particles: number): number {
  const scale = (particles / 10000) ** (1 / 3);
  return Math.max(base, Math.ceil(base * scale - 0.1));
}

/**
 * Full explorable swimming pool simulation powered by the exact Position Based Fluids
 * (Macklin & Müller 2013) GPU compute solver and Zhu & Bridson ray-marched
 * FluidSurfaceRenderer from `threejs-particle-fluids`.
 */
export class PoolExplorerApp {
  readonly canvas = document.createElement('canvas');
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(48, 1, 0.05, 160);
  readonly player = new PlayerController();

  playing = true;
  cameraMode: CameraMode = 'follow';

  private renderer!: WebGPURenderer;
  private envHandle: PoolEnvironmentHandle | undefined;
  private orbitControls!: OrbitControls;

  // Fluid simulation objects (rebuilt when quality changes or reset is pressed)
  private particles: ParticleSystem | undefined;
  private fluid: FluidSystem | undefined;
  private loop: SimLoop | undefined;
  private surface: FluidSurfaceRenderer | undefined;
  private dotsMesh: InstancedMesh | undefined;
  private splashCompute: Any | undefined;
  private readonly splashHit = uniform(new Vector3());
  private readonly splashBelow = uniform(new Vector3());

  // Camera follow rig state
  private followYaw = -Math.PI * 0.5; // Starts looking from behind player across the pool
  private followPitch = 0.36;
  private followDistance = 3.4;
  private readonly followTarget = new Vector3(-2.65, POOL.deckY + 0.72, 0);
  private dragging = false;
  private pointerDownPos = new Vector2();
  private lastPointerPos = new Vector2();
  private pendingSplashUV: Vector2 | undefined;

  // Keyboard state
  private readonly keys = new Set<string>();

  // Loop & diagnostics
  private stepper = new FrameStepper({ fixedDt: 1 / 60, maxStepsPerFrame: 2 });
  private frameId = 0;
  private pendingFrame: Promise<void> = Promise.resolve();
  private stopped = false;
  private width = 1;
  private height = 1;
  private lastFrameTime = 0;
  private frameMs = 16.67;
  private lastStatsTime = 0;
  private cleanupListeners: (() => void)[] = [];

  private settings: FluidSettings;

  constructor(
    initialSettings: FluidSettings,
    private readonly onStats: (stats: SimStats) => void,
    private readonly onError: (error: unknown) => void,
  ) {
    this.settings = { ...initialSettings };
    this.canvas.tabIndex = 0;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.outline = 'none';
  }

  async init(host: HTMLElement): Promise<void> {
    if (!navigator.gpu) {
      throw new Error('WebGPU is unavailable in this browser.');
    }

    const perf = this.settings.performanceMode;
    this.stepper = new FrameStepper({
      fixedDt: 1 / 60,
      maxStepsPerFrame: perf ? 1 : 2,
    });
    this.renderer = await createParticleRenderer({
      canvas: this.canvas,
      antialias: !perf,
      alpha: false,
    });
    this.renderer.setPixelRatio(perf ? 0.75 : Math.min(window.devicePixelRatio, 1.25));
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.86;
    this.renderer.shadowMap.enabled = !perf;

    host.append(this.canvas);

    this.envHandle = buildPoolEnvironment(this.renderer, this.scene);
    this.envHandle.sun.castShadow = !perf;
    this.scene.add(this.player.root);

    this.orbitControls = new OrbitControls(this.camera, this.canvas);
    this.orbitControls.enableDamping = true;
    this.orbitControls.dampingFactor = 0.08;
    this.orbitControls.target.set(0, 0.75, 0);
    this.orbitControls.minDistance = 1.6;
    this.orbitControls.maxDistance = 12;
    this.orbitControls.maxPolarAngle = Math.PI * 0.47;
    this.orbitControls.enabled = false; // Follow camera is active by default

    this.resize(host.clientWidth, host.clientHeight);
    this.bindEvents(host);

    await this.buildFluidSimulation();
    this.snapCameraToPlayer();

    // Render first frame synchronously so initial paint is ready before hiding loader
    await this.renderFrame();

    const backend = this.renderer.backend as unknown as { device?: GPUDevice };
    void backend.device?.lost.then((info) => {
      if (!this.stopped && info.reason !== 'destroyed') {
        this.onError(new Error('The WebGPU device was interrupted. Reload to continue.'));
      }
    });
  }

  private disposeFluidSimulation(): void {
    if (this.dotsMesh) {
      this.dotsMesh.removeFromParent();
      this.dotsMesh.geometry.dispose();
      (this.dotsMesh.material as { dispose(): void }).dispose();
      this.dotsMesh = undefined;
    }
    this.surface?.dispose();
    this.surface = undefined;
    this.splashCompute?.dispose?.();
    this.splashCompute = undefined;
    this.loop?.dispose();
    this.loop = undefined;
    this.particles?.dispose();
    this.particles = undefined;
    this.fluid = undefined;
  }

  /**
   * Constructs the exact PBF fluid simulation (`ParticleSystem`, `FluidSystem`,
   * `PrimitiveSet`, `SimLoop`, `FluidSurfaceRenderer`) filling the sunken pool
   * and binding the player's dynamic capsules.
   */
  private async buildFluidSimulation(): Promise<void> {
    this.disposeFluidSimulation();

    const perf = this.settings.performanceMode;
    const baseCount = QUALITY_PARTICLES[this.settings.quality];
    const targetCount = perf ? Math.max(2500, Math.round(baseCount * 0.65)) : baseCount;
    const fill = (r: number): ParticleInit[] =>
      lattice(
        [-POOL.halfX + r * 0.5, POOL.floorY + r * 0.5, -POOL.halfZ + r * 0.5],
        [POOL.halfX - r * 0.5, POOL.waterLevel, POOL.halfZ - r * 0.5],
        r * 2,
        (x, y, z) => !isInsidePoolStep(x, y, z, r * 0.6),
      );

    const radius = fitRadius(fill, targetCount, perf ? 0.048 : 0.038);
    const initial = fill(radius);

    const particles = new ParticleSystem(this.renderer, initial.length, radius);
    particles.uploadParticles(initial);

    const fluid = new FluidSystem(particles, {
      viscosity: this.settings.viscosity,
      surfaceTension: this.settings.surfaceTension,
      ...(perf ? {} : { vorticity: 0.025 }),
    });

    // 1. Static pool basin colliders (floor, 4 walls, 3 submerged steps)
    const staticColliders = new PrimitiveSet(particles);
    const wallFriction = { muS: 0.08, muK: 0.04 };
    staticColliders.addPlane(new Vector3(0, 1, 0), new Vector3(0, POOL.floorY, 0), wallFriction);
    staticColliders.addPlane(new Vector3(1, 0, 0), new Vector3(-POOL.halfX, 0, 0), wallFriction);
    staticColliders.addPlane(new Vector3(-1, 0, 0), new Vector3(POOL.halfX, 0, 0), wallFriction);
    staticColliders.addPlane(new Vector3(0, 0, 1), new Vector3(0, 0, -POOL.halfZ), wallFriction);
    staticColliders.addPlane(new Vector3(0, 0, -1), new Vector3(0, 0, POOL.halfZ), wallFriction);

    for (const s of POOL_STEPS) {
      staticColliders.addBox(
        new Vector3((s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2, (s.minZ + s.maxZ) / 2),
        new Vector3((s.maxX - s.minX) / 2, (s.maxY - s.minY) / 2, (s.maxZ - s.minZ) / 2),
        wallFriction,
      );
    }

    // 2. Dynamic player body & leg colliders (swept across substeps + carved out of surface)
    const playerColliders = new PrimitiveSet(particles);
    this.player.attachToColliders(playerColliders);

    const substeps = perf ? 2 : scaledSubsteps(3, targetCount);
    const iterations = perf ? 1 : 2;
    const loop = new SimLoop(particles, {
      substeps,
      iterations,
      gravity: new Vector3(0, -9.81, 0),
      materials: [fluid],
      colliders: [staticColliders, playerColliders],
    });

    const baseBudget = FluidSurfaceRenderer.defaultVoxelBudget(initial.length);
    const surface = new FluidSurfaceRenderer(fluid, {
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      bounds: FLUID_BOUNDS,
      colliders: [staticColliders],
      carve: playerColliders,
      voxelBudget: perf ? Math.max(80_000, Math.round(baseBudget * 0.32)) : baseBudget,
      ...(perf ? { maxSteps: 48, thicknessSteps: 8, refraction: false } : {}),
      appearance: {
        color: 0x1e94cc,
        attenuationDistance: 0.72,
        scattering: 0.03,
        ior: 1.333,
        roughness: 0.038,
        envIntensity: 0.9,
      },
    });
    surface.reflections = !perf;
    this.scene.add(surface.mesh);

    const dots = createParticleMesh(particles, { range: fluid.range, color: 0x4cc9f0 });
    dots.visible = this.settings.showParticles;
    surface.mesh.visible = !this.settings.showParticles;
    this.scene.add(dots);

    // Click-to-splash GPU compute kernel (same smooth lobe splash as original demo)
    const splashRadius = 0.42;
    const splashStrength = 3.8;
    const splashCompute = Fn(() => {
      const pos: Any = particles.positions.element(instanceIndex).xyz;
      const dist: Any = pos.sub(this.splashHit).length();
      If(dist.lessThan(splashRadius), () => {
        const vel: Any = particles.velocities.element(instanceIndex);
        const falloff: Any = float(1).sub(dist.div(splashRadius).pow(2)).pow(2);
        const dir: Any = this.splashHit.sub(this.splashBelow).normalize();
        vel.assign(vec4(vel.xyz.add(dir.mul(falloff.mul(splashStrength))), vel.w));
      });
    })().compute(initial.length);

    this.particles = particles;
    this.fluid = fluid;
    this.loop = loop;
    this.surface = surface;
    this.dotsMesh = dots;
    this.splashCompute = splashCompute;

    // Run one initial step & surface build so the pool looks settled on frame 1
    await this.loop.step(1 / 60);
    await this.surface.update();
  }

  async resetAll(): Promise<void> {
    this.stepper.reset();
    this.player.reset();
    this.followYaw = -Math.PI * 0.5;
    this.followPitch = 0.36;
    await this.buildFluidSimulation();
    this.snapCameraToPlayer();
  }

  async setQuality(quality: QualityPreset): Promise<void> {
    if (this.settings.quality === quality) return;
    this.settings.quality = quality;
    this.stepper.reset();
    await this.buildFluidSimulation();
  }

  /**
   * Toggles Optimal 60 FPS Mode (matches threejs-particle-fluids-copy):
   * lowers pixel ratio, disables shadow maps & SSR/refraction raymarch overhead,
   * uses lighter voxel grid & solver iterations, and removes GPU queue sync stalls.
   */
  async setPerformanceMode(enabled: boolean, qualityOverride?: QualityPreset): Promise<void> {
    this.settings.performanceMode = enabled;
    if (qualityOverride) this.settings.quality = qualityOverride;
    this.stepper = new FrameStepper({
      fixedDt: 1 / 60,
      maxStepsPerFrame: enabled ? 1 : 2,
    });
    this.renderer.setPixelRatio(enabled ? 0.75 : Math.min(window.devicePixelRatio, 1.25));
    this.renderer.shadowMap.enabled = !enabled;
    if (this.envHandle) this.envHandle.sun.castShadow = !enabled;
    this.resize(this.width, this.height);
    await this.buildFluidSimulation();
  }

  setViscosity(value: number): void {
    this.settings.viscosity = value;
    if (this.fluid) this.fluid.viscosity = value;
  }

  setSurfaceTension(value: number): void {
    this.settings.surfaceTension = value;
    if (this.fluid) this.fluid.surfaceTension = value;
  }

  setShowParticles(enabled: boolean): void {
    this.settings.showParticles = enabled;
    if (this.dotsMesh) this.dotsMesh.visible = enabled;
    if (this.surface) this.surface.mesh.visible = !enabled;
  }

  setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return;
    this.cameraMode = mode;
    if (mode === 'orbit') {
      this.orbitControls.enabled = true;
      this.orbitControls.target.set(0, 0.72, 0);
      this.camera.position.set(0.2, 3.6, 5.2);
      this.orbitControls.update();
    } else {
      this.orbitControls.enabled = false;
      this.snapCameraToPlayer();
    }
  }

  start(): void {
    this.frameId = requestAnimationFrame((now) => {
      this.pendingFrame = this.tick(now).catch((err) => {
        this.stopped = true;
        this.onError(err);
      });
    });
  }

  private async tick(now: number): Promise<void> {
    if (this.stopped) return;

    if (document.hidden || !this.playing) {
      this.stepper.reset();
    } else if (this.loop) {
      const input = this.readInput();
      const activeCameraYaw = this.getActiveCameraYaw();
      await this.stepper.pump(now, async (dt) => {
        this.player.update(dt, input, activeCameraYaw);
        await this.loop!.step(dt);
      });
    }

    if (!document.hidden) {
      this.updateCamera(Math.min(0.05, this.frameMs / 1000));
      await this.renderFrame();
    }

    if (this.lastFrameTime > 0) {
      this.frameMs += (Math.min(1000, now - this.lastFrameTime) - this.frameMs) * 0.12;
    }
    this.lastFrameTime = now;

    if (now - this.lastStatsTime > 180) {
      this.lastStatsTime = now;
      this.onStats({
        fps: 1000 / this.frameMs,
        particles: this.particles?.capacity ?? 0,
        substeps: this.loop?.substeps ?? 0,
        player: this.player.state,
      });
    }

    if (!this.stopped) this.start();
  }

  private async renderFrame(): Promise<void> {
    const size = this.renderer.getSize(new Vector2());
    if (size.x !== this.width || size.y !== this.height) {
      this.resize(this.width, this.height);
    }

    if (this.surface && !this.settings.showParticles) {
      await this.surface.update();
    }

    if (this.pendingSplashUV && this.surface && this.splashCompute) {
      const uv = this.pendingSplashUV;
      this.pendingSplashUV = undefined;
      const hit = await this.surface.pick(uv);
      if (hit) {
        this.splashHit.value.copy(hit);
        this.splashBelow.value.copy(hit).add(new Vector3(0, -0.24, 0));
        await this.renderer.computeAsync(this.splashCompute);
      }
    }

    this.renderer.render(this.scene, this.camera);

    if (!this.settings.performanceMode) {
      const backend = this.renderer.backend as unknown as { device?: GPUDevice };
      await backend.device?.queue.onSubmittedWorkDone();
    }
  }

  private readInput(): PlayerInput {
    const has = (code: string) => this.keys.has(code);
    const forward = (has('KeyW') || has('ArrowUp') ? 1 : 0) - (has('KeyS') || has('ArrowDown') ? 1 : 0);
    const right = (has('KeyD') || has('ArrowRight') ? 1 : 0) - (has('KeyA') || has('ArrowLeft') ? 1 : 0);
    return {
      forward,
      right,
      jump: has('Space'),
      sprint: has('ShiftLeft') || has('ShiftRight'),
      dive: has('KeyC') || has('ControlLeft') || has('ControlRight'),
      cannonball: has('KeyF'),
    };
  }

  private getActiveCameraYaw(): number {
    if (this.cameraMode === 'follow') return this.followYaw;
    const dir = new Vector3();
    this.camera.getWorldDirection(dir);
    return Math.atan2(-dir.x, -dir.z);
  }

  private snapCameraToPlayer(): void {
    this.followTarget.set(this.player.position.x, this.player.position.y + 0.72, this.player.position.z);
    this.positionFollowCamera();
  }

  private updateCamera(dt: number): void {
    if (this.cameraMode === 'orbit') {
      this.orbitControls.update();
      // Keep orbit camera safely above water surface
      const minOrbitY = isInsidePoolXZ(this.camera.position.x, this.camera.position.z, -0.2)
        ? POOL.waterLevel + 0.25
        : POOL.deckY + 0.2;
      if (this.camera.position.y < minOrbitY) this.camera.position.y = minOrbitY;
      return;
    }

    const desiredTarget = new Vector3(
      this.player.position.x,
      Math.max(POOL.waterLevel + 0.1, this.player.position.y + 0.72),
      this.player.position.z,
    );
    const smooth = 1 - Math.exp(-10 * dt);
    this.followTarget.lerp(desiredTarget, smooth);
    this.positionFollowCamera();
  }

  private positionFollowCamera(): void {
    const cosP = Math.cos(this.followPitch);
    const sinP = Math.sin(this.followPitch);
    const offsetX = Math.sin(this.followYaw) * cosP * this.followDistance;
    const offsetY = sinP * this.followDistance;
    const offsetZ = Math.cos(this.followYaw) * cosP * this.followDistance;

    let camX = this.followTarget.x + offsetX;
    let camY = this.followTarget.y + offsetY;
    let camZ = this.followTarget.z + offsetZ;

    // Keep camera inside courtyard nicely and safely above water/deck to avoid SDF clipping
    camX = Math.max(-POOL.deckHalfX + 0.2, Math.min(POOL.deckHalfX - 0.2, camX));
    camZ = Math.max(-POOL.deckHalfZ + 0.2, Math.min(POOL.deckHalfZ - 0.2, camZ));
    const minY = isInsidePoolXZ(camX, camZ, -0.25) ? POOL.waterLevel + 0.26 : POOL.deckY + 0.22;
    camY = Math.max(minY, camY);

    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(this.followTarget);
  }

  private resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
  }

  private bindEvents(host: HTMLElement): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
      }
      this.keys.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };
    const onBlur = () => {
      this.keys.clear();
      this.dragging = false;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.button !== 2) return;
      this.pointerDownPos.set(e.clientX, e.clientY);
      this.lastPointerPos.set(e.clientX, e.clientY);
      if (this.cameraMode === 'follow') {
        this.dragging = true;
        this.canvas.setPointerCapture(e.pointerId);
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!this.dragging || this.cameraMode !== 'follow') return;
      const dx = e.clientX - this.lastPointerPos.x;
      const dy = e.clientY - this.lastPointerPos.y;
      this.lastPointerPos.set(e.clientX, e.clientY);
      this.followYaw -= dx * 0.006;
      this.followPitch = Math.max(0.08, Math.min(1.25, this.followPitch + dy * 0.005));
    };
    const onPointerUp = (e: PointerEvent) => {
      if (this.dragging) {
        this.dragging = false;
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      }
      const dist = this.pointerDownPos.distanceTo(new Vector2(e.clientX, e.clientY));
      if (e.button === 0 && dist < 5 && !this.settings.showParticles) {
        const rect = this.canvas.getBoundingClientRect();
        this.pendingSplashUV = new Vector2(
          (e.clientX - rect.left) / rect.width,
          (e.clientY - rect.top) / rect.height,
        );
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (this.cameraMode !== 'follow') return;
      e.preventDefault();
      this.followDistance = Math.max(1.8, Math.min(8.0, this.followDistance + e.deltaY * 0.0025));
    };
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    const onVisibility = () => {
      this.stepper.reset();
      this.lastFrameTime = 0;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    this.canvas.addEventListener('pointerdown', onPointerDown);
    this.canvas.addEventListener('pointermove', onPointerMove);
    this.canvas.addEventListener('pointerup', onPointerUp);
    this.canvas.addEventListener('wheel', onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', onContextMenu);

    const resizeObserver = new ResizeObserver(() => {
      this.width = Math.max(1, host.clientWidth);
      this.height = Math.max(1, host.clientHeight);
    });
    resizeObserver.observe(host);

    this.cleanupListeners.push(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      this.canvas.removeEventListener('pointerdown', onPointerDown);
      this.canvas.removeEventListener('pointermove', onPointerMove);
      this.canvas.removeEventListener('pointerup', onPointerUp);
      this.canvas.removeEventListener('wheel', onWheel);
      this.canvas.removeEventListener('contextmenu', onContextMenu);
      resizeObserver.disconnect();
    });
  }

  async dispose(): Promise<void> {
    this.stopped = true;
    cancelAnimationFrame(this.frameId);
    await this.pendingFrame;
    for (const fn of this.cleanupListeners) fn();
    this.cleanupListeners = [];
    this.orbitControls?.dispose();
    this.disposeFluidSimulation();
    this.player.dispose();
    this.envHandle?.dispose();
    this.renderer?.dispose();
    this.canvas.remove();
  }
}
