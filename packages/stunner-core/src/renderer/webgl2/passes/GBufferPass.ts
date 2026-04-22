import type { Camera } from '../../../camera/Camera';
import type { RendererConfig } from '../../config/RendererConfig';
import type { PbrMaterial } from '../../mesh/MaterialTypes';
import type { MeshGeometry } from '../../mesh/MeshTypes';
import type { Mat4, RenderScene, SceneInstancedMesh } from '../../mesh/SceneTypes';
import { VERTEX_STRIDE_BYTES } from '../../mesh/MeshTypes';
import { linkProgram, getUniformLocation } from '../WebGl2ShaderLib';
import { GBUFFER_FRAGMENT_SHADER } from '../shaders/gbuffer.frag.glsl';
import { GBUFFER_VERTEX_SHADER } from '../shaders/gbuffer.vert.glsl';
import { GBUFFER_INSTANCED_VERTEX_SHADER } from '../shaders/gbuffer-instanced.vert.glsl';

type CachedGeometry = {
  vao: WebGLVertexArrayObject;
  vertexBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  indexCount: number;
  version: number;
};

type CachedTexture = {
  texture: WebGLTexture;
  url: string;
  /**
   * Sequence number bumped each time the entry is (re)allocated. The async
   * image loader captures the value at issue time and ignores its onload
   * callback if the entry has since been evicted, replaced, or the pass has
   * been disposed.
   */
  loadToken: number;
  /** Frame index of the most recent draw that touched this entry. */
  lastAccessFrame: number;
};

/**
 * Soft cap on retained material textures. Long-lived applications that swap
 * scenes (e.g. the demo's example switcher) used to leak textures forever;
 * once we cross this threshold we evict least-recently-used entries that were
 * not touched on the current frame.
 */
const MAX_TEXTURE_CACHE_ENTRIES = 256;

type GBufferUniforms = {
  viewProjection: WebGLUniformLocation;
  model: WebGLUniformLocation;
  uvScaleOffset: WebGLUniformLocation;
  baseColor: WebGLUniformLocation;
  emissive: WebGLUniformLocation;
  roughness: WebGLUniformLocation;
  metallic: WebGLUniformLocation;
  transparent: WebGLUniformLocation;
  useBaseColorTexture: WebGLUniformLocation;
  baseColorTexture: WebGLUniformLocation;
  useEmissiveTexture: WebGLUniformLocation;
  emissiveTexture: WebGLUniformLocation;
  useOrmTexture: WebGLUniformLocation;
  ormTexture: WebGLUniformLocation;
  useRmTexture: WebGLUniformLocation;
  rmTexture: WebGLUniformLocation;
  useRoughnessTexture: WebGLUniformLocation;
  roughnessTexture: WebGLUniformLocation;
  useMetallicTexture: WebGLUniformLocation;
  metallicTexture: WebGLUniformLocation;
};

type GBufferInstancedUniforms = Omit<GBufferUniforms, 'model'>;

type CachedInstanceTransforms = {
  buffer: WebGLBuffer;
  count: number;
  data: Float32Array;
  lastSeenVersion?: number;
};

const IDENTITY_MAT4: Mat4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const selectMaterialForInstance = (instancedMesh: SceneInstancedMesh, instanceIndex: number): PbrMaterial => {
  const table = instancedMesh.instanceMaterials;
  if (!table || table.length === 0) {
    return instancedMesh.material;
  }
  const materialIndex = instancedMesh.instanceMaterialIndices?.[instanceIndex] ?? 0;
  const safeIndex = Math.max(0, Math.min(table.length - 1, materialIndex));
  return table[safeIndex] ?? instancedMesh.material;
};

