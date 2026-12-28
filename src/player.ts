import {
  BoxGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  Vector3,
} from 'three';
import type { PrimitiveSet } from './engine/index.js';
import {
  DECK_OBSTACLES,
  POOL,
  POOL_STEPS,
  WALKABLE_PLATFORMS,
  isInsidePoolXZ,
  sampleFloorHeight,
  type BoxRegion,
} from './poolConfig.js';

export interface PlayerInput {
  forward: number; // -1..1
  right: number; // -1..1
  jump: boolean;
  sprint: boolean;
  dive: boolean;
  cannonball: boolean;
}

export interface PlayerStateSnapshot {
  readonly inWater: boolean;
  readonly swimming: boolean;
  readonly onDivingBoard: boolean;
  readonly speed: number;
}

const PLAYER_RADIUS = 0.21;
const WALL_CLEARANCE = 0.24;
const GRAVITY = 9.81;
const BASE_HIP_Y = 0.43;

/**
 * Playable, articulated 3D explorer character that walks on the deck and steps,
 * dives from the springboard, wades/swims with buoyancy and drag, and drives
 * three swept GPU PrimitiveSet capsules to physically splash and displace water.
 */
export class PlayerController {
  readonly root = new Group();
  readonly position = new Vector3(-2.65, POOL.deckY, 0.0);
  readonly velocity = new Vector3();

  /** Facing yaw in radians (0 = +Z, +PI/2 = +X). */
  yaw = Math.PI / 2;

  private readonly bodyPivot = new Group();
  private readonly torsoMeshGroup = new Group();
  private readonly headGroup = new Group();
  private readonly leftArmPivot = new Group();
  private readonly rightArmPivot = new Group();
  private readonly leftLegPivot = new Group();
  private readonly rightLegPivot = new Group();

  // Anchor nodes tracked by PrimitiveSet.attach() for GPU fluid collision
  private readonly torsoColliderAnchor = new Object3D();
  private readonly leftLegColliderAnchor = new Object3D();
  private readonly rightLegColliderAnchor = new Object3D();

  private grounded = true;
  private inWater = false;
  private swimming = false;
  private cannonballActive = false;
  private animPhase = 0;
  private jumpWasPressed = false;
  private cannonballWasPressed = false;
  private readonly geometries: { dispose(): void }[] = [];
  private readonly materials: { dispose(): void }[] = [];

  constructor() {
    this.root.name = 'PlayerExplorer';
    this.buildCharacterMesh();
    this.reset();
  }

  reset(): void {
    this.position.set(-2.65, POOL.deckY, 0.0);
    this.velocity.set(0, 0, 0);
    this.yaw = Math.PI / 2; // Facing the pool steps
    this.grounded = true;
    this.inWater = false;
    this.swimming = false;
    this.cannonballActive = false;
    this.animPhase = 0;
    this.bodyPivot.position.y = BASE_HIP_Y;
    this.bodyPivot.rotation.set(0, 0, 0);
    this.leftLegPivot.rotation.set(0, 0, 0);
    this.rightLegPivot.rotation.set(0, 0, 0);
    this.leftArmPivot.rotation.set(0, 0, 0.12);
    this.rightArmPivot.rotation.set(0, 0, -0.12);
    this.syncTransform();
  }

  get state(): PlayerStateSnapshot {
    const onDivingBoard =
      this.position.x > 1.25 &&
      this.position.x < 2.85 &&
      Math.abs(this.position.z) < 0.4 &&
      this.position.y >= 1.28;
    return {
      inWater: this.inWater,
      swimming: this.swimming,
      onDivingBoard,
      speed: Math.hypot(this.velocity.x, this.velocity.z),
    };
  }

