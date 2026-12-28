import {
  BackSide,
  BoxGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  Scene,
  SphereGeometry,
  TorusGeometry,
  type Texture,
} from 'three';
import { PMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { POOL, POOL_STEPS } from './poolConfig.js';

export interface PoolEnvironmentHandle {
  readonly group: Group;
  readonly sun: DirectionalLight;
  dispose(): void;
}

/**
 * Generates a bright sunlit sky + architectural studio reflection map for PMREM.
 * FluidSurfaceRenderer reflects `scene.environment` via Fresnel, so a vivid
 * azure zenith, soft horizon, and bright sun disc make the water sparkle.
 */
function buildSkyEnvironment(renderer: WebGPURenderer): { texture: Texture; dispose: () => void } {
  const envScene = new Scene();
  const skyTex = createSkyGradientTexture();
  const dome = new Mesh(
    new SphereGeometry(30, 32, 20),
    new MeshBasicMaterial({ map: skyTex, side: BackSide }),
  );
  envScene.add(dome);

  // Bright sun disc in the reflection dome aligned with the key directional light
  const sunDisc = new Mesh(
    new SphereGeometry(2.6, 16, 16),
    new MeshBasicMaterial({ color: new Color(4.5, 4.2, 3.6) }),
  );
  sunDisc.position.set(9, 16, 10);
  envScene.add(sunDisc);

  // Soft overhead skylight panel & warm architectural fill bounce
  const softBox = new Mesh(
    new PlaneGeometry(18, 18),
    new MeshBasicMaterial({ color: new Color(1.4, 1.55, 1.75), side: BackSide }),
  );
  softBox.position.set(-6, 14, -8);
  softBox.lookAt(0, 0, 0);
  envScene.add(softBox);

  const pmrem = new PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.02);
  pmrem.dispose();
  skyTex.dispose();
  dome.geometry.dispose();
  (dome.material as MeshBasicMaterial).dispose();
  sunDisc.geometry.dispose();
  (sunDisc.material as MeshBasicMaterial).dispose();
  softBox.geometry.dispose();
  (softBox.material as MeshBasicMaterial).dispose();

  return {
    texture: rt.texture,
    dispose: () => rt.dispose(),
  };
}

function createSkyGradientTexture(): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0.0, '#3a88d8');
  grad.addColorStop(0.28, '#7cc0f0');
  grad.addColorStop(0.49, '#d6eef9');
  grad.addColorStop(0.53, '#f3ebd8');
  grad.addColorStop(0.7, '#d9cfc0');
  grad.addColorStop(1.0, '#7c8b96');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** Crisp, high-contrast ceramic aqua pool mosaic texture — makes water refraction pop! */
function createPoolTileTexture(repeatX: number, repeatY: number): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Rich contrasting grout so refracted tile lines read crisply under water
  ctx.fillStyle = '#1e5d75';
  ctx.fillRect(0, 0, size, size);

  const cells = 4;
  const cell = size / cells;
  const palette = ['#4db1cf', '#58bdd9', '#41a2c2', '#64c6e0', '#3a97b8', '#52b7d4'];
  let seed = 42;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const color = palette[Math.floor(next() * palette.length)]!;
      ctx.fillStyle = color;
      ctx.fillRect(x * cell + 4, y * cell + 4, cell - 8, cell - 8);
      // Subtle ceramic bevel highlight
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(x * cell + 5, y * cell + 5, cell - 10, 5);
    }
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  return tex;
}

/** Warm travertine stone deck tile texture. */
function createDeckTexture(repeatX: number, repeatY: number): CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#a39786';
  ctx.fillRect(0, 0, size, size);

  const cols = 2;
  const rows = 4;
  const w = size / cols;
  const h = size / rows;
  const tones = ['#d8cdbc', '#d1c5b3', '#ded3c3', '#ccc0ad'];

  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (w * 0.5);
    for (let c = -1; c <= cols; c++) {
      const tone = tones[(r * 3 + Math.abs(c)) % tones.length]!;
      ctx.fillStyle = tone;
      ctx.fillRect(c * w + offset + 3, r * h + 3, w - 6, h - 6);
    }
  }

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  return tex;
}

function addShadows(mesh: Mesh, cast = true, receive = true): Mesh {
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  return mesh;
}

/**
 * Sets up scene sky, lighting, PMREM environment, and builds the complete
 * explorable sunlit swimming pool courtyard.
 */
