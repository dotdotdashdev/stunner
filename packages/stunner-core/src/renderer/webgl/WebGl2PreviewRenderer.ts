import type { Camera } from '../../camera/Camera';
import type { RendererConfig } from '../config/RendererConfig';
import type { RenderPassTimingResult } from '../graph/RenderGraphTypes';
import type { RenderScene, Mat4, SceneInstancedMesh } from '../mesh/SceneTypes';
import type { PbrMaterial } from '../mesh/MaterialTypes';
import type { MeshGeometry } from '../mesh/MeshTypes';

type CachedGeometry = {
  vertexBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  indexCount: number;
  version: number;
};

type UniformLocations = {
  viewProjection: WebGLUniformLocation;
  model: WebGLUniformLocation;
  baseColor: WebGLUniformLocation;
  emissive: WebGLUniformLocation;
  uvScaleOffset: WebGLUniformLocation;
  useBaseColorTexture: WebGLUniformLocation;
  baseColorTexture: WebGLUniformLocation;
  directionalLightDir: WebGLUniformLocation;
  directionalLightIntensity: WebGLUniformLocation;
  ambientStrength: WebGLUniformLocation;
};

type CachedTexture = {
  texture: WebGLTexture;
  loaded: boolean;
  failed: boolean;
};

const IDENTITY_MAT4: Mat4 = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const DEFAULT_UPPER_SKY: [number, number, number] = [0.12, 0.18, 0.28];

const compileShader = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to allocate WebGL shader.');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Unknown compile error.';
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile failed: ${log}`);
  }
  return shader;
};

const linkProgram = (gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram => {
  const vertexShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    throw new Error('Failed to allocate WebGL program.');
  }
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'Unknown link error.';
    gl.deleteProgram(program);
    throw new Error(`WebGL program link failed: ${log}`);
  }
  return program;
};

const normalizeVec3 = (value: [number, number, number]): [number, number, number] => {
  const length = Math.hypot(value[0], value[1], value[2]);
  if (length <= 0.000001) {
    return [0, 1, 0];
  }
  return [value[0] / length, value[1] / length, value[2] / length];
};

const selectMaterialForInstance = (instancedMesh: SceneInstancedMesh, instanceIndex: number): PbrMaterial => {
  const table = instancedMesh.instanceMaterials;
  if (!table || table.length === 0) {
    return instancedMesh.material;
  }
  const materialIndex = instancedMesh.instanceMaterialIndices?.[instanceIndex] ?? 0;
  const safeIndex = Math.max(0, Math.min(table.length - 1, materialIndex));
  return table[safeIndex] ?? instancedMesh.material;
};

const VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;

uniform mat4 uViewProjection;
uniform mat4 uModel;
uniform vec4 uUvScaleOffset;

out vec3 vWorldNormal;
out vec3 vWorldPos;
out vec2 vUv;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  mat3 normalMatrix = mat3(uModel);
  vWorldNormal = normalize(normalMatrix * aNormal);
  vWorldPos = worldPos.xyz;
  vUv = aUv * uUvScaleOffset.xy + uUvScaleOffset.zw;
  gl_Position = uViewProjection * worldPos;
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vWorldNormal;
in vec3 vWorldPos;
in vec2 vUv;

uniform vec4 uBaseColor;
uniform vec3 uEmissive;
uniform float uUseBaseColorTexture;
uniform sampler2D uBaseColorTexture;
uniform vec3 uDirectionalLightDir;
uniform float uDirectionalLightIntensity;
uniform float uAmbientStrength;

out vec4 outColor;

void main() {
  vec3 normal = normalize(vWorldNormal);
  vec3 lightDir = normalize(-uDirectionalLightDir);
  float lambert = max(dot(normal, lightDir), 0.0);

  vec4 sampled = texture(uBaseColorTexture, vUv);
  vec4 effectiveBaseColor = mix(uBaseColor, uBaseColor * sampled, step(0.5, uUseBaseColorTexture));

  vec3 lit = effectiveBaseColor.rgb * (uAmbientStrength + lambert * uDirectionalLightIntensity);
  vec3 finalRgb = lit + uEmissive;
  outColor = vec4(finalRgb, effectiveBaseColor.a);
}
`;