  /**
   * Registers the player's body and leg capsules in a dedicated PrimitiveSet
   * so PBF water particles collide with and are swept by the player's motion,
   * and FluidSurfaceRenderer cleanly carves the water around the player.
   */
  attachToColliders(colliders: PrimitiveSet): void {
    this.root.updateMatrixWorld(true);
    const friction = { muS: 0.14, muK: 0.08 };

    // Main torso/hip capsule (vertical in rest pose)
    const torsoSlot = colliders.addCapsule(
      new Vector3(0, -0.22, 0),
      new Vector3(0, 0.22, 0),
      0.185,
      friction,
    );
    colliders.attach(torsoSlot, this.torsoColliderAnchor);

    // Left & right swinging leg capsules
    const leftLegSlot = colliders.addCapsule(
      new Vector3(0, -0.14, 0),
      new Vector3(0, 0.14, 0),
      0.085,
      friction,
    );
    colliders.attach(leftLegSlot, this.leftLegColliderAnchor);

    const rightLegSlot = colliders.addCapsule(
      new Vector3(0, -0.14, 0),
      new Vector3(0, 0.14, 0),
      0.085,
      friction,
    );
    colliders.attach(rightLegSlot, this.rightLegColliderAnchor);
  }

  /**
   * Advances player kinematics by a fixed timestep `dt` (1/60 s) so
   * PrimitiveSet computes exact, jitter-free surface velocities.
   */
  update(dt: number, input: PlayerInput, cameraYaw: number): void {
    const insidePool = isInsidePoolXZ(this.position.x, this.position.z, 0.04);
    const submergedDepth = insidePool ? Math.max(0, POOL.waterLevel - this.position.y) : 0;
    this.inWater = submergedDepth > 0.06;
    this.swimming = submergedDepth > 0.36;

    // Camera-relative horizontal movement direction
    const moveDir = new Vector3();
    if (Math.abs(input.forward) > 1e-3 || Math.abs(input.right) > 1e-3) {
      const sinY = Math.sin(cameraYaw);
      const cosY = Math.cos(cameraYaw);
      // Camera forward on XZ is (-sinY, -cosY); right is (cosY, -sinY)
      moveDir.set(
        -sinY * input.forward + cosY * input.right,
        0,
        -cosY * input.forward - sinY * input.right,
      );
      if (moveDir.lengthSq() > 1e-5) moveDir.normalize();
    }

    // Target speed & acceleration depend on whether wading/swimming or on dry deck
    const maxSpeed = this.swimming
      ? input.sprint
        ? 2.15
        : 1.45
      : this.inWater
        ? input.sprint
          ? 2.35
          : 1.65
        : input.sprint
          ? 3.45
          : 2.15;

    const accel = this.grounded ? 18.0 : this.inWater ? 8.5 : 6.0;
    const targetVx = moveDir.x * maxSpeed;
    const targetVz = moveDir.z * maxSpeed;
    const blend = 1 - Math.exp(-accel * dt);
    this.velocity.x += (targetVx - this.velocity.x) * blend;
    this.velocity.z += (targetVz - this.velocity.z) * blend;

    // Smoothly turn character toward movement direction
    if (moveDir.lengthSq() > 1e-4) {
      const targetYaw = Math.atan2(moveDir.x, moveDir.z);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * (1 - Math.exp(-12 * dt));
    }

    const jumpJustPressed = input.jump && !this.jumpWasPressed;
    const cannonballJustPressed = input.cannonball && !this.cannonballWasPressed;
    this.jumpWasPressed = input.jump;
    this.cannonballWasPressed = input.cannonball;

    // Vertical forces: gravity + water buoyancy + swim/jump controls
    if (this.inWater) {
      // Buoyancy keeps head & upper shoulders comfortably above the waterline when treading water
      const targetFloatY = POOL.waterLevel - 0.56;
      const depthBelowFloat = targetFloatY - this.position.y;
      const submersion = Math.min(1, submergedDepth / 0.65);
      const buoyancyAccel = GRAVITY * (0.82 + 0.52 * submersion) + Math.max(-1.5, depthBelowFloat * 9.5);
      this.velocity.y += (buoyancyAccel - GRAVITY) * dt;

      // Water hydrodynamic drag
      const waterDragY = Math.exp(-4.5 * dt);
      this.velocity.y *= waterDragY;

      if (input.jump) {
        if (this.grounded && submergedDepth < 0.34) {
          if (jumpJustPressed) {
            this.velocity.y = 4.2;
            this.grounded = false;
          }
        } else {
          // Swim upward or leap out onto the pool rim
          const nearEdge =
            Math.abs(this.position.x) > POOL.halfX - 0.42 ||
            Math.abs(this.position.z) > POOL.halfZ - 0.42;
          if (nearEdge && submergedDepth < 0.55) {
            this.velocity.y = Math.max(this.velocity.y, 4.1);
          } else {
            this.velocity.y += 12.5 * dt;
            this.velocity.y = Math.min(this.velocity.y, 2.3);
          }
        }
      }

      if (input.dive) {
        this.velocity.y -= 13.5 * dt;
        this.velocity.y = Math.max(this.velocity.y, -2.5);
      }

      if (this.velocity.y > -1.0) this.cannonballActive = false;
    } else {
      // Dry land / airborne gravity
      this.velocity.y -= GRAVITY * dt;
      if (this.grounded && jumpJustPressed) {
        this.velocity.y = 4.65;
        this.grounded = false;
        this.cannonballActive = false;
      } else if (this.grounded && cannonballJustPressed) {
        // Big cannonball dive!
        this.velocity.y = 5.4;
        this.velocity.x += Math.sin(this.yaw) * 1.45;
        this.velocity.z += Math.cos(this.yaw) * 1.45;
        this.grounded = false;
        this.cannonballActive = true;
      }
    }

    // Integrate position
    const prevY = this.position.y;
    this.position.addScaledVector(this.velocity, dt);

    // Smooth stair step-up from top submerged step onto the -X deck
    if (
      prevY >= 0.64 &&
      prevY < POOL.deckY - 0.02 &&
      moveDir.x < -0.25 &&
      this.position.x <= -POOL.halfX + WALL_CLEARANCE + 0.04 &&
      Math.abs(this.position.z) < POOL.halfZ - WALL_CLEARANCE + 0.05
    ) {
      this.position.y = POOL.deckY;
      this.position.x = -POOL.halfX - 0.14;
      this.velocity.y = Math.max(0, this.velocity.y);
      this.grounded = true;
    }

    // Resolve horizontal courtyard, pool wall, step riser, and furniture collisions
    this.resolveHorizontalCollisions(prevY, moveDir);

    // Resolve vertical floor / step / diving-board grounding
    const floorY = sampleFloorHeight(
      this.position.x,
      this.position.z,
      this.position.y,
      PLAYER_RADIUS,
    );
    if (this.position.y <= floorY) {
      this.position.y = floorY;
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.grounded = true;
      this.cannonballActive = false;
    } else {
      this.grounded = false;
    }

    // Re-enforce inner pool wall clearance whenever feet are below deck level (prevents leg clipping)
    if (this.position.y < POOL.deckY - 0.03) {
      const innerX = POOL.halfX - WALL_CLEARANCE;
      const innerZ = POOL.halfZ - WALL_CLEARANCE;
      if (Math.abs(this.position.x) > innerX) {
        this.position.x = Math.sign(this.position.x) * innerX;
        this.velocity.x *= 0.2;
      }
      if (Math.abs(this.position.z) > innerZ) {
        this.position.z = Math.sign(this.position.z) * innerZ;
        this.velocity.z *= 0.2;
      }
    }

    // Update procedural character animation & world matrices
    this.updateAnimation(dt);
    this.syncTransform();
  }

