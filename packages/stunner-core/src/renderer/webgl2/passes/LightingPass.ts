import type { RendererConfig } from '../../config/RendererConfig';
import type { RenderLight } from '../../lights/LightTypes';
import type { RenderScene } from '../../mesh/SceneTypes';
import type { DirectionalCascadeRender, SpotPointShadowRenderEntry } from './ShadowAtlasPass';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { DEFERRED_LIGHTING_FRAGMENT_SHADER } from '../shaders/deferred-lighting.frag.glsl';

type LightingUniforms = {
  albedoMetallic: WebGLUniformLocation;
  normalRoughness: WebGLUniformLocation;
  emissiveAo: WebGLUniformLocation;
  worldPosition: WebGLUniformLocation;
  directionalShadowMap: WebGLUniformLocation;
  directionalLightDirection: WebGLUniformLocation;
  directionalLightColor: WebGLUniformLocation;
  directionalLightIntensity: WebGLUniformLocation;
  ambientStrength: WebGLUniformLocation;
  directionalShadowMatrix0: WebGLUniformLocation;
  directionalShadowMatrix1: WebGLUniformLocation;
  directionalShadowMatrix2: WebGLUniformLocation;
  directionalShadowMatrix3: WebGLUniformLocation;
  directionalCascadeFar: WebGLUniformLocation;
  directionalCascadeCount: WebGLUniformLocation;
  directionalShadowTexelSize: WebGLUniformLocation;
  cameraPosition: WebGLUniformLocation;
  directionalShadowEnabled: WebGLUniformLocation;
  shadowBias: WebGLUniformLocation;
  shadowStrength: WebGLUniformLocation;
  pcfRadius: WebGLUniformLocation;
  spotLightCount: WebGLUniformLocation;
  spotLightPositionRange: WebGLUniformLocation;
  spotLightDirectionOuterCos: WebGLUniformLocation;
  spotLightColorIntensity: WebGLUniformLocation;
  spotLightInnerCos: WebGLUniformLocation;
  spotLightShadowEnabled: WebGLUniformLocation;
  spotLightShadowMatrix: WebGLUniformLocation;
  spotLightShadowRect: WebGLUniformLocation;
  pointLightCount: WebGLUniformLocation;
  pointLightPositionRange: WebGLUniformLocation;
  pointLightColorIntensity: WebGLUniformLocation;
  pointLightShadowEnabled: WebGLUniformLocation;
  pointLightShadowMatrix: WebGLUniformLocation;
  pointLightShadowRect: WebGLUniformLocation;
  pointSpotShadowAtlas: WebGLUniformLocation;
  pointSpotShadowTexelSize: WebGLUniformLocation;
};

const IDENTITY_MATRIX = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const MAX_SPOT_LIGHTS = 8;
const MAX_POINT_LIGHTS = 4;

const normalize = (value: [number, number, number]): [number, number, number] => {
  const length = Math.hypot(value[0], value[1], value[2]);
  if (length <= 0.000001) {
    return [0, 1, 0];
  }
  return [value[0] / length, value[1] / length, value[2] / length];
};

const directionFromAngles = (azimuthDeg: number, elevationDeg: number): [number, number, number] => {
  const azimuth = (azimuthDeg * Math.PI) / 180;
  const elevation = (elevationDeg * Math.PI) / 180;
  const horizontal = Math.cos(elevation);
  return normalize([
    Math.cos(azimuth) * horizontal,
    Math.sin(elevation),
    Math.sin(azimuth) * horizontal,
  ]);
};

const resolveDirectionalLight = (
  scene: RenderScene,
  config: RendererConfig,
): {
  direction: [number, number, number];
  color: [number, number, number];
  intensity: number;
} => {
  const sceneDirectional = scene.lights.find((light: RenderLight) => light.type === 'directional');
  const direction = sceneDirectional && sceneDirectional.type === 'directional'
    ? normalize(sceneDirectional.direction)
    : directionFromAngles(config.shadows.keyLightAzimuthDeg, config.shadows.keyLightElevationDeg);

  const keyLightColor = config.globalIllumination.keyLightColor;
  const directionalEnabled = (scene.directionalLightingEnabled ?? true) && config.globalIllumination.keyLightEnabled;
  const intensity = directionalEnabled
    ? (scene.directionalLightingIntensity ?? 1) * config.globalIllumination.keyLightIntensity * (sceneDirectional?.intensity ?? 1)
    : 0;

  return {
    direction,
    color: [keyLightColor[0], keyLightColor[1], keyLightColor[2]],
    intensity,
  };
};

