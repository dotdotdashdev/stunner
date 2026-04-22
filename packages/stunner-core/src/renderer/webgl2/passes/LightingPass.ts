import type { RendererConfig } from '../../config/RendererConfig';
import type { RenderLight } from '../../lights/LightTypes';
import type { RenderScene } from '../../mesh/SceneTypes';
import { assignLightsToClusters, createClusterAssignmentScratch } from '../../cluster/ClusterAssignment';
import { createClusterGridInfo } from '../../cluster/ClusterGrid';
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
  fillLightStrength: WebGLUniformLocation;
  environmentSpecularStrength: WebGLUniformLocation;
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
  shadowMinVisibility: WebGLUniformLocation;
  pcfRadius: WebGLUniformLocation;
  pointSpotShadowAtlas: WebGLUniformLocation;
  pointSpotShadowTexelSize: WebGLUniformLocation;
  clusterRecords: WebGLUniformLocation;
  clusterRecordsSize: WebGLUniformLocation;
  clusterLightIndices: WebGLUniformLocation;
  clusterLightIndicesSize: WebGLUniformLocation;
  clusterGrid: WebGLUniformLocation;
  clusterDepth: WebGLUniformLocation;
  clusterMaxLightsPerPixel: WebGLUniformLocation;
  cameraViewMatrix: WebGLUniformLocation;
  clusteredLightCount: WebGLUniformLocation;
  lightPositionRange: WebGLUniformLocation;
  lightColorType: WebGLUniformLocation;
  lightDirectionOuterCos: WebGLUniformLocation;
  lightExtra: WebGLUniformLocation;
  lightTextureSize: WebGLUniformLocation;
  shadowMatrixTexture: WebGLUniformLocation;
  shadowMatrixTextureSize: WebGLUniformLocation;
  shadowRectTexture: WebGLUniformLocation;
  shadowRectTextureSize: WebGLUniformLocation;
};

const IDENTITY_MATRIX = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

const MAX_CLUSTER_LIGHTS_PER_PIXEL = 128;

type ClusteredLightType = 'point' | 'spot';