  private resolveHorizontalCollisions(prevY: number, moveDir: Vector3): void {
    // 1. Courtyard outer perimeter
    const maxX = POOL.deckHalfX - WALL_CLEARANCE - 0.08;
    const maxZ = POOL.deckHalfZ - WALL_CLEARANCE - 0.08;
    this.position.x = Math.max(-maxX, Math.min(maxX, this.position.x));
    this.position.z = Math.max(-maxZ, Math.min(maxZ, this.position.z));

    // 2. Keep player strictly inside inner concrete pool walls whenever below deck height (including top step!)
    if (prevY < POOL.deckY - 0.03) {
      const innerX = POOL.halfX - WALL_CLEARANCE;
      const innerZ = POOL.halfZ - WALL_CLEARANCE;
      if (Math.abs(this.position.x) > innerX) {
        this.position.x = Math.sign(this.position.x) * innerX;
        this.velocity.x *= 0.2;
      }
      if (Math.abs(this.position.z) > innerZ) {
        this.position.z = Math.sign(this.position.z) * innerZ;
        this.velocity.z *= 0.2;
      }
    }

    // 3. Submerged pool steps: smoothly climb stair risers or keep legs clear of vertical faces
    for (const step of POOL_STEPS) {
      if (this.position.y < step.maxY - 0.02) {
        const riserHeight = step.maxY - this.position.y;
        const approachingStep =
          riserHeight <= 0.30 &&
          moveDir.x < -0.15 &&
          this.position.x <= step.maxX + WALL_CLEARANCE &&
          this.position.x >= step.minX - 0.05 &&
          Math.abs(this.position.z) < POOL.halfZ - WALL_CLEARANCE + 0.05;
        if (approachingStep) {
          this.position.y = step.maxY;
          this.position.x = Math.min(this.position.x, step.maxX - 0.06);
          if (this.velocity.y < 0) this.velocity.y = 0;
        } else {
          this.pushOutOfBoxXZ(step, WALL_CLEARANCE);
        }
      }
    }

    // 4. Push against elevated diving platform support if walking beneath it on deck
    for (const plat of WALKABLE_PLATFORMS) {
      if (prevY + 0.28 < plat.maxY && prevY < plat.minY + 0.15) {
        this.pushOutOfBoxXZ(plat, WALL_CLEARANCE);
      }
    }

    // 5. Deck furniture & corner planters
    if (this.position.y >= POOL.deckY - 0.15) {
      for (const box of DECK_OBSTACLES) {
        this.pushOutOfBoxXZ(box, WALL_CLEARANCE);
      }
    }
  }