export class GBufferPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly instancedProgram: WebGLProgram;
  private readonly uniforms: GBufferUniforms;
  private readonly instancedUniforms: GBufferInstancedUniforms;

  private readonly geometryCache = new WeakMap<MeshGeometry, CachedGeometry>();
  private readonly instanceTransformCache = new WeakMap<SceneInstancedMesh, CachedInstanceTransforms>();
  private readonly allocatedGeometry = new Set<CachedGeometry>();
  private readonly allocatedInstanceTransforms = new Set<CachedInstanceTransforms>();
  private readonly textureCache = new Map<string, CachedTexture>();

  private readonly fallbackWhiteTexture: WebGLTexture;

  private framebuffer: WebGLFramebuffer | null = null;
  private colorTextures: WebGLTexture[] = [];
  private depthTexture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;
  private disposed = false;
  private currentRenderFrame = 0;
  private nextTextureLoadToken = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = linkProgram(gl, GBUFFER_VERTEX_SHADER, GBUFFER_FRAGMENT_SHADER);
    this.instancedProgram = linkProgram(gl, GBUFFER_INSTANCED_VERTEX_SHADER, GBUFFER_FRAGMENT_SHADER);
    this.uniforms = {
      viewProjection: getUniformLocation(gl, this.program, 'uViewProjection'),
      model: getUniformLocation(gl, this.program, 'uModel'),
      uvScaleOffset: getUniformLocation(gl, this.program, 'uUvScaleOffset'),
      baseColor: getUniformLocation(gl, this.program, 'uBaseColor'),
      emissive: getUniformLocation(gl, this.program, 'uEmissive'),
      roughness: getUniformLocation(gl, this.program, 'uRoughness'),
      metallic: getUniformLocation(gl, this.program, 'uMetallic'),
      transparent: getUniformLocation(gl, this.program, 'uTransparent'),
      useBaseColorTexture: getUniformLocation(gl, this.program, 'uUseBaseColorTexture'),
      baseColorTexture: getUniformLocation(gl, this.program, 'uBaseColorTexture'),
      useEmissiveTexture: getUniformLocation(gl, this.program, 'uUseEmissiveTexture'),
      emissiveTexture: getUniformLocation(gl, this.program, 'uEmissiveTexture'),
      useOrmTexture: getUniformLocation(gl, this.program, 'uUseOrmTexture'),
      ormTexture: getUniformLocation(gl, this.program, 'uOrmTexture'),
      useRmTexture: getUniformLocation(gl, this.program, 'uUseRmTexture'),
      rmTexture: getUniformLocation(gl, this.program, 'uRmTexture'),
      useRoughnessTexture: getUniformLocation(gl, this.program, 'uUseRoughnessTexture'),
      roughnessTexture: getUniformLocation(gl, this.program, 'uRoughnessTexture'),
      useMetallicTexture: getUniformLocation(gl, this.program, 'uUseMetallicTexture'),
      metallicTexture: getUniformLocation(gl, this.program, 'uMetallicTexture'),
    };
    this.instancedUniforms = {
      viewProjection: getUniformLocation(gl, this.instancedProgram, 'uViewProjection'),
      uvScaleOffset: getUniformLocation(gl, this.instancedProgram, 'uUvScaleOffset'),
      baseColor: getUniformLocation(gl, this.instancedProgram, 'uBaseColor'),
      emissive: getUniformLocation(gl, this.instancedProgram, 'uEmissive'),
      roughness: getUniformLocation(gl, this.instancedProgram, 'uRoughness'),
      metallic: getUniformLocation(gl, this.instancedProgram, 'uMetallic'),
      transparent: getUniformLocation(gl, this.instancedProgram, 'uTransparent'),
      useBaseColorTexture: getUniformLocation(gl, this.instancedProgram, 'uUseBaseColorTexture'),
      baseColorTexture: getUniformLocation(gl, this.instancedProgram, 'uBaseColorTexture'),
      useEmissiveTexture: getUniformLocation(gl, this.instancedProgram, 'uUseEmissiveTexture'),
      emissiveTexture: getUniformLocation(gl, this.instancedProgram, 'uEmissiveTexture'),
      useOrmTexture: getUniformLocation(gl, this.instancedProgram, 'uUseOrmTexture'),
      ormTexture: getUniformLocation(gl, this.instancedProgram, 'uOrmTexture'),
      useRmTexture: getUniformLocation(gl, this.instancedProgram, 'uUseRmTexture'),
      rmTexture: getUniformLocation(gl, this.instancedProgram, 'uRmTexture'),
      useRoughnessTexture: getUniformLocation(gl, this.instancedProgram, 'uUseRoughnessTexture'),
      roughnessTexture: getUniformLocation(gl, this.instancedProgram, 'uRoughnessTexture'),
      useMetallicTexture: getUniformLocation(gl, this.instancedProgram, 'uUseMetallicTexture'),
      metallicTexture: getUniformLocation(gl, this.instancedProgram, 'uMetallicTexture'),
    };

    const fallbackWhiteTexture = gl.createTexture();
    if (!fallbackWhiteTexture) {
      throw new Error('Failed to allocate fallback texture for G-buffer pass.');
    }
    this.fallbackWhiteTexture = fallbackWhiteTexture;
    gl.bindTexture(gl.TEXTURE_2D, this.fallbackWhiteTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  resize(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.width === nextWidth && this.height === nextHeight && this.framebuffer) {
      return;
    }
    this.width = nextWidth;
    this.height = nextHeight;
    this.recreateFramebuffer();
  }

  render(scene: RenderScene | null, config: RendererConfig, camera: Camera): void {
    if (!scene || !this.framebuffer) {
      return;
    }

    // Bump once per render so getOrCreateTexture can stamp entries with the
    // current frame and the LRU evictor knows which entries are in active use.
    this.currentRenderFrame += 1;

    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.uniforms.viewProjection, false, camera.getViewProjectionMatrix());
    gl.uniform1i(this.uniforms.baseColorTexture, 0);
    gl.uniform1i(this.uniforms.emissiveTexture, 1);
    gl.uniform1i(this.uniforms.ormTexture, 2);
    gl.uniform1i(this.uniforms.rmTexture, 3);
    gl.uniform1i(this.uniforms.roughnessTexture, 4);
    gl.uniform1i(this.uniforms.metallicTexture, 5);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const opaqueMeshes = scene.meshes.filter((mesh) => !mesh.material.transparent);
    const transparentMeshes = scene.meshes.filter((mesh) => mesh.material.transparent);

    for (const mesh of opaqueMeshes) {
      this.drawMeshInstance(scene, mesh.geometry, mesh.material, mesh.transform ?? IDENTITY_MAT4, false);
    }

    if (scene.instancedMeshes) {
      for (const instancedMesh of scene.instancedMeshes) {
        if (instancedMesh.drawSource?.mode === 'gpuExternal') {
          continue;
        }
        if (this.canBatchInstancedMesh(instancedMesh, false)) {
          this.drawInstancedMesh(scene, instancedMesh, false, camera);
          continue;
        }
        const instanceCount = instancedMesh.instanceTransforms.length;
        for (let index = 0; index < instanceCount; index += 1) {
          const material = selectMaterialForInstance(instancedMesh, index);
          if (material.transparent) {
            continue;
          }
          this.drawMeshInstance(
            scene,
            instancedMesh.geometry,
            material,
            instancedMesh.instanceTransforms[index] ?? IDENTITY_MAT4,
            false,
          );
        }
      }
    }

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    // Preserve emissive written by opaque geometry so transparent overlays do not erase it.
    const drawBuffersIndexed = gl.getExtension('OES_draw_buffers_indexed');
    drawBuffersIndexed?.colorMaskiOES(2, false, false, false, false);

    let currentBlendMode: 'alpha' | 'additive' | 'multiply' = 'alpha';
    const applyBlendMode = (mode: 'alpha' | 'additive' | 'multiply' | undefined): void => {
      const next = mode ?? 'alpha';
      if (next === currentBlendMode) return;
      currentBlendMode = next;
      switch (next) {
        case 'additive':
          gl.blendFunc(gl.ONE, gl.ONE);
          break;
        case 'multiply':
          gl.blendFunc(gl.DST_COLOR, gl.ZERO);
          break;
        case 'alpha':
        default:
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          break;
      }
    };

    for (const mesh of transparentMeshes) {
      applyBlendMode(mesh.material.blendMode);
      this.drawMeshInstance(scene, mesh.geometry, mesh.material, mesh.transform ?? IDENTITY_MAT4, true);
    }

    if (scene.instancedMeshes) {
      for (const instancedMesh of scene.instancedMeshes) {
        if (instancedMesh.drawSource?.mode === 'gpuExternal') {
          continue;
        }
        if (this.canBatchInstancedMesh(instancedMesh, true)) {
          applyBlendMode(instancedMesh.material.blendMode);
          this.drawInstancedMesh(scene, instancedMesh, true, camera);
          continue;
        }
        const instanceCount = instancedMesh.instanceTransforms.length;
        for (let index = 0; index < instanceCount; index += 1) {
          const material = selectMaterialForInstance(instancedMesh, index);
          if (!material.transparent) {
            continue;
          }
          applyBlendMode(material.blendMode);
          this.drawMeshInstance(
            scene,
            instancedMesh.geometry,
            material,
            instancedMesh.instanceTransforms[index] ?? IDENTITY_MAT4,
            true,
          );
        }
      }
    }

    gl.disable(gl.BLEND);
    gl.depthMask(true);
    drawBuffersIndexed?.colorMaskiOES(2, true, true, true, true);

    void config;
  }

  getFramebuffer(): WebGLFramebuffer | null {
    return this.framebuffer;
  }

  getDepthTexture(): WebGLTexture | null {
    return this.depthTexture;
  }

  getAttachment(index: 0 | 1 | 2 | 3): WebGLTexture | null {
    return this.colorTextures[index] ?? null;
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

    for (const cached of this.textureCache.values()) {
      gl.deleteTexture(cached.texture);
    }
    this.textureCache.clear();

    this.disposed = true;

    for (const texture of this.colorTextures) {
      gl.deleteTexture(texture);
    }
    this.colorTextures = [];

    if (this.depthTexture) {
      gl.deleteTexture(this.depthTexture);
      this.depthTexture = null;
    }

    if (this.framebuffer) {
      gl.deleteFramebuffer(this.framebuffer);
      this.framebuffer = null;
    }

    gl.deleteTexture(this.fallbackWhiteTexture);
    gl.deleteProgram(this.program);
    gl.deleteProgram(this.instancedProgram);
  }

  private recreateFramebuffer(): void {
    const gl = this.gl;

    if (this.framebuffer) {
      gl.deleteFramebuffer(this.framebuffer);
      this.framebuffer = null;
    }
    for (const texture of this.colorTextures) {
      gl.deleteTexture(texture);
    }
    this.colorTextures = [];
    if (this.depthTexture) {
      gl.deleteTexture(this.depthTexture);
      this.depthTexture = null;
    }

    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      throw new Error('Failed to allocate G-buffer framebuffer.');
    }
    this.framebuffer = framebuffer;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);

    const usesFloatColor = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const colorInternalFormat = usesFloatColor ? gl.RGBA16F : gl.RGBA8;
    const colorType = usesFloatColor ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    for (let index = 0; index < 4; index += 1) {
      const texture = gl.createTexture();
      if (!texture) {
        throw new Error(`Failed to allocate G-buffer color attachment ${index}.`);
      }
      this.colorTextures.push(texture);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        colorInternalFormat,
        this.width,
        this.height,
        0,
        gl.RGBA,
        colorType,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0 + index,
        gl.TEXTURE_2D,
        texture,
        0,
      );
    }

    const depthTexture = gl.createTexture();
    if (!depthTexture) {
      throw new Error('Failed to allocate G-buffer depth attachment.');
    }
    this.depthTexture = depthTexture;
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      this.width,
      this.height,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0);

    gl.drawBuffers([
      gl.COLOR_ATTACHMENT0,
      gl.COLOR_ATTACHMENT1,
      gl.COLOR_ATTACHMENT2,
      gl.COLOR_ATTACHMENT3,
    ]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      throw new Error(`G-buffer framebuffer incomplete (status ${status}).`);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private drawMeshInstance(
    scene: RenderScene,
    geometry: MeshGeometry,
    material: PbrMaterial,
    model: Mat4,
    transparent: boolean,
  ): void {
    const gl = this.gl;
    const cachedGeometry = this.getOrCreateGeometry(geometry);
    gl.bindVertexArray(cachedGeometry.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cachedGeometry.indexBuffer);

    gl.uniformMatrix4fv(this.uniforms.model, false, model);
    gl.uniform4f(
      this.uniforms.baseColor,
      material.baseColor[0],
      material.baseColor[1],
      material.baseColor[2],
      material.baseColor[3],
    );
    gl.uniform3f(
      this.uniforms.emissive,
      material.emissive[0] * material.emissiveIntensity,
      material.emissive[1] * material.emissiveIntensity,
      material.emissive[2] * material.emissiveIntensity,
    );
    gl.uniform4f(
      this.uniforms.uvScaleOffset,
      material.uvScaleOffset[0],
      material.uvScaleOffset[1],
      material.uvScaleOffset[2],
      material.uvScaleOffset[3],
    );
    gl.uniform1f(this.uniforms.roughness, material.roughness);
    gl.uniform1f(this.uniforms.metallic, material.metallic);
    gl.uniform1f(this.uniforms.transparent, transparent ? 1 : 0);

    const textureUrl = this.resolveBaseColorTextureUrl(scene, material);
    const baseColorTexture = textureUrl ? this.getOrCreateTexture(textureUrl) : this.fallbackWhiteTexture;
    const useBaseColorTexture = textureUrl ? 1 : 0;
    const emissiveTextureUrl = this.resolveEmissiveTextureUrl(scene, material);
    const emissiveTexture = emissiveTextureUrl ? this.getOrCreateTexture(emissiveTextureUrl) : this.fallbackWhiteTexture;
    const ormTextureUrl = this.resolveOrmTextureUrl(scene, material);
    const ormTexture = ormTextureUrl ? this.getOrCreateTexture(ormTextureUrl) : this.fallbackWhiteTexture;
    const rmTextureUrl = this.resolveRmTextureUrl(scene, material);
    const rmTexture = rmTextureUrl ? this.getOrCreateTexture(rmTextureUrl) : this.fallbackWhiteTexture;
    const roughnessTextureUrl = this.resolveRoughnessTextureUrl(scene, material);
    const roughnessTexture = roughnessTextureUrl ? this.getOrCreateTexture(roughnessTextureUrl) : this.fallbackWhiteTexture;
    const metallicTextureUrl = this.resolveMetallicTextureUrl(scene, material);
    const metallicTexture = metallicTextureUrl ? this.getOrCreateTexture(metallicTextureUrl) : this.fallbackWhiteTexture;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, baseColorTexture);
    gl.uniform1f(this.uniforms.useBaseColorTexture, useBaseColorTexture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, emissiveTexture);
    gl.uniform1f(this.uniforms.useEmissiveTexture, emissiveTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, ormTexture);
    gl.uniform1f(this.uniforms.useOrmTexture, ormTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, rmTexture);
    gl.uniform1f(this.uniforms.useRmTexture, rmTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, roughnessTexture);
    gl.uniform1f(this.uniforms.useRoughnessTexture, roughnessTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, metallicTexture);
    gl.uniform1f(this.uniforms.useMetallicTexture, metallicTextureUrl ? 1 : 0);

    if (material.twoSided) {
      gl.disable(gl.CULL_FACE);
    } else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
    }

    gl.drawElements(gl.TRIANGLES, cachedGeometry.indexCount, gl.UNSIGNED_INT, 0);
  }

  private canBatchInstancedMesh(instancedMesh: SceneInstancedMesh, transparent: boolean): boolean {
    const usesMaterialTable = Boolean(instancedMesh.instanceMaterials && instancedMesh.instanceMaterials.length > 0);
    const usesMaterialIndices = Boolean(instancedMesh.instanceMaterialIndices && instancedMesh.instanceMaterialIndices.length > 0);
    if (usesMaterialTable || usesMaterialIndices) {
      return false;
    }
    return instancedMesh.material.transparent === transparent;
  }

  private drawInstancedMesh(
    scene: RenderScene,
    instancedMesh: SceneInstancedMesh,
    transparent: boolean,
    camera: Camera,
  ): void {
    const gl = this.gl;
    const material = instancedMesh.material;
    const cachedGeometry = this.getOrCreateGeometry(instancedMesh.geometry);
    const cachedTransforms = this.getOrCreateInstanceTransforms(instancedMesh);
    if (cachedTransforms.count <= 0) {
      return;
    }

    gl.useProgram(this.instancedProgram);
    gl.uniformMatrix4fv(this.instancedUniforms.viewProjection, false, camera.getViewProjectionMatrix());
    gl.uniform1i(this.instancedUniforms.baseColorTexture, 0);
    gl.uniform1i(this.instancedUniforms.emissiveTexture, 1);
    gl.uniform1i(this.instancedUniforms.ormTexture, 2);
    gl.uniform1i(this.instancedUniforms.rmTexture, 3);
    gl.uniform1i(this.instancedUniforms.roughnessTexture, 4);
    gl.uniform1i(this.instancedUniforms.metallicTexture, 5);

    gl.bindVertexArray(cachedGeometry.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cachedGeometry.indexBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, cachedTransforms.buffer);
    for (let column = 0; column < 4; column += 1) {
      const location = 3 + column;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 64, column * 16);
      gl.vertexAttribDivisor(location, 1);
    }

    gl.uniform4f(
      this.instancedUniforms.baseColor,
      material.baseColor[0],
      material.baseColor[1],
      material.baseColor[2],
      material.baseColor[3],
    );
    gl.uniform3f(
      this.instancedUniforms.emissive,
      material.emissive[0] * material.emissiveIntensity,
      material.emissive[1] * material.emissiveIntensity,
      material.emissive[2] * material.emissiveIntensity,
    );
    gl.uniform4f(
      this.instancedUniforms.uvScaleOffset,
      material.uvScaleOffset[0],
      material.uvScaleOffset[1],
      material.uvScaleOffset[2],
      material.uvScaleOffset[3],
    );
    gl.uniform1f(this.instancedUniforms.roughness, material.roughness);
    gl.uniform1f(this.instancedUniforms.metallic, material.metallic);
    gl.uniform1f(this.instancedUniforms.transparent, transparent ? 1 : 0);

    const textureUrl = this.resolveBaseColorTextureUrl(scene, material);
    const baseColorTexture = textureUrl ? this.getOrCreateTexture(textureUrl) : this.fallbackWhiteTexture;
    const emissiveTextureUrl = this.resolveEmissiveTextureUrl(scene, material);
    const emissiveTexture = emissiveTextureUrl ? this.getOrCreateTexture(emissiveTextureUrl) : this.fallbackWhiteTexture;
    const ormTextureUrl = this.resolveOrmTextureUrl(scene, material);
    const ormTexture = ormTextureUrl ? this.getOrCreateTexture(ormTextureUrl) : this.fallbackWhiteTexture;
    const rmTextureUrl = this.resolveRmTextureUrl(scene, material);
    const rmTexture = rmTextureUrl ? this.getOrCreateTexture(rmTextureUrl) : this.fallbackWhiteTexture;
    const roughnessTextureUrl = this.resolveRoughnessTextureUrl(scene, material);
    const roughnessTexture = roughnessTextureUrl ? this.getOrCreateTexture(roughnessTextureUrl) : this.fallbackWhiteTexture;
    const metallicTextureUrl = this.resolveMetallicTextureUrl(scene, material);
    const metallicTexture = metallicTextureUrl ? this.getOrCreateTexture(metallicTextureUrl) : this.fallbackWhiteTexture;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, baseColorTexture);
    gl.uniform1f(this.instancedUniforms.useBaseColorTexture, textureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, emissiveTexture);
    gl.uniform1f(this.instancedUniforms.useEmissiveTexture, emissiveTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, ormTexture);
    gl.uniform1f(this.instancedUniforms.useOrmTexture, ormTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, rmTexture);
    gl.uniform1f(this.instancedUniforms.useRmTexture, rmTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, roughnessTexture);
    gl.uniform1f(this.instancedUniforms.useRoughnessTexture, roughnessTextureUrl ? 1 : 0);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, metallicTexture);
    gl.uniform1f(this.instancedUniforms.useMetallicTexture, metallicTextureUrl ? 1 : 0);

    if (material.twoSided) {
      gl.disable(gl.CULL_FACE);
    } else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
    }

    gl.drawElementsInstanced(gl.TRIANGLES, cachedGeometry.indexCount, gl.UNSIGNED_INT, 0, cachedTransforms.count);

    for (let column = 0; column < 4; column += 1) {
      gl.vertexAttribDivisor(3 + column, 0);
    }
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

  private resolveBaseColorTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.baseColor;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    return material.textures.baseColor ?? null;
  }

  private resolveEmissiveTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.emissive;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    return material.textures.emissive ?? null;
  }

  private resolveOrmTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.orm;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    return material.textures.orm ?? null;
  }

  private resolveRmTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.rm;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    return material.textures.rm ?? null;
  }

  private resolveRoughnessTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.roughness;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    return material.textures.roughness ?? null;
  }

  private resolveMetallicTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.metallic;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    return material.textures.metallic ?? null;
  }

  private getOrCreateTexture(url: string): WebGLTexture {
    const existing = this.textureCache.get(url);
    if (existing) {
      existing.lastAccessFrame = this.currentRenderFrame;
      return existing.texture;
    }

    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) {
      return this.fallbackWhiteTexture;
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null);

    const loadToken = this.nextTextureLoadToken++;
    const entry: CachedTexture = {
      texture,
      url,
      loadToken,
      lastAccessFrame: this.currentRenderFrame,
    };
    this.textureCache.set(url, entry);

    const image = new Image();
    image.onload = () => {
      // Re-validate before touching GL: the pass may have been disposed, the
      // entry may have been evicted by the LRU, or it may have been replaced
      // (in which case the entry's loadToken has advanced past ours and the
      // texture handle we captured may already be deleted).
      if (this.disposed) {
        return;
      }
      const liveEntry = this.textureCache.get(url);
      if (!liveEntry || liveEntry.loadToken !== loadToken || liveEntry.texture !== texture) {
        return;
      }
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
    };
    image.onerror = () => {
      console.warn(`[GBufferPass] Failed to load texture: ${url}`);
    };
    image.src = url;

    this.evictTextureCacheIfNeeded();
    return texture;
  }

  private evictTextureCacheIfNeeded(): void {
    if (this.textureCache.size <= MAX_TEXTURE_CACHE_ENTRIES) {
      return;
    }
    // Find the entry with the smallest lastAccessFrame that wasn't touched on
    // the current frame. We never evict an entry from the in-progress frame
    // because callers may still resolve and bind it before the frame ends.
    let victimUrl: string | null = null;
    let victimEntry: CachedTexture | null = null;
    let victimFrame = Number.POSITIVE_INFINITY;
    for (const [url, entry] of this.textureCache) {
      if (entry.lastAccessFrame >= this.currentRenderFrame) {
        continue;
      }
      if (entry.lastAccessFrame < victimFrame) {
        victimFrame = entry.lastAccessFrame;
        victimUrl = url;
        victimEntry = entry;
      }
    }
    if (victimUrl === null || victimEntry === null) {
      return;
    }
    // Bump the entry's token by removing it from the cache so any in-flight
    // image.onload for this URL fails its re-validation check.
    this.textureCache.delete(victimUrl);
    this.gl.deleteTexture(victimEntry.texture);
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
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 24);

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
      throw new Error('Failed to allocate WebGL buffer for G-buffer pass.');
    }
    return buffer;
  }

  private createVertexArray(): WebGLVertexArrayObject {
    const vao = this.gl.createVertexArray();
    if (!vao) {
      throw new Error('Failed to allocate WebGL vertex array for G-buffer pass.');
    }
    return vao;
  }
}