export function buildPoolEnvironment(
  renderer: WebGPURenderer,
  scene: Scene,
): PoolEnvironmentHandle {
  const disposables: (() => void)[] = [];
  const textures: Texture[] = [];
  const group = new Group();
  group.name = 'PoolCourtyard';

  // Sky backdrop & PMREM reflections
  scene.background = new Color(0x9dcde8);
  const env = buildSkyEnvironment(renderer);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.48;
  disposables.push(env.dispose);

  // Visible sky dome so horizon feels warm and sunlit
  const skyDomeTex = createSkyGradientTexture();
  textures.push(skyDomeTex);
  const skyDome = new Mesh(
    new SphereGeometry(65, 32, 20),
    new MeshBasicMaterial({ map: skyDomeTex, side: BackSide, depthWrite: false }),
  );
  skyDome.renderOrder = -10;
  group.add(skyDome);

  // Lighting — shadow-casting key sun (automatically picked up by FluidSurfaceRenderer!)
  const hemi = new HemisphereLight(0xd4ecff, 0xb8a58c, 0.55);
  const sun = new DirectionalLight(0xfff4e0, 2.2);
  sun.position.set(5.5, 9.5, 6.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -7.0;
  sun.shadow.camera.right = 7.0;
  sun.shadow.camera.top = 7.0;
  sun.shadow.camera.bottom = -7.0;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 25;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.015;
  const fill = new DirectionalLight(0x96c8ff, 0.45);
  fill.position.set(-5, 4, -5);
  scene.add(hemi, sun, fill);
  disposables.push(() => {
    hemi.removeFromParent();
    sun.removeFromParent();
    fill.removeFromParent();
    sun.dispose();
  });

  // Shared materials
  const floorTileTex = createPoolTileTexture(6, 5);
  const wallTileLongTex = createPoolTileTexture(6, 1.7);
  const wallTileShortTex = createPoolTileTexture(4.6, 1.7);
  const deckTexX = createDeckTexture(5, 3);
  const deckTexSide = createDeckTexture(2, 4);
  textures.push(floorTileTex, wallTileLongTex, wallTileShortTex, deckTexX, deckTexSide);

  const poolFloorMat = new MeshStandardMaterial({ map: floorTileTex, roughness: 0.25, metalness: 0.04 });
  const poolWallLongMat = new MeshStandardMaterial({ map: wallTileLongTex, roughness: 0.25, metalness: 0.04 });
  const poolWallShortMat = new MeshStandardMaterial({ map: wallTileShortTex, roughness: 0.25, metalness: 0.04 });
  const stepMat = new MeshStandardMaterial({ map: wallTileShortTex, roughness: 0.28, metalness: 0.04 });
  const deckMatLong = new MeshStandardMaterial({ map: deckTexX, roughness: 0.78, metalness: 0.02 });
  const deckMatSide = new MeshStandardMaterial({ map: deckTexSide, roughness: 0.78, metalness: 0.02 });
  const copingMat = new MeshStandardMaterial({ color: 0xf4efe6, roughness: 0.55, metalness: 0.02 });
  const wallMat = new MeshStandardMaterial({ color: 0xeae4d9, roughness: 0.82, metalness: 0.02 });
  const woodMat = new MeshStandardMaterial({ color: 0xb98657, roughness: 0.65, metalness: 0.05 });
  const steelMat = new MeshStandardMaterial({ color: 0xdbe3e8, roughness: 0.18, metalness: 0.88 });
  const fabricMat = new MeshStandardMaterial({ color: 0xf6f8fa, roughness: 0.88, metalness: 0.0 });
  const accentBlueMat = new MeshStandardMaterial({ color: 0x2682a8, roughness: 0.6, metalness: 0.05 });
  const planterMat = new MeshStandardMaterial({ color: 0x626c72, roughness: 0.82, metalness: 0.05 });
  const foliageMat = new MeshStandardMaterial({ color: 0x4b8f5c, roughness: 0.72, metalness: 0.02 });
  const foliageLightMat = new MeshStandardMaterial({ color: 0x66ad6e, roughness: 0.7, metalness: 0.02 });
  const darkEarthMat = new MeshStandardMaterial({ color: 0x453b31, roughness: 0.95, metalness: 0.0 });

  const { halfX, halfZ, deckY, deckHalfX, deckHalfZ, copingHeight } = POOL;

  // --- 1. Sunken Pool Basin (floor + 4 inner tiled walls + 3 submerged steps) ---
  const poolFloor = addShadows(
    new Mesh(new PlaneGeometry(halfX * 2, halfZ * 2), poolFloorMat),
    false,
    true,
  );
  poolFloor.rotation.x = -Math.PI / 2;
  poolFloor.position.y = 0;
  group.add(poolFloor);

  // Inner pool walls (inset 4 mm from deck slabs to prevent z-fighting)
  const wallH = deckY;
  const inset = 0.004;
  const backWall = addShadows(new Mesh(new PlaneGeometry(halfX * 2, wallH), poolWallLongMat), false, true);
  backWall.position.set(0, wallH / 2, -halfZ + inset);
  group.add(backWall);

  const frontWall = addShadows(new Mesh(new PlaneGeometry(halfX * 2, wallH), poolWallLongMat), false, true);
  frontWall.rotation.y = Math.PI;
  frontWall.position.set(0, wallH / 2, halfZ - inset);
  group.add(frontWall);

  const leftWall = addShadows(new Mesh(new PlaneGeometry(halfZ * 2, wallH), poolWallShortMat), false, true);
  leftWall.rotation.y = Math.PI / 2;
  leftWall.position.set(-halfX + inset, wallH / 2, 0);
  group.add(leftWall);

  const rightWall = addShadows(new Mesh(new PlaneGeometry(halfZ * 2, wallH), poolWallShortMat), false, true);
  rightWall.rotation.y = -Math.PI / 2;
  rightWall.position.set(halfX - inset, wallH / 2, 0);
  group.add(rightWall);

  // Submerged pool steps (exact match to POOL_STEPS)
  for (const s of POOL_STEPS) {
    const sx = s.maxX - s.minX;
    const sy = s.maxY - s.minY;
    const sz = s.maxZ - s.minZ;
    const stepMesh = addShadows(new Mesh(new BoxGeometry(sx, sy, sz), stepMat), true, true);
    stepMesh.position.set((s.minX + s.maxX) / 2, (s.minY + s.maxY) / 2, (s.minZ + s.maxZ) / 2);
    group.add(stepMesh);

    // Non-slip white tile nosing strip on each step edge
    const nose = addShadows(new Mesh(new BoxGeometry(0.045, 0.014, sz - 0.02), copingMat), false, true);
    nose.position.set(s.maxX - 0.022, s.maxY + 0.002, 0);
    group.add(nose);
  }

  // --- 2. Surrounding Walkable Deck (4 slabs framing the pool opening) ---
  const deckThickness = deckY;
  // North (-Z) and South (+Z) full-width slabs
  const sideZDepth = deckHalfZ - halfZ;
  for (const sign of [-1, 1]) {
    const slab = addShadows(
      new Mesh(new BoxGeometry(deckHalfX * 2, deckThickness, sideZDepth), deckMatLong),
      false,
      true,
    );
    slab.position.set(0, deckThickness / 2, sign * (halfZ + sideZDepth / 2));
    group.add(slab);
  }
  // West (-X) and East (+X) flanking slabs
  const sideXWidth = deckHalfX - halfX;
  for (const sign of [-1, 1]) {
    const slab = addShadows(
      new Mesh(new BoxGeometry(sideXWidth, deckThickness, halfZ * 2), deckMatSide),
      false,
      true,
    );
    slab.position.set(sign * (halfX + sideXWidth / 2), deckThickness / 2, 0);
    group.add(slab);
  }

  // Rounded limestone coping border flush with deck top (+6 mm subtle bevel so feet never sink)
  const copingW = 0.24;
  for (const sign of [-1, 1]) {
    const railZ = addShadows(
      new Mesh(new RoundedBoxGeometry(halfX * 2 + copingW * 2, copingHeight, copingW, 2, 0.01), copingMat),
      true,
      true,
    );
    railZ.position.set(0, deckY - copingHeight / 2 + 0.006, sign * (halfZ + copingW / 2 - 0.01));
    group.add(railZ);

    const railX = addShadows(
      new Mesh(new RoundedBoxGeometry(copingW, copingHeight, halfZ * 2, 2, 0.01), copingMat),
      true,
      true,
    );
    railX.position.set(sign * (halfX + copingW / 2 - 0.01), deckY - copingHeight / 2 + 0.006, 0);
    group.add(railX);
  }

  // Surrounding lawn beyond the courtyard perimeter walls (4 strips so it never crosses the sunken pool)
  const lawnMat = new MeshStandardMaterial({ color: 0x8fb084, roughness: 0.95, metalness: 0 });
  const lawnY = deckY - 0.12;
  const lawnExtent = 60;
  for (const sign of [-1, 1]) {
    const stripZ = new Mesh(new PlaneGeometry(lawnExtent * 2, lawnExtent), lawnMat);
    stripZ.rotation.x = -Math.PI / 2;
    stripZ.position.set(0, lawnY, sign * (deckHalfZ + lawnExtent / 2));
    stripZ.receiveShadow = true;
    group.add(stripZ);

    const stripX = new Mesh(new PlaneGeometry(lawnExtent, deckHalfZ * 2), lawnMat);
    stripX.rotation.x = -Math.PI / 2;
    stripX.position.set(sign * (deckHalfX + lawnExtent / 2), lawnY, 0);
    stripX.receiveShadow = true;
    group.add(stripX);
  }

  // --- 3. Minimalist Courtyard Perimeter Low Walls ---
  const wallThick = 0.22;
  const lowWallH = 0.72;
  const backFeatureH = 1.65;

  // Back architectural wall (-Z) with warm wood accent slats
  const backPerimeter = addShadows(
    new Mesh(new BoxGeometry(deckHalfX * 2 + wallThick * 2, backFeatureH, wallThick), wallMat),
    true,
    true,
  );
  backPerimeter.position.set(0, deckY + backFeatureH / 2, -deckHalfZ - wallThick / 2);
  group.add(backPerimeter);

  // Decorative wood slats on the back wall
  for (let i = -8; i <= 8; i++) {
    const slat = addShadows(new Mesh(new BoxGeometry(0.11, backFeatureH - 0.24, 0.05), woodMat), true, true);
    slat.position.set(i * 0.28, deckY + backFeatureH / 2, -deckHalfZ + 0.025);
    group.add(slat);
  }

  // Side & front low parapet walls
  const frontWallLow = addShadows(
    new Mesh(new BoxGeometry(deckHalfX * 2 + wallThick * 2, lowWallH, wallThick), wallMat),
    true,
    true,
  );
  frontWallLow.position.set(0, deckY + lowWallH / 2, deckHalfZ + wallThick / 2);
  group.add(frontWallLow);

  for (const sign of [-1, 1]) {
    const sideWall = addShadows(
      new Mesh(new BoxGeometry(wallThick, lowWallH, deckHalfZ * 2), wallMat),
      true,
      true,
    );
    sideWall.position.set(sign * (deckHalfX + wallThick / 2), deckY + lowWallH / 2, 0);
    group.add(sideWall);
  }

  // --- 4. Diving Board Platform (+X deep end) ---
  const boardGroup = new Group();
  // Approach step matching WALKABLE_PLATFORMS[0]
  const approachStep = addShadows(
    new Mesh(new RoundedBoxGeometry(0.50, 0.22, 0.90, 2, 0.02), copingMat),
    true,
    true,
  );
  approachStep.position.set(2.90, deckY + 0.11, 0);
  boardGroup.add(approachStep);

  // Support pedestals under the diving board
  const basePedestal = addShadows(
    new Mesh(new RoundedBoxGeometry(0.95, 0.36, 0.50, 2, 0.025), planterMat),
    true,
    true,
  );
  basePedestal.position.set(2.26, deckY + 0.18, 0);
  boardGroup.add(basePedestal);

  // Diving board plank matching WALKABLE_PLATFORMS[1]
  const plank = addShadows(
    new Mesh(new RoundedBoxGeometry(1.43, 0.075, 0.62, 2, 0.015), fabricMat),
    true,
    true,
  );
  plank.position.set(2.035, 1.36, 0);
  boardGroup.add(plank);

  // Grip stripe on tip of diving board
  const grip = addShadows(new Mesh(new BoxGeometry(0.28, 0.008, 0.56), accentBlueMat), false, true);
  grip.position.set(1.48, 1.40, 0);
  boardGroup.add(grip);

  group.add(boardGroup);

  // --- 5. Stainless Steel Pool Handrail at Steps (-X edge) ---
  const railGroup = new Group();
  const tubeR = 0.022;
  const railZ = -halfZ + 0.16;
  const post1 = addShadows(new Mesh(new CylinderGeometry(tubeR, tubeR, 0.62, 16), steelMat));
  post1.position.set(-halfX - 0.18, deckY + 0.31, railZ);
  const post2 = addShadows(new Mesh(new CylinderGeometry(tubeR, tubeR, 0.85, 16), steelMat));
  post2.position.set(-1.30, 0.68 + 0.425, railZ);
  const topBar = addShadows(new Mesh(new CylinderGeometry(tubeR, tubeR, 0.72, 16), steelMat));
  topBar.rotation.z = Math.PI / 2 - 0.16;
  topBar.position.set(-1.64, deckY + 0.56, railZ);
  railGroup.add(post1, post2, topBar);
  group.add(railGroup);

  // --- 6. Two Poolside Sun Loungers & Side Table (-Z deck) ---
  for (const xCenter of [-0.9, 1.0]) {
    const lounger = new Group();
    lounger.position.set(xCenter, deckY, -2.84);
    const frame = addShadows(new Mesh(new RoundedBoxGeometry(1.26, 0.12, 0.76, 2, 0.02), woodMat));
    frame.position.y = 0.22;
    const cushion = addShadows(new Mesh(new RoundedBoxGeometry(1.18, 0.08, 0.68, 2, 0.02), fabricMat));
    cushion.position.y = 0.31;
    const backrest = addShadows(new Mesh(new RoundedBoxGeometry(0.45, 0.08, 0.68, 2, 0.02), fabricMat));
    backrest.position.set(-0.46, 0.46, 0);
    backrest.rotation.z = -0.58;
    const towel = addShadows(new Mesh(new RoundedBoxGeometry(0.36, 0.025, 0.66, 2, 0.008), accentBlueMat));
    towel.position.set(0.24, 0.36, 0);
    for (const lx of [-0.52, 0.52]) {
      for (const lz of [-0.30, 0.30]) {
        const leg = addShadows(new Mesh(new CylinderGeometry(0.024, 0.02, 0.18, 12), woodMat));
        leg.position.set(lx, 0.09, lz);
        lounger.add(leg);
      }
    }
    lounger.add(frame, cushion, backrest, towel);
    group.add(lounger);
  }

  // Small side table between loungers
  const table = new Group();
  table.position.set(0.05, deckY, -2.79);
  const tableTop = addShadows(new Mesh(new CylinderGeometry(0.23, 0.23, 0.04, 24), woodMat));
  tableTop.position.y = 0.42;
  const tableStem = addShadows(new Mesh(new CylinderGeometry(0.035, 0.045, 0.40, 16), planterMat));
  tableStem.position.y = 0.20;
  const tableBase = addShadows(new Mesh(new CylinderGeometry(0.16, 0.18, 0.03, 20), planterMat));
  tableBase.position.y = 0.015;
  table.add(tableTop, tableStem, tableBase);
  group.add(table);

  // --- 7. Four Architectural Corner Planters with Stylized Plants ---
  const planterCorners: [number, number][] = [
    [-4.4, -3.7],
    [4.4, -3.7],
    [-4.4, 3.7],
    [4.4, 3.7],
  ];
  for (const [px, pz] of planterCorners) {
    const planter = new Group();
    planter.position.set(px, deckY, pz);
    const pot = addShadows(new Mesh(new RoundedBoxGeometry(0.82, 0.54, 0.82, 2, 0.03), planterMat));
    pot.position.y = 0.27;
    const soil = new Mesh(new BoxGeometry(0.72, 0.04, 0.72), darkEarthMat);
    soil.position.y = 0.53;
    const bush1 = addShadows(new Mesh(new SphereGeometry(0.36, 16, 14), foliageMat));
    bush1.position.set(0, 0.80, 0);
    bush1.scale.set(1.0, 1.15, 1.0);
    const bush2 = addShadows(new Mesh(new SphereGeometry(0.24, 14, 12), foliageLightMat));
    bush2.position.set(0.20, 0.74, 0.14);
    const bush3 = addShadows(new Mesh(new SphereGeometry(0.22, 14, 12), foliageLightMat));
    bush3.position.set(-0.18, 0.72, -0.15);
    planter.add(pot, soil, bush1, bush2, bush3);
    group.add(planter);
  }

  // Poolside decorative life ring resting on the back wall
  const ring = addShadows(new Mesh(new TorusGeometry(0.24, 0.065, 14, 28), new MeshStandardMaterial({ color: 0xf05d4f, roughness: 0.45 })));
  ring.position.set(-3.1, deckY + 0.95, -deckHalfZ + 0.08);
  group.add(ring);

  scene.add(group);

  return {
    group,
    sun,
    dispose() {
      group.removeFromParent();
      const geos = new Set<object>();
      const mats = new Set<object>();
      group.traverse((obj) => {
        if (!(obj instanceof Mesh)) return;
        if (!geos.has(obj.geometry)) {
          obj.geometry.dispose();
          geos.add(obj.geometry);
        }
        const mList = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mList) {
          if (!mats.has(m)) {
            m.dispose();
            mats.add(m);
          }
        }
      });
      for (const tex of textures) tex.dispose();
      for (const fn of disposables) fn();
    },
  };
}