  private pushOutOfBoxXZ(box: BoxRegion, radius: number): void {
    const closestX = Math.max(box.minX, Math.min(this.position.x, box.maxX));
    const closestZ = Math.max(box.minZ, Math.min(this.position.z, box.maxZ));
    const dx = this.position.x - closestX;
    const dz = this.position.z - closestZ;
    const distSq = dx * dx + dz * dz;
    if (distSq >= radius * radius) return;

    if (distSq > 1e-8) {
      const dist = Math.sqrt(distSq);
      const push = radius - dist;
      this.position.x += (dx / dist) * push;
      this.position.z += (dz / dist) * push;
    } else {
      // Center is inside box; eject along nearest face
      const penLeft = Math.abs(this.position.x - box.minX);
      const penRight = Math.abs(box.maxX - this.position.x);
      const penFront = Math.abs(this.position.z - box.minZ);
      const penBack = Math.abs(box.maxZ - this.position.z);
      const minPen = Math.min(penLeft, penRight, penFront, penBack);
      if (minPen === penLeft) this.position.x = box.minX - radius;
      else if (minPen === penRight) this.position.x = box.maxX + radius;
      else if (minPen === penFront) this.position.z = box.minZ - radius;
      else this.position.z = box.maxZ + radius;
    }
  }

