import type { Camera } from '../../../camera/Camera';
import type { RendererConfig } from '../../config/RendererConfig';
import type { MeshGeometry } from '../../mesh/MeshTypes';
import type { Mat4, RenderScene, SceneInstancedMesh } from '../../mesh/SceneTypes';
import { VERTEX_STRIDE_BYTES } from '../../mesh/MeshTypes';
import type { RenderLight } from '../../lights/LightTypes';
import { buildDirectionalCascades } from '../../shadows/DirectionalShadowCascades';
import { resolveShadowSettings } from '../../shadows/ShadowConfiguration';
import { buildSpotPointShadowAtlasPlan } from '../../shadows/SpotPointShadowMapping';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { SHADOW_FRAGMENT_SHADER } from '../shaders/shadow.frag.glsl';
import { SHADOW_VERTEX_SHADER } from '../shaders/shadow.vert.glsl';
import { SHADOW_INSTANCED_VERTEX_SHADER } from '../shaders/shadow-instanced.vert.glsl';

type CachedGeometry = {
  vao: WebGLVertexArrayObject;
  vertexBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  indexCount: number;
  version: number;
};

type Uniforms = {
  lightViewProjection: WebGLUniformLocation;
  model: WebGLUniformLocation;
};

type InstancedUniforms = {
  lightViewProjection: WebGLUniformLocation;
};

type CachedInstanceTransforms = {
  buffer: WebGLBuffer;
  count: number;
  data: Float32Array;
  lastSeenVersion?: number;
};

export type DirectionalCascadeRender = {
  index: number;
  near: number;
  far: number;
  lightViewProjection: Float32Array;
};

export type SpotPointShadowRenderEntry = {
  lightId: number;
  projection: 'spot' | 'point-face';
  faceIndex: number;
  lightViewProjection: Float32Array;
  uvRect: [number, number, number, number];
};

const IDENTITY_MAT4: Mat4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const selectMaterialForInstance = (instancedMesh: SceneInstancedMesh, instanceIndex: number) => {
  const table = instancedMesh.instanceMaterials;
  if (!table || table.length === 0) {
    return instancedMesh.material;
  }
  const materialIndex = instancedMesh.instanceMaterialIndices?.[instanceIndex] ?? 0;
  const safeIndex = Math.max(0, Math.min(table.length - 1, materialIndex));
  return table[safeIndex] ?? instancedMesh.material;
};

const normalize = (value: [number, number, number]): [number, number, number] => {
  const length = Math.hypot(value[0], value[1], value[2]);
  if (length <= 0.000001) {
    return [0, 1, 0];
  }
  return [value[0] / length, value[1] / length, value[2] / length];
};

const subtract = (
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] => {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
};

const add = (a: [number, number, number], b: [number, number, number]): [number, number, number] => {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
};

const scale = (a: [number, number, number], s: number): [number, number, number] => {
  return [a[0] * s, a[1] * s, a[2] * s];
};

const cross = (a: [number, number, number], b: [number, number, number]): [number, number, number] => {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
};

const dot = (a: [number, number, number], b: [number, number, number]): number => {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
};

const multiplyMat4 = (a: Float32Array, b: Float32Array): Float32Array => {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[column * 4 + row] =
        a[0 * 4 + row] * b[column * 4 + 0] +
        a[1 * 4 + row] * b[column * 4 + 1] +
        a[2 * 4 + row] * b[column * 4 + 2] +
        a[3 * 4 + row] * b[column * 4 + 3];
    }
  }
  return out;
};

const perspective = (fovYRadians: number, aspect: number, near: number, far: number): Float32Array => {
  const out = new Float32Array(16);
  const f = 1 / Math.tan(fovYRadians * 0.5);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = far / (near - far);
  out[11] = -1;
  out[14] = (far * near) / (near - far);
  return out;
};

const ortho = (
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
): Float32Array => {
  const out = new Float32Array(16);
  out[0] = 2 / (right - left);
  out[5] = 2 / (top - bottom);
  out[10] = 1 / (near - far);
  out[12] = (left + right) / (left - right);
  out[13] = (bottom + top) / (bottom - top);
  out[14] = near / (near - far);
  out[15] = 1;
  return out;
};