export class WebGl2PreviewRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly camera: Camera;
  private readonly program: WebGLProgram;
  private readonly uniforms: UniformLocations;
  private readonly geometryCache = new WeakMap<MeshGeometry, CachedGeometry>();
  private readonly allocatedGeometry = new Set<CachedGeometry>();
  private readonly textureCache = new Map<string, CachedTexture>();
  private readonly fallbackWhiteTexture: WebGLTexture;

  constructor(gl: WebGL2RenderingContext, camera: Camera) {
    this.gl = gl;
    this.camera = camera;
    this.program = linkProgram(this.gl, VERTEX_SHADER, FRAGMENT_SHADER);

    const viewProjection = this.gl.getUniformLocation(this.program, 'uViewProjection');
    const model = this.gl.getUniformLocation(this.program, 'uModel');
    const baseColor = this.gl.getUniformLocation(this.program, 'uBaseColor');
    const emissive = this.gl.getUniformLocation(this.program, 'uEmissive');
    const uvScaleOffset = this.gl.getUniformLocation(this.program, 'uUvScaleOffset');
    const useBaseColorTexture = this.gl.getUniformLocation(this.program, 'uUseBaseColorTexture');
    const baseColorTexture = this.gl.getUniformLocation(this.program, 'uBaseColorTexture');
    const directionalLightDir = this.gl.getUniformLocation(this.program, 'uDirectionalLightDir');
    const directionalLightIntensity = this.gl.getUniformLocation(this.program, 'uDirectionalLightIntensity');
    const ambientStrength = this.gl.getUniformLocation(this.program, 'uAmbientStrength');

    if (
      !viewProjection ||
      !model ||
      !baseColor ||
      !emissive ||
      !uvScaleOffset ||
      !useBaseColorTexture ||
      !baseColorTexture ||
      !directionalLightDir ||
      !directionalLightIntensity ||
      !ambientStrength
    ) {
      throw new Error('Failed to resolve required WebGL uniform locations.');
    }

    this.uniforms = {
      viewProjection,
      model,
      baseColor,
      emissive,
      uvScaleOffset,
      useBaseColorTexture,
      baseColorTexture,
      directionalLightDir,
      directionalLightIntensity,
      ambientStrength,
    };

    const whiteTexture = this.gl.createTexture();
    if (!whiteTexture) {
      throw new Error('Failed to allocate fallback WebGL texture.');
    }
    this.fallbackWhiteTexture = whiteTexture;
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.fallbackWhiteTexture);
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      1,
      1,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]),
    );
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);
  }

  dispose(): void {
    for (const cached of this.allocatedGeometry) {
      this.gl.deleteBuffer(cached.vertexBuffer);
      this.gl.deleteBuffer(cached.indexBuffer);
    }
    this.allocatedGeometry.clear();
    for (const cached of this.textureCache.values()) {
      this.gl.deleteTexture(cached.texture);
    }
    this.textureCache.clear();
    this.gl.deleteTexture(this.fallbackWhiteTexture);
    this.gl.deleteProgram(this.program);
  }

  render(scene: RenderScene | null, config: RendererConfig): RenderPassTimingResult[] {
    const timings: RenderPassTimingResult[] = [];
    const clearStart = performance.now();
    const clearColor = config.environment.skyColorAboveHorizon ?? DEFAULT_UPPER_SKY;

    this.gl.enable(this.gl.DEPTH_TEST);
    this.gl.depthMask(true);
    this.gl.disable(this.gl.BLEND);
    this.gl.clearColor(clearColor[0], clearColor[1], clearColor[2], 1);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT);

    timings.push({ passName: 'webgl2-clear', cpuTimeMs: performance.now() - clearStart });

    if (!scene) {
      return timings;
    }

    const drawStart = performance.now();
    const directionalLight = this.resolveDirectionalLight(scene, config);
    const ambientStrength = Math.max(0, config.lightingTuning.ambientStrength * 0.35);

    this.gl.useProgram(this.program);
    this.gl.uniformMatrix4fv(this.uniforms.viewProjection, false, this.camera.getViewProjectionMatrix());
    this.gl.uniform3f(
      this.uniforms.directionalLightDir,
      directionalLight.direction[0],
      directionalLight.direction[1],
      directionalLight.direction[2],
    );
    this.gl.uniform1f(this.uniforms.directionalLightIntensity, directionalLight.intensity);
    this.gl.uniform1f(this.uniforms.ambientStrength, ambientStrength);
    this.gl.uniform1i(this.uniforms.baseColorTexture, 0);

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
        const instanceCount = instancedMesh.instanceTransforms.length;
        for (let instanceIndex = 0; instanceIndex < instanceCount; instanceIndex += 1) {
          const material = selectMaterialForInstance(instancedMesh, instanceIndex);
          if (material.transparent) {
            continue;
          }
          this.drawMeshInstance(
            scene,
            instancedMesh.geometry,
            material,
            instancedMesh.instanceTransforms[instanceIndex] ?? IDENTITY_MAT4,
            false,
          );
        }
      }
    }

    for (const mesh of transparentMeshes) {
      this.drawMeshInstance(scene, mesh.geometry, mesh.material, mesh.transform ?? IDENTITY_MAT4, true);
    }

    if (scene.instancedMeshes) {
      for (const instancedMesh of scene.instancedMeshes) {
        if (instancedMesh.drawSource?.mode === 'gpuExternal') {
          continue;
        }
        const instanceCount = instancedMesh.instanceTransforms.length;
        for (let instanceIndex = 0; instanceIndex < instanceCount; instanceIndex += 1) {
          const material = selectMaterialForInstance(instancedMesh, instanceIndex);
          if (!material.transparent) {
            continue;
          }
          this.drawMeshInstance(
            scene,
            instancedMesh.geometry,
            material,
            instancedMesh.instanceTransforms[instanceIndex] ?? IDENTITY_MAT4,
            true,
          );
        }
      }
    }

    timings.push({ passName: 'webgl2-scene-draw', cpuTimeMs: performance.now() - drawStart });
    return timings;
  }

  private resolveDirectionalLight(
    scene: RenderScene,
    config: RendererConfig,
  ): {
    direction: [number, number, number];
    intensity: number;
  } {
    const configuredDirection = scene.keyLightDirection
      ? normalizeVec3(scene.keyLightDirection)
      : this.directionFromAngles(config.shadows.keyLightAzimuthDeg, config.shadows.keyLightElevationDeg);

    const sceneDirectional = scene.lights.find((light) => light.type === 'directional');
    const lightDirection = sceneDirectional && sceneDirectional.type === 'directional'
      ? normalizeVec3(sceneDirectional.direction)
      : configuredDirection;

    const directionalEnabled = scene.directionalLightingEnabled ?? true;
    const intensityMultiplier = directionalEnabled ? (scene.directionalLightingIntensity ?? 1) : 0;
    const sceneLightIntensity = sceneDirectional && sceneDirectional.type === 'directional'
      ? sceneDirectional.intensity
      : 1;

    return {
      direction: lightDirection,
      intensity: Math.max(0, sceneLightIntensity * intensityMultiplier),
    };
  }

  private directionFromAngles(azimuthDeg: number, elevationDeg: number): [number, number, number] {
    const azimuth = (azimuthDeg * Math.PI) / 180;
    const elevation = (elevationDeg * Math.PI) / 180;
    const horizontal = Math.cos(elevation);
    return normalizeVec3([
      Math.cos(azimuth) * horizontal,
      Math.sin(elevation),
      Math.sin(azimuth) * horizontal,
    ]);
  }

  private drawMeshInstance(
    scene: RenderScene,
    geometry: MeshGeometry,
    material: PbrMaterial,
    model: Mat4,
    transparent: boolean,
  ): void {
    const cached = this.getOrCreateGeometryBuffers(geometry);

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, cached.vertexBuffer);
    this.gl.enableVertexAttribArray(0);
    this.gl.vertexAttribPointer(0, 3, this.gl.FLOAT, false, 48, 0);
    this.gl.enableVertexAttribArray(1);
    this.gl.vertexAttribPointer(1, 3, this.gl.FLOAT, false, 48, 12);
    this.gl.enableVertexAttribArray(2);
    this.gl.vertexAttribPointer(2, 2, this.gl.FLOAT, false, 48, 24);

    this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, cached.indexBuffer);

    this.gl.uniformMatrix4fv(this.uniforms.model, false, model);
    this.gl.uniform4f(
      this.uniforms.baseColor,
      material.baseColor[0],
      material.baseColor[1],
      material.baseColor[2],
      material.baseColor[3],
    );
    this.gl.uniform3f(
      this.uniforms.emissive,
      material.emissive[0] * material.emissiveIntensity,
      material.emissive[1] * material.emissiveIntensity,
      material.emissive[2] * material.emissiveIntensity,
    );
    this.gl.uniform4f(
      this.uniforms.uvScaleOffset,
      material.uvScaleOffset[0],
      material.uvScaleOffset[1],
      material.uvScaleOffset[2],
      material.uvScaleOffset[3],
    );

    const textureUrl = this.resolveBaseColorTextureUrl(scene, material);
    const texture = textureUrl ? this.getOrCreateTexture(textureUrl) : this.fallbackWhiteTexture;
    const useTexture = textureUrl ? 1 : 0;
    this.gl.activeTexture(this.gl.TEXTURE0);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.uniform1f(this.uniforms.useBaseColorTexture, useTexture);

    if (material.twoSided) {
      this.gl.disable(this.gl.CULL_FACE);
    } else {
      this.gl.enable(this.gl.CULL_FACE);
      this.gl.cullFace(this.gl.BACK);
    }

    if (transparent) {
      this.gl.enable(this.gl.BLEND);
      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
      this.gl.depthMask(false);
    } else {
      this.gl.disable(this.gl.BLEND);
      this.gl.depthMask(true);
    }

    this.gl.drawElements(this.gl.TRIANGLES, cached.indexCount, this.gl.UNSIGNED_INT, 0);
  }

  private resolveBaseColorTextureUrl(scene: RenderScene, material: PbrMaterial): string | null {
    const textureId = material.textureIds?.baseColor;
    if (textureId && scene.textureLibrary?.[textureId]) {
      return scene.textureLibrary[textureId];
    }
    const direct = material.textures.baseColor;
    if (direct) {
      return direct;
    }
    return null;
  }

  private getOrCreateTexture(url: string): WebGLTexture {
    const cached = this.textureCache.get(url);
    if (cached) {
      return cached.texture;
    }

    const texture = this.gl.createTexture();
    if (!texture) {
      return this.fallbackWhiteTexture;
    }

    const cachedTexture: CachedTexture = {
      texture,
      loaded: false,
      failed: false,
    };
    this.textureCache.set(url, cachedTexture);

    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      1,
      1,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      new Uint8Array([255, 255, 255, 255]),
    );
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
    this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);

    const image = new Image();
    image.onload = () => {
      this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
      this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, 1);
      this.gl.texImage2D(
        this.gl.TEXTURE_2D,
        0,
        this.gl.RGBA,
        this.gl.RGBA,
        this.gl.UNSIGNED_BYTE,
        image,
      );
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.LINEAR);
      this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.LINEAR);
      this.gl.bindTexture(this.gl.TEXTURE_2D, null);
      cachedTexture.loaded = true;
    };
    image.onerror = () => {
      cachedTexture.failed = true;
      console.warn(`[WebGl2PreviewRenderer] Failed to load texture: ${url}`);
    };
    image.src = url;

    return texture;
  }

  private getOrCreateGeometryBuffers(geometry: MeshGeometry): CachedGeometry {
    const currentVersion = geometry.version ?? 0;
    const cached = this.geometryCache.get(geometry);
    if (cached && cached.version === currentVersion) {
      return cached;
    }

    const vertexBuffer = cached?.vertexBuffer ?? this.createBuffer();
    const indexBuffer = cached?.indexBuffer ?? this.createBuffer();

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, vertexBuffer);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, geometry.vertices, this.gl.STATIC_DRAW);

    this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    this.gl.bufferData(this.gl.ELEMENT_ARRAY_BUFFER, geometry.indices, this.gl.STATIC_DRAW);

    const next: CachedGeometry = {
      vertexBuffer,
      indexBuffer,
      indexCount: geometry.indexCount,
      version: currentVersion,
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
      throw new Error('Failed to allocate WebGL buffer.');
    }
    return buffer;
  }
}