type ClusteredLight = {
  type: ClusteredLightType;
  id: number;
  position: [number, number, number];
  direction: [number, number, number];
  color: [number, number, number];
  intensity: number;
  range: number;
  innerConeCos: number;
  outerConeCos: number;
};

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
    -Math.sin(elevation),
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
  const direction = scene.keyLightDirection
    ? normalize(scene.keyLightDirection)
    : directionFromAngles(config.globalIllumination.keyLightAzimuthDeg, config.globalIllumination.keyLightElevationDeg);

  const keyLightColor = config.globalIllumination.keyLightColor;
  const directionalEnabled = (scene.directionalLightingEnabled ?? true) && config.globalIllumination.keyLightEnabled;
  const intensity = directionalEnabled
    ? (scene.directionalLightingIntensity ?? 1) * config.globalIllumination.keyLightIntensity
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
  private clusterRecordTexture: WebGLTexture | null = null;
  private clusterIndexTexture: WebGLTexture | null = null;
  private lightPositionRangeTexture: WebGLTexture | null = null;
  private lightColorTypeTexture: WebGLTexture | null = null;
  private lightDirectionOuterCosTexture: WebGLTexture | null = null;
  private lightExtraTexture: WebGLTexture | null = null;
  private shadowMatrixTexture: WebGLTexture | null = null;
  private shadowRectTexture: WebGLTexture | null = null;
  private clusterRecordTextureSize: [number, number] = [1, 1];
  private clusterIndexTextureSize: [number, number] = [1, 1];
  private lightTextureSize: [number, number] = [1, 1];
  private shadowMatrixTextureSize: [number, number] = [1, 1];
  private shadowRectTextureSize: [number, number] = [1, 1];
  private maxTextureSize = 4096;
  private width = 1;
  private height = 1;
  private readonly clusterAssignmentScratch = createClusterAssignmentScratch();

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
      fillLightStrength: getUniformLocation(gl, this.program, 'uFillLightStrength'),
      environmentSpecularStrength: getUniformLocation(gl, this.program, 'uEnvironmentSpecularStrength'),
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
      shadowMinVisibility: getUniformLocation(gl, this.program, 'uShadowMinVisibility'),
      pcfRadius: getUniformLocation(gl, this.program, 'uPcfRadius'),
      pointSpotShadowAtlas: getUniformLocation(gl, this.program, 'uPointSpotShadowAtlas'),
      pointSpotShadowTexelSize: getUniformLocation(gl, this.program, 'uPointSpotShadowTexelSize'),
      clusterRecords: getUniformLocation(gl, this.program, 'uClusterRecords'),
      clusterRecordsSize: getUniformLocation(gl, this.program, 'uClusterRecordsSize'),
      clusterLightIndices: getUniformLocation(gl, this.program, 'uClusterLightIndices'),
      clusterLightIndicesSize: getUniformLocation(gl, this.program, 'uClusterLightIndicesSize'),
      clusterGrid: getUniformLocation(gl, this.program, 'uClusterGrid'),
      clusterDepth: getUniformLocation(gl, this.program, 'uClusterDepth'),
      clusterMaxLightsPerPixel: getUniformLocation(gl, this.program, 'uClusterMaxLightsPerPixel'),
      cameraViewMatrix: getUniformLocation(gl, this.program, 'uCameraViewMatrix'),
      clusteredLightCount: getUniformLocation(gl, this.program, 'uClusteredLightCount'),
      lightPositionRange: getUniformLocation(gl, this.program, 'uLightPositionRange'),
      lightColorType: getUniformLocation(gl, this.program, 'uLightColorType'),
      lightDirectionOuterCos: getUniformLocation(gl, this.program, 'uLightDirectionOuterCos'),
      lightExtra: getUniformLocation(gl, this.program, 'uLightExtra'),
      lightTextureSize: getUniformLocation(gl, this.program, 'uLightTextureSize'),
      shadowMatrixTexture: getUniformLocation(gl, this.program, 'uShadowMatrixTexture'),
      shadowMatrixTextureSize: getUniformLocation(gl, this.program, 'uShadowMatrixTextureSize'),
      shadowRectTexture: getUniformLocation(gl, this.program, 'uShadowRectTexture'),
      shadowRectTextureSize: getUniformLocation(gl, this.program, 'uShadowRectTextureSize'),
    };
    this.maxTextureSize = Math.max(1, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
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
    cameraViewMatrix: Float32Array,
    cameraNear: number,
    cameraFar: number,
    cameraFovYRadians: number,
    cameraAspectRatio: number,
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
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, this.clusterRecordTexture);
    gl.uniform1i(this.uniforms.clusterRecords, 6);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, this.clusterIndexTexture);
    gl.uniform1i(this.uniforms.clusterLightIndices, 7);
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, this.lightPositionRangeTexture);
    gl.uniform1i(this.uniforms.lightPositionRange, 8);
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, this.lightColorTypeTexture);
    gl.uniform1i(this.uniforms.lightColorType, 9);
    gl.activeTexture(gl.TEXTURE10);
    gl.bindTexture(gl.TEXTURE_2D, this.lightDirectionOuterCosTexture);
    gl.uniform1i(this.uniforms.lightDirectionOuterCos, 10);
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D, this.lightExtraTexture);
    gl.uniform1i(this.uniforms.lightExtra, 11);
    gl.activeTexture(gl.TEXTURE12);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMatrixTexture);
    gl.uniform1i(this.uniforms.shadowMatrixTexture, 12);
    gl.activeTexture(gl.TEXTURE13);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowRectTexture);
    gl.uniform1i(this.uniforms.shadowRectTexture, 13);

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
    gl.uniform1f(this.uniforms.fillLightStrength, Math.max(0, config.globalIllumination.fillLightStrength));
    gl.uniform1f(this.uniforms.environmentSpecularStrength, Math.max(0, config.globalIllumination.environmentSpecularStrength));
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
    gl.uniformMatrix4fv(this.uniforms.cameraViewMatrix, false, cameraViewMatrix);

    gl.uniform1f(this.uniforms.directionalShadowEnabled, directionalShadowTexture && directionalCascades.length > 0 ? 1 : 0);
    gl.uniform1f(this.uniforms.shadowBias, Math.max(0.00001, config.shadows.shadowMapBias));
    gl.uniform1f(this.uniforms.shadowStrength, Math.max(0, Math.min(1, config.shadows.shadowMapStrength)));
    gl.uniform1f(this.uniforms.shadowMinVisibility, Math.max(0, Math.min(1, config.globalIllumination.shadowMinVisibility)));

    const entryByLight = new Map<number, SpotPointShadowRenderEntry[]>();
    for (const entry of pointSpotEntries) {
      const list = entryByLight.get(entry.lightId) ?? [];
      list.push(entry);
      entryByLight.set(entry.lightId, list);
    }

    const clusteredLights = this.buildClusteredLights(scene, config);
    const clusteredLightCount = clusteredLights.length;
    const maxClusterLightsPerPixel = Math.max(
      1,
      Math.min(MAX_CLUSTER_LIGHTS_PER_PIXEL, Math.floor(config.clustered.maxLightsPerCluster)),
    );
    const clusterGrid = createClusterGridInfo(this.width, this.height, config.clustered);
    const tanHalfFovY = Math.tan(this.clampRadians(0.5 * cameraFovYRadians));
    const tanHalfFovX = tanHalfFovY * Math.max(0.0001, cameraAspectRatio);
    const viewSpaceLights = this.toViewSpaceLights(clusteredLights, cameraViewMatrix);
    const assignment = assignLightsToClusters({
      grid: clusterGrid,
      nearPlane: cameraNear,
      farPlane: cameraFar,
      zPolicy: 'hybrid-log',
      lights: viewSpaceLights,
      tanHalfFovX,
      tanHalfFovY,
    }, this.clusterAssignmentScratch);
    const cappedAssignment = this.capClusterLists(assignment, maxClusterLightsPerPixel);
    this.uploadClusterTextures(cappedAssignment.offsets, cappedAssignment.counts, cappedAssignment.lightIndices);

    const lightPayload = this.buildClusterLightPayload(clusteredLights, entryByLight);
    this.uploadLightTextures(lightPayload);

    gl.uniform2i(this.uniforms.clusterRecordsSize, this.clusterRecordTextureSize[0], this.clusterRecordTextureSize[1]);
    gl.uniform2i(this.uniforms.clusterLightIndicesSize, this.clusterIndexTextureSize[0], this.clusterIndexTextureSize[1]);
    gl.uniform4f(
      this.uniforms.clusterGrid,
      clusterGrid.clustersX,
      clusterGrid.clustersY,
      clusterGrid.clustersZ,
      Math.max(1, maxClusterLightsPerPixel),
    );
    gl.uniform4f(this.uniforms.clusterDepth, cameraNear, cameraFar, config.clustered.tileSizeX, config.clustered.tileSizeY);
    gl.uniform1i(this.uniforms.clusterMaxLightsPerPixel, maxClusterLightsPerPixel);
    gl.uniform1i(this.uniforms.clusteredLightCount, clusteredLightCount);
    gl.uniform2i(this.uniforms.lightTextureSize, this.lightTextureSize[0], this.lightTextureSize[1]);
    gl.uniform2i(this.uniforms.shadowMatrixTextureSize, this.shadowMatrixTextureSize[0], this.shadowMatrixTextureSize[1]);
    gl.uniform2i(this.uniforms.shadowRectTextureSize, this.shadowRectTextureSize[0], this.shadowRectTextureSize[1]);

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
    this.disposeDataTexture('clusterRecordTexture');
    this.disposeDataTexture('clusterIndexTexture');
    this.disposeDataTexture('lightPositionRangeTexture');
    this.disposeDataTexture('lightColorTypeTexture');
    this.disposeDataTexture('lightDirectionOuterCosTexture');
    this.disposeDataTexture('lightExtraTexture');
    this.disposeDataTexture('shadowMatrixTexture');
    this.disposeDataTexture('shadowRectTexture');
    this.gl.deleteProgram(this.program);
  }

  private buildClusteredLights(scene: RenderScene, config: RendererConfig): ClusteredLight[] {
    const maxLights = Math.max(0, config.webgl2.maxPointLights + config.webgl2.maxSpotLights);
    if (maxLights === 0) {
      return [];
    }
    const clusteredLights: ClusteredLight[] = [];
    for (const light of scene.lights) {
      if (clusteredLights.length >= maxLights) {
        break;
      }
      if (light.type === 'point') {
        clusteredLights.push({
          type: 'point',
          id: light.id,
          position: [light.position[0], light.position[1], light.position[2]],
          direction: [0, 0, 0],
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          range: light.range,
          innerConeCos: -1,
          outerConeCos: -1,
        });
      } else if (light.type === 'spot') {
        const normalizedDir = normalize(light.direction);
        clusteredLights.push({
          type: 'spot',
          id: light.id,
          position: [light.position[0], light.position[1], light.position[2]],
          direction: [normalizedDir[0], normalizedDir[1], normalizedDir[2]],
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          range: light.range,
          innerConeCos: light.innerConeCos,
          outerConeCos: light.outerConeCos,
        });
      }
    }
    return clusteredLights;
  }

  private toViewSpaceLights(clusteredLights: ClusteredLight[], cameraViewMatrix: Float32Array): RenderLight[] {
    const viewLights: RenderLight[] = [];
    for (const light of clusteredLights) {
      const position = this.transformPoint(cameraViewMatrix, light.position);
      if (light.type === 'point') {
        viewLights.push({
          type: 'point',
          id: light.id,
          position,
          range: light.range,
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          castsShadows: false,
          shadowIndex: -1,
        });
      } else {
        viewLights.push({
          type: 'spot',
          id: light.id,
          position,
          direction: [light.direction[0], light.direction[1], light.direction[2]],
          range: light.range,
          innerConeCos: light.innerConeCos,
          outerConeCos: light.outerConeCos,
          color: [light.color[0], light.color[1], light.color[2]],
          intensity: light.intensity,
          castsShadows: false,
          shadowIndex: -1,
        });
      }
    }
    return viewLights;
  }

  private transformPoint(matrix: Float32Array, point: [number, number, number]): [number, number, number] {
    const x = matrix[0] * point[0] + matrix[4] * point[1] + matrix[8] * point[2] + matrix[12];
    const y = matrix[1] * point[0] + matrix[5] * point[1] + matrix[9] * point[2] + matrix[13];
    const z = matrix[2] * point[0] + matrix[6] * point[1] + matrix[10] * point[2] + matrix[14];
    return [x, y, z];
  }

  private clampRadians(value: number): number {
    return Math.max(0.01, Math.min(Math.PI - 0.01, value));
  }

  private capClusterLists(
    offsets: { offsets: Uint32Array; counts: Uint32Array; lightIndices: Uint32Array },
    maxLightsPerCluster: number,
  ): { offsets: Uint32Array; counts: Uint32Array; lightIndices: Uint32Array } {
    const nextOffsets = new Uint32Array(offsets.offsets.length);
    const nextCounts = new Uint32Array(offsets.counts.length);
    const collected: number[] = [];
    for (let clusterIndex = 0; clusterIndex < offsets.counts.length; clusterIndex += 1) {
      nextOffsets[clusterIndex] = collected.length;
      const clusterOffset = offsets.offsets[clusterIndex];
      const clusterCount = Math.min(offsets.counts[clusterIndex], maxLightsPerCluster);
      nextCounts[clusterIndex] = clusterCount;
      for (let i = 0; i < clusterCount; i += 1) {
        collected.push(offsets.lightIndices[clusterOffset + i]);
      }
    }
    return {
      offsets: nextOffsets,
      counts: nextCounts,
      lightIndices: Uint32Array.from(collected),
    };
  }

  private uploadClusterTextures(offsets: Uint32Array, counts: Uint32Array, lightIndices: Uint32Array): void {
    const recordData = new Float32Array(Math.max(1, counts.length) * 2);
    for (let clusterIndex = 0; clusterIndex < counts.length; clusterIndex += 1) {
      const base = clusterIndex * 2;
      recordData[base + 0] = offsets[clusterIndex];
      recordData[base + 1] = counts[clusterIndex];
    }
    const indexData = new Float32Array(Math.max(1, lightIndices.length));
    for (let index = 0; index < lightIndices.length; index += 1) {
      indexData[index] = lightIndices[index];
    }

    this.clusterRecordTextureSize = this.uploadFloatTexture(
      'clusterRecordTexture',
      recordData,
      2,
      this.gl.RG32F,
      this.gl.RG,
    );
    this.clusterIndexTextureSize = this.uploadFloatTexture(
      'clusterIndexTexture',
      indexData,
      1,
      this.gl.R32F,
      this.gl.RED,
    );
  }

  private buildClusterLightPayload(
    clusteredLights: ClusteredLight[],
    entryByLight: Map<number, SpotPointShadowRenderEntry[]>,
  ): {
    positionRange: Float32Array;
    colorType: Float32Array;
    directionOuterCos: Float32Array;
    extra: Float32Array;
    shadowMatrices: Float32Array;
    shadowRects: Float32Array;
  } {
    const positionRange = new Float32Array(Math.max(1, clusteredLights.length) * 4);
    const colorType = new Float32Array(Math.max(1, clusteredLights.length) * 4);
    const directionOuterCos = new Float32Array(Math.max(1, clusteredLights.length) * 4);
    const extra = new Float32Array(Math.max(1, clusteredLights.length) * 4);
    const shadowMatrices: number[] = [];
    const shadowRects: number[] = [];

    const pushShadowProjection = (matrix: Float32Array, rect: [number, number, number, number]): void => {
      for (let index = 0; index < 16; index += 1) {
        shadowMatrices.push(matrix[index]);
      }
      shadowRects.push(rect[0], rect[1], rect[2], rect[3]);
    };

    for (let lightIndex = 0; lightIndex < clusteredLights.length; lightIndex += 1) {
      const light = clusteredLights[lightIndex];
      const base = lightIndex * 4;
      positionRange[base + 0] = light.position[0];
      positionRange[base + 1] = light.position[1];
      positionRange[base + 2] = light.position[2];
      positionRange[base + 3] = light.range;
      colorType[base + 0] = light.color[0];
      colorType[base + 1] = light.color[1];
      colorType[base + 2] = light.color[2];
      colorType[base + 3] = light.type === 'spot' ? 1 : 0;
      directionOuterCos[base + 0] = light.direction[0];
      directionOuterCos[base + 1] = light.direction[1];
      directionOuterCos[base + 2] = light.direction[2];
      directionOuterCos[base + 3] = light.outerConeCos;
      extra[base + 0] = light.innerConeCos;
      extra[base + 1] = light.intensity;

      const entries = entryByLight.get(light.id) ?? [];
      const shadowBaseIndex = Math.floor(shadowRects.length / 4);
      if (light.type === 'spot') {
        const spotEntry = entries.find((entry) => entry.projection === 'spot');
        if (spotEntry) {
          extra[base + 2] = 1;
          extra[base + 3] = shadowBaseIndex;
          pushShadowProjection(spotEntry.lightViewProjection, spotEntry.uvRect);
        } else {
          extra[base + 2] = 0;
          extra[base + 3] = -1;
        }
      } else {
        let hasFace = false;
        for (let face = 0; face < 6; face += 1) {
          const faceEntry = entries.find((entry) => entry.projection === 'point-face' && entry.faceIndex === face);
          if (faceEntry) {
            hasFace = true;
            pushShadowProjection(faceEntry.lightViewProjection, faceEntry.uvRect);
          } else {
            pushShadowProjection(IDENTITY_MATRIX, [0, 0, 0, 0]);
          }
        }
        extra[base + 2] = hasFace ? 1 : 0;
        extra[base + 3] = hasFace ? shadowBaseIndex : -1;
      }
    }

    return {
      positionRange,
      colorType,
      directionOuterCos,
      extra,
      shadowMatrices: Float32Array.from(shadowMatrices.length > 0 ? shadowMatrices : IDENTITY_MATRIX),
      shadowRects: Float32Array.from(shadowRects.length > 0 ? shadowRects : [0, 0, 0, 0]),
    };
  }

  private uploadLightTextures(payload: {
    positionRange: Float32Array;
    colorType: Float32Array;
    directionOuterCos: Float32Array;
    extra: Float32Array;
    shadowMatrices: Float32Array;
    shadowRects: Float32Array;
  }): void {
    this.lightTextureSize = this.uploadFloatTexture(
      'lightPositionRangeTexture',
      payload.positionRange,
      4,
      this.gl.RGBA32F,
      this.gl.RGBA,
    );
    this.uploadFloatTexture('lightColorTypeTexture', payload.colorType, 4, this.gl.RGBA32F, this.gl.RGBA);
    this.uploadFloatTexture('lightDirectionOuterCosTexture', payload.directionOuterCos, 4, this.gl.RGBA32F, this.gl.RGBA);
    this.uploadFloatTexture('lightExtraTexture', payload.extra, 4, this.gl.RGBA32F, this.gl.RGBA);

    const matrixTexelData = new Float32Array(Math.max(4, Math.floor(payload.shadowMatrices.length / 4) * 4));
    for (let matrixOffset = 0; matrixOffset < payload.shadowMatrices.length; matrixOffset += 16) {
      const matrixIndex = Math.floor(matrixOffset / 16);
      for (let column = 0; column < 4; column += 1) {
        const texelIndex = matrixIndex * 4 + column;
        const texelBase = texelIndex * 4;
        const matrixBase = matrixOffset + column * 4;
        matrixTexelData[texelBase + 0] = payload.shadowMatrices[matrixBase + 0] ?? 0;
        matrixTexelData[texelBase + 1] = payload.shadowMatrices[matrixBase + 1] ?? 0;
        matrixTexelData[texelBase + 2] = payload.shadowMatrices[matrixBase + 2] ?? 0;
        matrixTexelData[texelBase + 3] = payload.shadowMatrices[matrixBase + 3] ?? 0;
      }
    }
    this.shadowMatrixTextureSize = this.uploadFloatTexture(
      'shadowMatrixTexture',
      matrixTexelData,
      4,
      this.gl.RGBA32F,
      this.gl.RGBA,
    );
    this.shadowRectTextureSize = this.uploadFloatTexture(
      'shadowRectTexture',
      payload.shadowRects,
      4,
      this.gl.RGBA32F,
      this.gl.RGBA,
    );
  }

  private uploadFloatTexture(
    field:
      | 'clusterRecordTexture'
      | 'clusterIndexTexture'
      | 'lightPositionRangeTexture'
      | 'lightColorTypeTexture'
      | 'lightDirectionOuterCosTexture'
      | 'lightExtraTexture'
      | 'shadowMatrixTexture'
      | 'shadowRectTexture',
    data: Float32Array,
    components: 1 | 2 | 4,
    internalFormat: number,
    format: number,
  ): [number, number] {
    const gl = this.gl;
    let texture = this[field];
    if (!texture) {
      texture = gl.createTexture();
      if (!texture) {
        throw new Error('Failed to allocate WebGL2 clustered data texture.');
      }
      this[field] = texture;
    }

    const itemCount = Math.max(1, Math.ceil(data.length / components));
    const width = Math.min(this.maxTextureSize, Math.max(1, itemCount));
    const height = Math.max(1, Math.ceil(itemCount / width));
    const texelCount = width * height;
    const padded = new Float32Array(texelCount * components);
    padded.set(data.subarray(0, Math.min(data.length, padded.length)));

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, gl.FLOAT, padded);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return [width, height];
  }

  private disposeDataTexture(
    field:
      | 'clusterRecordTexture'
      | 'clusterIndexTexture'
      | 'lightPositionRangeTexture'
      | 'lightColorTypeTexture'
      | 'lightDirectionOuterCosTexture'
      | 'lightExtraTexture'
      | 'shadowMatrixTexture'
      | 'shadowRectTexture',
  ): void {
    const texture = this[field];
    if (texture) {
      this.gl.deleteTexture(texture);
      this[field] = null;
    }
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