export class LightingPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: LightingUniforms;

  private framebuffer: WebGLFramebuffer | null = null;
  private colorTexture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, DEFERRED_LIGHTING_FRAGMENT_SHADER);
    this.uniforms = {
      albedoMetallic: getUniformLocation(gl, this.program, 'uAlbedoMetallic'),
      normalRoughness: getUniformLocation(gl, this.program, 'uNormalRoughness'),
      emissiveAo: getUniformLocation(gl, this.program, 'uEmissiveAo'),
      worldPosition: getUniformLocation(gl, this.program, 'uWorldPosition'),
      directionalShadowMap: getUniformLocation(gl, this.program, 'uDirectionalShadowMap'),
      directionalLightDirection: getUniformLocation(gl, this.program, 'uDirectionalLightDirection'),
      directionalLightColor: getUniformLocation(gl, this.program, 'uDirectionalLightColor'),
      directionalLightIntensity: getUniformLocation(gl, this.program, 'uDirectionalLightIntensity'),
      ambientStrength: getUniformLocation(gl, this.program, 'uAmbientStrength'),
      directionalShadowMatrix0: getUniformLocation(gl, this.program, 'uDirectionalShadowMatrix0'),
      directionalShadowMatrix1: getUniformLocation(gl, this.program, 'uDirectionalShadowMatrix1'),
      directionalShadowMatrix2: getUniformLocation(gl, this.program, 'uDirectionalShadowMatrix2'),
      directionalShadowMatrix3: getUniformLocation(gl, this.program, 'uDirectionalShadowMatrix3'),
      directionalCascadeFar: getUniformLocation(gl, this.program, 'uDirectionalCascadeFar'),
      directionalCascadeCount: getUniformLocation(gl, this.program, 'uDirectionalCascadeCount'),
      directionalShadowTexelSize: getUniformLocation(gl, this.program, 'uDirectionalShadowTexelSize'),
      cameraPosition: getUniformLocation(gl, this.program, 'uCameraPosition'),
      directionalShadowEnabled: getUniformLocation(gl, this.program, 'uDirectionalShadowEnabled'),
      shadowBias: getUniformLocation(gl, this.program, 'uShadowBias'),
      shadowStrength: getUniformLocation(gl, this.program, 'uShadowStrength'),
      pcfRadius: getUniformLocation(gl, this.program, 'uPcfRadius'),
      spotLightCount: getUniformLocation(gl, this.program, 'uSpotLightCount'),
      spotLightPositionRange: getUniformLocation(gl, this.program, 'uSpotLightPositionRange[0]'),
      spotLightDirectionOuterCos: getUniformLocation(gl, this.program, 'uSpotLightDirectionOuterCos[0]'),
      spotLightColorIntensity: getUniformLocation(gl, this.program, 'uSpotLightColorIntensity[0]'),
      spotLightInnerCos: getUniformLocation(gl, this.program, 'uSpotLightInnerCos[0]'),
      spotLightShadowEnabled: getUniformLocation(gl, this.program, 'uSpotLightShadowEnabled[0]'),
      spotLightShadowMatrix: getUniformLocation(gl, this.program, 'uSpotLightShadowMatrix[0]'),
      spotLightShadowRect: getUniformLocation(gl, this.program, 'uSpotLightShadowRect[0]'),
      pointLightCount: getUniformLocation(gl, this.program, 'uPointLightCount'),
      pointLightPositionRange: getUniformLocation(gl, this.program, 'uPointLightPositionRange[0]'),
      pointLightColorIntensity: getUniformLocation(gl, this.program, 'uPointLightColorIntensity[0]'),
      pointLightShadowEnabled: getUniformLocation(gl, this.program, 'uPointLightShadowEnabled[0]'),
      pointLightShadowMatrix: getUniformLocation(gl, this.program, 'uPointLightShadowMatrix[0]'),
      pointLightShadowRect: getUniformLocation(gl, this.program, 'uPointLightShadowRect[0]'),
      pointSpotShadowAtlas: getUniformLocation(gl, this.program, 'uPointSpotShadowAtlas'),
      pointSpotShadowTexelSize: getUniformLocation(gl, this.program, 'uPointSpotShadowTexelSize'),
    };
  }

  resize(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.width === nextWidth && this.height === nextHeight && this.framebuffer && this.colorTexture) {
      return;
    }

    this.width = nextWidth;
    this.height = nextHeight;
    this.recreateResources();
  }

  render(
    scene: RenderScene,
    config: RendererConfig,
    albedoMetallicTexture: WebGLTexture,
    normalRoughnessTexture: WebGLTexture,
    emissiveAoTexture: WebGLTexture,
    worldPositionTexture: WebGLTexture,
    directionalShadowTexture: WebGLTexture | null,
    directionalCascades: DirectionalCascadeRender[],
    directionalShadowMapSize: { width: number; height: number },
    cameraPosition: [number, number, number],
    pointSpotShadowTexture: WebGLTexture | null,
    pointSpotEntries: SpotPointShadowRenderEntry[],
  ): void {
    if (!this.framebuffer || !this.colorTexture) {
      return;
    }

    const gl = this.gl;
    const directionalLight = resolveDirectionalLight(scene, config);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, albedoMetallicTexture);
    gl.uniform1i(this.uniforms.albedoMetallic, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, normalRoughnessTexture);
    gl.uniform1i(this.uniforms.normalRoughness, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, emissiveAoTexture);
    gl.uniform1i(this.uniforms.emissiveAo, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, worldPositionTexture);
    gl.uniform1i(this.uniforms.worldPosition, 3);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, directionalShadowTexture);
    gl.uniform1i(this.uniforms.directionalShadowMap, 4);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, pointSpotShadowTexture);
    gl.uniform1i(this.uniforms.pointSpotShadowAtlas, 5);

    gl.uniform3f(
      this.uniforms.directionalLightDirection,
      directionalLight.direction[0],
      directionalLight.direction[1],
      directionalLight.direction[2],
    );
    gl.uniform3f(
      this.uniforms.directionalLightColor,
      directionalLight.color[0],
      directionalLight.color[1],
      directionalLight.color[2],
    );
    gl.uniform1f(this.uniforms.directionalLightIntensity, directionalLight.intensity);
    gl.uniform1f(this.uniforms.ambientStrength, Math.max(0, config.globalIllumination.ambientStrength * 0.35));
    const cascade0 = directionalCascades[0]?.lightViewProjection ?? IDENTITY_MATRIX;
    const cascade1 = directionalCascades[1]?.lightViewProjection ?? cascade0;
    const cascade2 = directionalCascades[2]?.lightViewProjection ?? cascade1;
    const cascade3 = directionalCascades[3]?.lightViewProjection ?? cascade2;
    gl.uniformMatrix4fv(this.uniforms.directionalShadowMatrix0, false, cascade0);
    gl.uniformMatrix4fv(this.uniforms.directionalShadowMatrix1, false, cascade1);
    gl.uniformMatrix4fv(this.uniforms.directionalShadowMatrix2, false, cascade2);
    gl.uniformMatrix4fv(this.uniforms.directionalShadowMatrix3, false, cascade3);

    const far0 = directionalCascades[0]?.far ?? 1000;
    const far1 = directionalCascades[1]?.far ?? far0;
    const far2 = directionalCascades[2]?.far ?? far1;
    const far3 = directionalCascades[3]?.far ?? far2;
    gl.uniform4f(this.uniforms.directionalCascadeFar, far0, far1, far2, far3);
    gl.uniform1f(this.uniforms.directionalCascadeCount, Math.max(1, directionalCascades.length));

    const texelX = directionalShadowMapSize.width > 0 ? 1 / directionalShadowMapSize.width : 0;
    const texelY = directionalShadowMapSize.height > 0 ? 1 / directionalShadowMapSize.height : 0;
    gl.uniform2f(this.uniforms.directionalShadowTexelSize, texelX, texelY);
    gl.uniform3f(this.uniforms.cameraPosition, cameraPosition[0], cameraPosition[1], cameraPosition[2]);

    const pcfRadius = config.shadows.filter === 'pcf-5x5' ? 2 : config.shadows.filter === 'pcf-3x3' ? 1 : 0;
    gl.uniform1f(this.uniforms.pcfRadius, pcfRadius);
    const atlasTexelX = config.shadows.atlasSize > 0 ? 1 / config.shadows.atlasSize : 0;
    const atlasTexelY = config.shadows.atlasSize > 0 ? 1 / config.shadows.atlasSize : 0;
    gl.uniform2f(this.uniforms.pointSpotShadowTexelSize, atlasTexelX, atlasTexelY);

    gl.uniform1f(this.uniforms.directionalShadowEnabled, directionalShadowTexture && directionalCascades.length > 0 ? 1 : 0);
    gl.uniform1f(this.uniforms.shadowBias, Math.max(0.00001, config.shadows.shadowMapBias));
    gl.uniform1f(this.uniforms.shadowStrength, Math.max(0, Math.min(1, config.shadows.shadowMapStrength)));

    const entryByLight = new Map<number, SpotPointShadowRenderEntry[]>();
    for (const entry of pointSpotEntries) {
      const list = entryByLight.get(entry.lightId) ?? [];
      list.push(entry);
      entryByLight.set(entry.lightId, list);
    }

    const spotLights = scene.lights.filter((light) => light.type === 'spot').slice(0, MAX_SPOT_LIGHTS);
    const spotPosRange = new Float32Array(MAX_SPOT_LIGHTS * 4);
    const spotDirOuter = new Float32Array(MAX_SPOT_LIGHTS * 4);
    const spotColorIntensity = new Float32Array(MAX_SPOT_LIGHTS * 4);
    const spotInnerCos = new Float32Array(MAX_SPOT_LIGHTS);
    const spotShadowEnabled = new Float32Array(MAX_SPOT_LIGHTS);
    const spotShadowRect = new Float32Array(MAX_SPOT_LIGHTS * 4);
    const spotShadowMatrices = new Float32Array(MAX_SPOT_LIGHTS * 16);
    for (let index = 0; index < spotLights.length; index += 1) {
      const light = spotLights[index];
      const base = index * 4;
      spotPosRange[base + 0] = light.position[0];
      spotPosRange[base + 1] = light.position[1];
      spotPosRange[base + 2] = light.position[2];
      spotPosRange[base + 3] = light.range;
      spotDirOuter[base + 0] = light.direction[0];
      spotDirOuter[base + 1] = light.direction[1];
      spotDirOuter[base + 2] = light.direction[2];
      spotDirOuter[base + 3] = light.outerConeCos;
      spotColorIntensity[base + 0] = light.color[0];
      spotColorIntensity[base + 1] = light.color[1];
      spotColorIntensity[base + 2] = light.color[2];
      spotColorIntensity[base + 3] = light.intensity;
      spotInnerCos[index] = light.innerConeCos;

      const lightEntries = entryByLight.get(light.id) ?? [];
      const spotEntry = lightEntries.find((entry) => entry.projection === 'spot');
      if (spotEntry) {
        spotShadowEnabled[index] = 1;
        spotShadowRect.set(spotEntry.uvRect, base);
        spotShadowMatrices.set(spotEntry.lightViewProjection, index * 16);
      } else {
        spotShadowEnabled[index] = 0;
        spotShadowRect.set([0, 0, 0, 0], base);
        spotShadowMatrices.set(IDENTITY_MATRIX, index * 16);
      }
    }
    gl.uniform1i(this.uniforms.spotLightCount, spotLights.length);
    gl.uniform4fv(this.uniforms.spotLightPositionRange, spotPosRange);
    gl.uniform4fv(this.uniforms.spotLightDirectionOuterCos, spotDirOuter);
    gl.uniform4fv(this.uniforms.spotLightColorIntensity, spotColorIntensity);
    gl.uniform1fv(this.uniforms.spotLightInnerCos, spotInnerCos);
    gl.uniform1fv(this.uniforms.spotLightShadowEnabled, spotShadowEnabled);
    gl.uniform4fv(this.uniforms.spotLightShadowRect, spotShadowRect);
    gl.uniformMatrix4fv(this.uniforms.spotLightShadowMatrix, false, spotShadowMatrices);

    const pointLights = scene.lights.filter((light) => light.type === 'point').slice(0, MAX_POINT_LIGHTS);
    const pointPosRange = new Float32Array(MAX_POINT_LIGHTS * 4);
    const pointColorIntensity = new Float32Array(MAX_POINT_LIGHTS * 4);
    const pointShadowEnabled = new Float32Array(MAX_POINT_LIGHTS);
    const pointShadowRect = new Float32Array(MAX_POINT_LIGHTS * 6 * 4);
    const pointShadowMatrices = new Float32Array(MAX_POINT_LIGHTS * 6 * 16);
    for (let index = 0; index < pointLights.length; index += 1) {
      const light = pointLights[index];
      const base = index * 4;
      pointPosRange[base + 0] = light.position[0];
      pointPosRange[base + 1] = light.position[1];
      pointPosRange[base + 2] = light.position[2];
      pointPosRange[base + 3] = light.range;
      pointColorIntensity[base + 0] = light.color[0];
      pointColorIntensity[base + 1] = light.color[1];
      pointColorIntensity[base + 2] = light.color[2];
      pointColorIntensity[base + 3] = light.intensity;

      const lightEntries = entryByLight.get(light.id) ?? [];
      let hasAnyFace = false;
      for (let face = 0; face < 6; face += 1) {
        const entry = lightEntries.find((candidate) => candidate.projection === 'point-face' && candidate.faceIndex === face);
        const rectOffset = (index * 6 + face) * 4;
        const matrixOffset = (index * 6 + face) * 16;
        if (entry) {
          hasAnyFace = true;
          pointShadowRect.set(entry.uvRect, rectOffset);
          pointShadowMatrices.set(entry.lightViewProjection, matrixOffset);
        } else {
          pointShadowRect.set([0, 0, 0, 0], rectOffset);
          pointShadowMatrices.set(IDENTITY_MATRIX, matrixOffset);
        }
      }
      pointShadowEnabled[index] = hasAnyFace ? 1 : 0;
    }
    gl.uniform1i(this.uniforms.pointLightCount, pointLights.length);
    gl.uniform4fv(this.uniforms.pointLightPositionRange, pointPosRange);
    gl.uniform4fv(this.uniforms.pointLightColorIntensity, pointColorIntensity);
    gl.uniform1fv(this.uniforms.pointLightShadowEnabled, pointShadowEnabled);
    gl.uniform4fv(this.uniforms.pointLightShadowRect, pointShadowRect);
    gl.uniformMatrix4fv(this.uniforms.pointLightShadowMatrix, false, pointShadowMatrices);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  getColorTexture(): WebGLTexture | null {
    return this.colorTexture;
  }

  dispose(): void {
    if (this.framebuffer) {
      this.gl.deleteFramebuffer(this.framebuffer);
      this.framebuffer = null;
    }
    if (this.colorTexture) {
      this.gl.deleteTexture(this.colorTexture);
      this.colorTexture = null;
    }
    this.gl.deleteProgram(this.program);
  }

  private recreateResources(): void {
    const gl = this.gl;
    if (this.framebuffer) {
      gl.deleteFramebuffer(this.framebuffer);
      this.framebuffer = null;
    }
    if (this.colorTexture) {
      gl.deleteTexture(this.colorTexture);
      this.colorTexture = null;
    }

    const framebuffer = gl.createFramebuffer();
    const colorTexture = gl.createTexture();
    if (!framebuffer || !colorTexture) {
      throw new Error('Failed to allocate deferred lighting resources.');
    }

    this.framebuffer = framebuffer;
    this.colorTexture = colorTexture;

    const usesFloatColor = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const internalFormat = usesFloatColor ? gl.RGBA16F : gl.RGBA8;
    const type = usesFloatColor ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    gl.bindTexture(gl.TEXTURE_2D, colorTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, this.width, this.height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTexture, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Deferred lighting framebuffer incomplete (status ${status}).`);
    }
  }
}