const lookAt = (
  eye: [number, number, number],
  target: [number, number, number],
  upHint: [number, number, number],
): Float32Array => {
  const forward = normalize(subtract(target, eye));
  const right = normalize(cross(forward, normalize(upHint)));
  const up = normalize(cross(right, forward));
  const out = new Float32Array(16);

  out[0] = right[0];
  out[1] = up[0];
  out[2] = -forward[0];
  out[3] = 0;

  out[4] = right[1];
  out[5] = up[1];
  out[6] = -forward[1];
  out[7] = 0;

  out[8] = right[2];
  out[9] = up[2];
  out[10] = -forward[2];
  out[11] = 0;

  out[12] = -dot(right, eye);
  out[13] = -dot(up, eye);
  out[14] = dot(forward, eye);
  out[15] = 1;

  return out;
};

const directionFromAngles = (azimuthDeg: number, elevationDeg: number): [number, number, number] => {
  const azimuth = (azimuthDeg * Math.PI) / 180;
  const elevation = (elevationDeg * Math.PI) / 180;
  const horizontal = Math.cos(elevation);
  return normalize([
    Math.cos(azimuth) * horizontal,
    -Math.sin(elevation),
    Math.sin(azimuth) * horizontal,
  ]);
};

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(max, Math.max(min, value));
};