  private updateAnimation(dt: number): void {
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const rate = this.swimming ? 7.5 : 3.2 + horizSpeed * 3.1;
    this.animPhase += dt * (horizSpeed > 0.08 || this.swimming ? rate : 2.2);

    const smooth = 1 - Math.exp(-12 * dt);

    if (this.cannonballActive) {
      // Tucked cannonball pose in midair!
      this.bodyPivot.rotation.x += (0.55 - this.bodyPivot.rotation.x) * smooth;
      this.bodyPivot.position.y += (BASE_HIP_Y - 0.08 - this.bodyPivot.position.y) * smooth;
      this.leftLegPivot.rotation.x += (-1.35 - this.leftLegPivot.rotation.x) * smooth;
      this.rightLegPivot.rotation.x += (-1.35 - this.rightLegPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.x += (-1.1 - this.leftArmPivot.rotation.x) * smooth;
      this.rightArmPivot.rotation.x += (-1.1 - this.rightArmPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.z += (0.35 - this.leftArmPivot.rotation.z) * smooth;
      this.rightArmPivot.rotation.z += (-0.35 - this.rightArmPivot.rotation.z) * smooth;
    } else if (this.swimming) {
      // Gentle forward swim lean + flutter kicks + paddling arms (keeps head above water)
      const swimTilt = Math.min(0.42, 0.08 + horizSpeed * 0.22);
      const kick = Math.sin(this.animPhase * 1.4) * (0.45 + Math.min(0.4, horizSpeed * 0.2));
      const stroke = Math.sin(this.animPhase * 0.85);
      this.bodyPivot.rotation.x += (swimTilt - this.bodyPivot.rotation.x) * smooth;
      this.bodyPivot.position.y +=
        (BASE_HIP_Y + Math.sin(this.animPhase * 0.6) * 0.025 - this.bodyPivot.position.y) * smooth;
      this.leftLegPivot.rotation.x += (kick - this.leftLegPivot.rotation.x) * smooth;
      this.rightLegPivot.rotation.x += (-kick - this.rightLegPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.x += (-0.65 + stroke * 0.65 - this.leftArmPivot.rotation.x) * smooth;
      this.rightArmPivot.rotation.x +=
        (-0.65 - stroke * 0.65 - this.rightArmPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.z += (0.42 - this.leftArmPivot.rotation.z) * smooth;
      this.rightArmPivot.rotation.z += (-0.42 - this.rightArmPivot.rotation.z) * smooth;
    } else if (!this.grounded) {
      // Normal jump pose
      this.bodyPivot.rotation.x += (0.12 - this.bodyPivot.rotation.x) * smooth;
      this.bodyPivot.position.y += (BASE_HIP_Y - this.bodyPivot.position.y) * smooth;
      this.leftLegPivot.rotation.x += (0.35 - this.leftLegPivot.rotation.x) * smooth;
      this.rightLegPivot.rotation.x += (-0.28 - this.rightLegPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.x += (-0.55 - this.leftArmPivot.rotation.x) * smooth;
      this.rightArmPivot.rotation.x += (-0.55 - this.rightArmPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.z += (0.55 - this.leftArmPivot.rotation.z) * smooth;
      this.rightArmPivot.rotation.z += (-0.55 - this.rightArmPivot.rotation.z) * smooth;
    } else {
      // Walk / run / idle pose
      const stride = Math.min(1, horizSpeed / 2.2);
      const swing = Math.sin(this.animPhase) * 0.68 * stride;
      const bob = Math.abs(Math.sin(this.animPhase)) * 0.032 * stride;
      const lean = stride * 0.14;
      this.bodyPivot.rotation.x += (lean - this.bodyPivot.rotation.x) * smooth;
      this.bodyPivot.position.y += (BASE_HIP_Y + bob - this.bodyPivot.position.y) * smooth;
      this.leftLegPivot.rotation.x += (swing - this.leftLegPivot.rotation.x) * smooth;
      this.rightLegPivot.rotation.x += (-swing - this.rightLegPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.x += (-swing * 0.85 - this.leftArmPivot.rotation.x) * smooth;
      this.rightArmPivot.rotation.x += (swing * 0.85 - this.rightArmPivot.rotation.x) * smooth;
      this.leftArmPivot.rotation.z += (0.12 - this.leftArmPivot.rotation.z) * smooth;
      this.rightArmPivot.rotation.z += (-0.12 - this.rightArmPivot.rotation.z) * smooth;
    }
  }

  private syncTransform(): void {
    this.root.position.copy(this.position);
    this.root.rotation.y = this.yaw;
    this.root.updateMatrixWorld(true);
  }

  private buildCharacterMesh(): void {
    const trackGeo = <T extends { dispose(): void }>(g: T): T => {
      this.geometries.push(g);
      return g;
    };
    const trackMat = <T extends { dispose(): void }>(m: T): T => {
      this.materials.push(m);
      return m;
    };

    const skinMat = trackMat(new MeshStandardMaterial({ color: 0xf4c7a1, roughness: 0.65, metalness: 0.02 }));
    const shirtMat = trackMat(new MeshStandardMaterial({ color: 0x1b6ca8, roughness: 0.58, metalness: 0.04 }));
    const stripeMat = trackMat(new MeshStandardMaterial({ color: 0xf6f9fc, roughness: 0.6, metalness: 0.02 }));
    const shortsMat = trackMat(new MeshStandardMaterial({ color: 0xf06543, roughness: 0.62, metalness: 0.03 }));
    const hairMat = trackMat(new MeshStandardMaterial({ color: 0x2b2d38, roughness: 0.78, metalness: 0.04 }));
    const goggleFrameMat = trackMat(new MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.25 }));
    const goggleLensMat = trackMat(new MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.12, metalness: 0.35 }));

    const makeMesh = (geo: Parameters<typeof trackGeo>[0], mat: MeshStandardMaterial) => {
      const m = new Mesh(geo as never, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };

    this.bodyPivot.position.y = BASE_HIP_Y;
    this.root.add(this.bodyPivot);

    // Torso & swim shorts
    const torso = makeMesh(trackGeo(new CapsuleGeometry(0.145, 0.24, 8, 16)), shirtMat);
    torso.position.y = 0.22;
    this.torsoMeshGroup.add(torso);

    const chestBand = makeMesh(trackGeo(new CylinderGeometry(0.148, 0.148, 0.055, 16)), stripeMat);
    chestBand.position.y = 0.25;
    this.torsoMeshGroup.add(chestBand);

    const hips = makeMesh(trackGeo(new CylinderGeometry(0.142, 0.135, 0.14, 16)), shortsMat);
    hips.position.y = 0.04;
    this.torsoMeshGroup.add(hips);

    // Torso collider anchor sits centered on torso/hips
    this.torsoColliderAnchor.position.set(0, 0.18, 0);
    this.torsoMeshGroup.add(this.torsoColliderAnchor);
    this.bodyPivot.add(this.torsoMeshGroup);

    // Head + hair + swim goggles
    this.headGroup.position.set(0, 0.50, 0);
    const head = makeMesh(trackGeo(new SphereGeometry(0.135, 18, 16)), skinMat);
    this.headGroup.add(head);

    const hairCap = makeMesh(
      trackGeo(new SphereGeometry(0.141, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.54)),
      hairMat,
    );
    hairCap.position.y = 0.015;
    hairCap.rotation.x = -0.18;
    this.headGroup.add(hairCap);

    // Goggle strap & lenses resting on forehead/brow
    const strap = makeMesh(trackGeo(new CylinderGeometry(0.141, 0.141, 0.028, 20)), goggleFrameMat);
    strap.position.y = 0.032;
    this.headGroup.add(strap);

    for (const side of [-1, 1]) {
      const rim = makeMesh(trackGeo(new CylinderGeometry(0.038, 0.038, 0.028, 14)), goggleFrameMat);
      rim.rotation.x = Math.PI / 2;
      rim.position.set(side * 0.048, 0.035, 0.125);
      const lens = makeMesh(trackGeo(new CylinderGeometry(0.030, 0.030, 0.032, 14)), goggleLensMat);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(side * 0.048, 0.035, 0.127);
      this.headGroup.add(rim, lens);
    }
    this.bodyPivot.add(this.headGroup);

    // Arms
    const armGeo = trackGeo(new CapsuleGeometry(0.046, 0.24, 6, 12));
    const sleeveGeo = trackGeo(new CylinderGeometry(0.052, 0.048, 0.10, 12));
    for (const [side, pivot] of [
      [-1, this.leftArmPivot],
      [1, this.rightArmPivot],
    ] as const) {
      pivot.position.set(side * 0.195, 0.34, 0);
      const sleeve = makeMesh(sleeveGeo, shirtMat);
      sleeve.position.y = -0.05;
      const arm = makeMesh(armGeo, skinMat);
      arm.position.y = -0.17;
      pivot.add(sleeve, arm);
      this.bodyPivot.add(pivot);
    }

    // Legs (with collider anchors)
    const legGeo = trackGeo(new CapsuleGeometry(0.058, 0.24, 6, 12));
    const shortLegGeo = trackGeo(new CylinderGeometry(0.068, 0.064, 0.12, 12));
    const footGeo = trackGeo(new BoxGeometry(0.09, 0.055, 0.15));
    for (const [side, pivot, anchor] of [
      [-1, this.leftLegPivot, this.leftLegColliderAnchor],
      [1, this.rightLegPivot, this.rightLegColliderAnchor],
    ] as const) {
      pivot.position.set(side * 0.082, 0.0, 0);
      const shortLeg = makeMesh(shortLegGeo, shortsMat);
      shortLeg.position.y = -0.06;
      const leg = makeMesh(legGeo, skinMat);
      leg.position.y = -0.22;
      const foot = makeMesh(footGeo, skinMat);
      foot.position.set(0, -0.40, 0.03);
      anchor.position.set(0, -0.22, 0);
      pivot.add(shortLeg, leg, foot, anchor);
      this.bodyPivot.add(pivot);
    }
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }
}