export class ShadowAtlasPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly instancedProgram: WebGLProgram;
  private readonly uniforms: Uniforms;
  private readonly instancedUniforms: InstancedUniforms;

  private readonly geometryCache = new WeakMap<MeshGeometry, CachedGeometry>();
  private readonly instanceTransformCache = new WeakMap<SceneInstancedMesh, CachedInstanceTransforms>();
  private readonly allocatedGeometry = new Set<CachedGeometry>();
  private readonly allocatedInstanceTransforms = new Set<CachedInstanceTransforms>();

  private directionalFramebuffer: WebGLFramebuffer | null = null;
  private directionalDepthTexture: WebGLTexture | null = null;
  private directionalWidth = 1;
  private directionalHeight = 1;

  private atlasFramebuffer: WebGLFramebuffer | null = null;
  private atlasDepthTexture: WebGLTexture | null = null;
  private atlasSize = 1;

  private directionalCascades: DirectionalCascadeRender[] = [];
  private pointSpotEntries: SpotPointShadowRenderEntry[] = [];
  private currentLightViewProjection: Float32Array | null = null;
  // Cached inputs for the directional cascade matrices. When the next frame's
  // inputs match exactly, reuse the existing `directionalCascades` array
  // without rebuilding the cascade splits or per-cascade view/projection.
  private directionalCascadeCacheKey: {
    cascadeCount: number;
    near: number;
    far: number;
    cameraX: number;
    cameraY: number;
    cameraZ: number;
    forwardX: number;
    forwardY: number;
    forwardZ: number;
    lightDirX: number;
    lightDirY: number;
    lightDirZ: number;
  } | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = linkProgram(gl, SHADOW_VERTEX_SHADER, SHADOW_FRAGMENT_SHADER);
    this.instancedProgram = linkProgram(gl, SHADOW_INSTANCED_VERTEX_SHADER, SHADOW_FRAGMENT_SHADER);
    this.uniforms = {
      lightViewProjection: getUniformLocation(gl, this.program, 'uLightViewProjection'),
      model: getUniformLocation(gl, this.program, 'uModel'),
    };
    this.instancedUniforms = {
      lightViewProjection: getUniformLocation(gl, this.instancedProgram, 'uLightViewProjection'),
    };
  }

  resize(config: RendererConfig): void {
    const directionalWidth = Math.max(1, config.shadows.directionalResolution);
    const directionalHeight = Math.max(1, config.shadows.directionalResolution * config.shadows.cascadeCount);
    if (this.directionalWidth !== directionalWidth || this.directionalHeight !== directionalHeight || !this.directionalDepthTexture) {
      this.directionalWidth = directionalWidth;
      this.directionalHeight = directionalHeight;
      this.recreateDirectionalResources();
    }

    const atlasSize = Math.max(1, config.shadows.atlasSize);
    if (this.atlasSize !== atlasSize || !this.atlasDepthTexture) {
      this.atlasSize = atlasSize;
      this.recreateAtlasResources();
    }
  }

  render(scene: RenderScene | null, config: RendererConfig, camera: Camera): void {
    if (!scene || !config.shadows.enabled) {
      this.directionalCascades = [];
      this.directionalCascadeCacheKey = null;
      return;
    }
    this.resize(config);

    this.renderDirectionalCascades(scene, config, camera);
    this.renderSpotPointAtlas(scene, config);
  }

  getDirectionalDepthTexture(): WebGLTexture | null {
    return this.directionalDepthTexture;
  }

  getPointSpotAtlasDepthTexture(): WebGLTexture | null {
    return this.atlasDepthTexture;
  }

  getDirectionalCascades(): DirectionalCascadeRender[] {
    return this.directionalCascades;
  }

  getPrimaryDirectionalMatrix(): Float32Array | null {
    return this.directionalCascades[0]?.lightViewProjection ?? null;
  }

  getDirectionalMapSize(): { width: number; height: number } {
    return {
      width: this.directionalWidth,
      height: this.directionalHeight,
    };
  }

  getPointSpotEntries(): SpotPointShadowRenderEntry[] {
    return this.pointSpotEntries;
  }

  dispose(): void {
    const gl = this.gl;
    for (const cached of this.allocatedGeometry) {
      gl.deleteVertexArray(cached.vao);
      gl.deleteBuffer(cached.vertexBuffer);
      gl.deleteBuffer(cached.indexBuffer);
    }
    this.allocatedGeometry.clear();
    for (const cached of this.allocatedInstanceTransforms) {
      gl.deleteBuffer(cached.buffer);
    }
    this.allocatedInstanceTransforms.clear();

    if (this.directionalFramebuffer) {
      gl.deleteFramebuffer(this.directionalFramebuffer);
      this.directionalFramebuffer = null;
    }
    if (this.directionalDepthTexture) {
      gl.deleteTexture(this.directionalDepthTexture);
      this.directionalDepthTexture = null;
    }
    if (this.atlasFramebuffer) {
      gl.deleteFramebuffer(this.atlasFramebuffer);
      this.atlasFramebuffer = null;
    }
    if (this.atlasDepthTexture) {
      gl.deleteTexture(this.atlasDepthTexture);
      this.atlasDepthTexture = null;
    }
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.instancedProgram);
  }

  private renderDirectionalCascades(scene: RenderScene, config: RendererConfig, camera: Camera): void {
    if (!this.directionalFramebuffer || !this.directionalDepthTexture) {
      return;
    }
    const gl = this.gl;
    const settings = resolveShadowSettings(config.shadows);

    const lightDirection = scene.keyLightDirection
      ? normalize(scene.keyLightDirection)
      : directionFromAngles(config.globalIllumination.keyLightAzimuthDeg, config.globalIllumination.keyLightElevationDeg);

    const cameraLocation = camera.getDisplayLocation();
    const cameraForward = camera.displayForwardDir();
    const cameraNear = camera.getNear();
    const cameraFar = camera.getFar();
    const cascadeCount = config.shadows.cascadeCount;

    // Skip the cascade matrix rebuild when none of the inputs have changed.
    // The downstream draw loop still runs every frame; this only avoids the
    // split / lookAt / ortho / multiplyMat4 work and the array allocation.
    const cacheKey = this.directionalCascadeCacheKey;
    const cacheHit =
      cacheKey !== null &&
      cacheKey.cascadeCount === cascadeCount &&
      cacheKey.near === cameraNear &&
      cacheKey.far === cameraFar &&
      cacheKey.cameraX === cameraLocation[0] &&
      cacheKey.cameraY === cameraLocation[1] &&
      cacheKey.cameraZ === cameraLocation[2] &&
      cacheKey.forwardX === cameraForward[0] &&
      cacheKey.forwardY === cameraForward[1] &&
      cacheKey.forwardZ === cameraForward[2] &&
      cacheKey.lightDirX === lightDirection[0] &&
      cacheKey.lightDirY === lightDirection[1] &&
      cacheKey.lightDirZ === lightDirection[2] &&
      this.directionalCascades.length === cascadeCount;

    if (!cacheHit) {
      const cascades = buildDirectionalCascades({
        cascadeCount,
        nearPlane: cameraNear,
        farPlane: cameraFar,
        splitMode: 'practical',
        practicalLambda: 0.7,
      });
      this.directionalCascades = cascades.map((cascade) => {
        const radius = Math.max(3, cascade.radius * 2);
        const center = add(cameraLocation, scale(cameraForward, cascade.centerDepth));
        const eye = add(center, scale(lightDirection, -radius * 2));
        const view = lookAt(eye, center, [0, 1, 0]);
        const projection = ortho(-radius, radius, -radius, radius, 0.1, radius * 5);
        const lightViewProjection = multiplyMat4(projection, view);
        return {
          index: cascade.index,
          near: cascade.near,
          far: cascade.far,
          lightViewProjection,
        };
      });
      this.directionalCascadeCacheKey = {
        cascadeCount,
        near: cameraNear,
        far: cameraFar,
        cameraX: cameraLocation[0],
        cameraY: cameraLocation[1],
        cameraZ: cameraLocation[2],
        forwardX: cameraForward[0],
        forwardY: cameraForward[1],
        forwardZ: cameraForward[2],
        lightDirX: lightDirection[0],
        lightDirY: lightDirection[1],
        lightDirZ: lightDirection[2],
      };
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.directionalFramebuffer);
    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    const resolvedCascadeCount = Math.max(1, settings.directional.cascadeCount);
    const cascadeHeight = Math.max(1, Math.floor(this.directionalHeight / resolvedCascadeCount));
    if (this.directionalCascades.length === 0) {
      return;
    }

    for (const cascade of this.directionalCascades) {
      gl.viewport(
        0,
        cascade.index * cascadeHeight,
        this.directionalWidth,
        cascadeHeight,
      );
      gl.uniformMatrix4fv(this.uniforms.lightViewProjection, false, cascade.lightViewProjection);
      this.currentLightViewProjection = cascade.lightViewProjection;
      this.drawShadowCasters(scene);
    }
  }

  private renderSpotPointAtlas(scene: RenderScene, config: RendererConfig): void {
    if (!this.atlasFramebuffer || !this.atlasDepthTexture) {
      return;
    }

    const gl = this.gl;
    const plan = buildSpotPointShadowAtlasPlan(scene.lights, {
      atlasSize: config.shadows.atlasSize,
      spotResolution: config.shadows.spotResolution,
      pointResolution: config.shadows.pointResolution,
    });
    this.pointSpotEntries = [];

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.atlasFramebuffer);
    gl.useProgram(this.program);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.depthMask(true);
    gl.viewport(0, 0, this.atlasSize, this.atlasSize);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    const lightById = new Map<number, RenderLight>();
    for (const light of scene.lights) {
      lightById.set(light.id, light);
    }

    const pointFaceDirections: Array<{ dir: [number, number, number]; up: [number, number, number] }> = [
      { dir: [1, 0, 0], up: [0, -1, 0] },
      { dir: [-1, 0, 0], up: [0, -1, 0] },
      { dir: [0, 1, 0], up: [0, 0, 1] },
      { dir: [0, -1, 0], up: [0, 0, -1] },
      { dir: [0, 0, 1], up: [0, -1, 0] },
      { dir: [0, 0, -1], up: [0, -1, 0] },
    ];

    for (const slot of plan.slots) {
      const light = lightById.get(slot.request.lightId);
      if (!light || !light.castsShadows) {
        continue;
      }

      let lightViewProjection: Float32Array | null = null;
      if (light.type === 'spot') {
        const direction = normalize(light.direction);
        const eye = light.position;
        const target = add(light.position, direction);
        const view = lookAt(eye, target, [0, 1, 0]);
        const fov = clamp(Math.acos(clamp(light.outerConeCos, -1, 1)) * 2, 0.3, Math.PI - 0.1);
        const projection = perspective(fov, 1, 0.05, Math.max(0.5, light.range));
        lightViewProjection = multiplyMat4(projection, view);
      } else if (light.type === 'point') {
        const face = pointFaceDirections[slot.request.faceIndex] ?? pointFaceDirections[0];
        const eye = light.position;
        const target = add(light.position, face.dir);
        const view = lookAt(eye, target, face.up);
        const projection = perspective(Math.PI / 2, 1, 0.05, Math.max(0.5, light.range));
        lightViewProjection = multiplyMat4(projection, view);
      }

      if (!lightViewProjection) {
        continue;
      }

      gl.viewport(slot.x, slot.y, slot.size, slot.size);
      gl.uniformMatrix4fv(this.uniforms.lightViewProjection, false, lightViewProjection);
      this.currentLightViewProjection = lightViewProjection;
      this.drawShadowCasters(scene);

      this.pointSpotEntries.push({
        lightId: light.id,
        projection: slot.request.projection === 'spot' ? 'spot' : 'point-face',
        faceIndex: slot.request.faceIndex,
        lightViewProjection,
        uvRect: [
          slot.size / this.atlasSize,
          slot.size / this.atlasSize,
          slot.x / this.atlasSize,
          slot.y / this.atlasSize,
        ],
      });
    }
  }

  private drawShadowCasters(scene: RenderScene): void {
    for (const mesh of scene.meshes) {
      if (mesh.material.transparent || !mesh.material.castsShadows) {
        continue;
      }
      this.drawGeometry(mesh.geometry, mesh.transform ?? IDENTITY_MAT4);
    }

    if (!scene.instancedMeshes) {
      return;
    }

    for (const instancedMesh of scene.instancedMeshes) {
      if (instancedMesh.drawSource?.mode === 'gpuExternal') {
        continue;
      }
      if (this.canBatchInstancedMesh(instancedMesh)) {
        this.drawGeometryInstanced(instancedMesh);
        continue;
      }
      const count = instancedMesh.instanceTransforms.length;
      for (let index = 0; index < count; index += 1) {
        const material = selectMaterialForInstance(instancedMesh, index);
        if (material.transparent || !material.castsShadows) {
          continue;
        }
        this.drawGeometry(instancedMesh.geometry, instancedMesh.instanceTransforms[index] ?? IDENTITY_MAT4);
      }
    }
  }

  private drawGeometry(geometry: MeshGeometry, model: Mat4): void {
    const gl = this.gl;
    const cached = this.getOrCreateGeometry(geometry);
    gl.bindVertexArray(cached.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cached.indexBuffer);
    gl.uniformMatrix4fv(this.uniforms.model, false, model);
    gl.drawElements(gl.TRIANGLES, cached.indexCount, gl.UNSIGNED_INT, 0);
  }

  private canBatchInstancedMesh(instancedMesh: SceneInstancedMesh): boolean {
    const usesMaterialTable = Boolean(instancedMesh.instanceMaterials && instancedMesh.instanceMaterials.length > 0);
    const usesMaterialIndices = Boolean(instancedMesh.instanceMaterialIndices && instancedMesh.instanceMaterialIndices.length > 0);
    if (usesMaterialTable || usesMaterialIndices) {
      return false;
    }
    return !instancedMesh.material.transparent && instancedMesh.material.castsShadows;
  }

  private drawGeometryInstanced(instancedMesh: SceneInstancedMesh): void {
    const gl = this.gl;
    const cachedGeometry = this.getOrCreateGeometry(instancedMesh.geometry);
    const cachedTransforms = this.getOrCreateInstanceTransforms(instancedMesh);
    if (cachedTransforms.count <= 0) {
      return;
    }

    gl.useProgram(this.instancedProgram);
    if (this.currentLightViewProjection) {
      gl.uniformMatrix4fv(this.instancedUniforms.lightViewProjection, false, this.currentLightViewProjection);
    }

    gl.bindVertexArray(cachedGeometry.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cachedGeometry.indexBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, cachedTransforms.buffer);
    for (let column = 0; column < 4; column += 1) {
      const location = 3 + column;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 64, column * 16);
      gl.vertexAttribDivisor(location, 1);
    }

    gl.drawElementsInstanced(gl.TRIANGLES, cachedGeometry.indexCount, gl.UNSIGNED_INT, 0, cachedTransforms.count);

    for (let column = 0; column < 4; column += 1) {
      gl.vertexAttribDivisor(3 + column, 0);
    }

    gl.useProgram(this.program);
  }

  private getOrCreateInstanceTransforms(instancedMesh: SceneInstancedMesh): CachedInstanceTransforms {
    const requiredCount = instancedMesh.instanceTransforms.length;
    const requiredFloats = requiredCount * 16;
    let cached = this.instanceTransformCache.get(instancedMesh);
    if (!cached) {
      const buffer = this.createBuffer();
      cached = {
        buffer,
        count: 0,
        data: new Float32Array(Math.max(16, requiredFloats)),
      };
      this.instanceTransformCache.set(instancedMesh, cached);
      this.allocatedInstanceTransforms.add(cached);
    }

    const gl = this.gl;
    // The buffer must be bound before the caller sets up its instanced vertex
    // attribute pointers, regardless of whether we re-upload the data.
    gl.bindBuffer(gl.ARRAY_BUFFER, cached.buffer);

    const version = instancedMesh.version;
    if (
      version !== undefined &&
      cached.lastSeenVersion === version &&
      cached.count === requiredCount
    ) {
      return cached;
    }

    if (cached.data.length < requiredFloats) {
      cached.data = new Float32Array(requiredFloats);
    }

    for (let index = 0; index < requiredCount; index += 1) {
      const transform = instancedMesh.instanceTransforms[index] ?? IDENTITY_MAT4;
      cached.data.set(transform, index * 16);
    }
    cached.count = requiredCount;
    cached.lastSeenVersion = version;

    gl.bufferData(gl.ARRAY_BUFFER, cached.data.subarray(0, requiredFloats), gl.DYNAMIC_DRAW);
    return cached;
  }

  private recreateDirectionalResources(): void {
    const gl = this.gl;
    if (this.directionalFramebuffer) {
      gl.deleteFramebuffer(this.directionalFramebuffer);
      this.directionalFramebuffer = null;
    }
    if (this.directionalDepthTexture) {
      gl.deleteTexture(this.directionalDepthTexture);
      this.directionalDepthTexture = null;
    }

    const framebuffer = gl.createFramebuffer();
    const depthTexture = gl.createTexture();
    if (!framebuffer || !depthTexture) {
      throw new Error('Failed to create directional shadow map resources.');
    }

    this.directionalFramebuffer = framebuffer;
    this.directionalDepthTexture = depthTexture;

    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      this.directionalWidth,
      this.directionalHeight,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0);
    gl.drawBuffers([]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Directional shadow framebuffer incomplete (status ${status}).`);
    }
  }

  private recreateAtlasResources(): void {
    const gl = this.gl;
    if (this.atlasFramebuffer) {
      gl.deleteFramebuffer(this.atlasFramebuffer);
      this.atlasFramebuffer = null;
    }
    if (this.atlasDepthTexture) {
      gl.deleteTexture(this.atlasDepthTexture);
      this.atlasDepthTexture = null;
    }

    const framebuffer = gl.createFramebuffer();
    const depthTexture = gl.createTexture();
    if (!framebuffer || !depthTexture) {
      throw new Error('Failed to create spot/point shadow atlas resources.');
    }
    this.atlasFramebuffer = framebuffer;
    this.atlasDepthTexture = depthTexture;

    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      this.atlasSize,
      this.atlasSize,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0);
    gl.drawBuffers([]);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Spot/point shadow atlas framebuffer incomplete (status ${status}).`);
    }
  }

  private getOrCreateGeometry(geometry: MeshGeometry): CachedGeometry {
    const version = geometry.version ?? 0;
    const cached = this.geometryCache.get(geometry);
    if (cached && cached.version === version) {
      return cached;
    }

    const gl = this.gl;
    const vao = cached?.vao ?? this.createVertexArray();
    const vertexBuffer = cached?.vertexBuffer ?? this.createBuffer();
    const indexBuffer = cached?.indexBuffer ?? this.createBuffer();

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    const next: CachedGeometry = {
      vao,
      vertexBuffer,
      indexBuffer,
      indexCount: geometry.indexCount,
      version,
    };

    if (cached) {
      this.allocatedGeometry.delete(cached);
    }
    this.allocatedGeometry.add(next);
    this.geometryCache.set(geometry, next);
    return next;
  }

  private createBuffer(): WebGLBuffer {
    const buffer = this.gl.createBuffer();
    if (!buffer) {
      throw new Error('Failed to allocate shadow pass buffer.');
    }
    return buffer;
  }

  private createVertexArray(): WebGLVertexArrayObject {
    const vao = this.gl.createVertexArray();
    if (!vao) {
      throw new Error('Failed to allocate shadow pass VAO.');
    }
    return vao;
  }
}
