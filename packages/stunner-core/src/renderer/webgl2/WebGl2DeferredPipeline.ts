import type { Camera } from '../../camera/Camera';
import type { RendererConfig } from '../config/RendererConfig';
import type { RenderPassTimingResult } from '../graph/RenderGraphTypes';
import type { RenderScene } from '../mesh/SceneTypes';
import { WebGl2ResourceManager } from './WebGl2ResourceManager';
import { getUniformLocation, linkProgram } from './WebGl2ShaderLib';
import { GBufferPass } from './passes/GBufferPass';
import { LightingPass } from './passes/LightingPass';
import { AmbientOcclusionPass } from './passes/AmbientOcclusionPass';
import { BloomPass } from './passes/BloomPass';
import { EmissiveEffectsPass } from './passes/EmissiveEffectsPass';
import { DepthOfFieldPass } from './passes/DepthOfFieldPass';
import { MotionBlurPass } from './passes/MotionBlurPass';
import { CompositePass } from './passes/CompositePass';
import { ReflectionsPass } from './passes/ReflectionsPass';
import { AntiAliasingPass } from './passes/AntiAliasingPass';
import { ShadowAtlasPass } from './passes/ShadowAtlasPass';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from './shaders/fullscreen-quad.vert.glsl';
import { GBUFFER_DEBUG_PRESENT_FRAGMENT_SHADER } from './shaders/gbuffer-debug-present.frag.glsl';

const DEFAULT_UPPER_SKY: [number, number, number] = [0.12, 0.18, 0.28];

const WEBGL2_DEBUG_MODES: Record<string, { attachment: 0 | 1 | 2 | 3; presentMode: 0 | 1 | 2 | 3 }> = {
  'gbuffer-albedo': { attachment: 0, presentMode: 0 },
  'metallic-buffer': { attachment: 0, presentMode: 2 },
  'roughness-buffer': { attachment: 1, presentMode: 3 },
  'gbuffer-normals': { attachment: 1, presentMode: 0 },
  'gbuffer-depth': { attachment: 0, presentMode: 1 },
  'ssao-buffer': { attachment: 0, presentMode: 0 },
  'emissive-buffer': { attachment: 2, presentMode: 0 },
};

type PresentUniforms = {
  colorTexture: WebGLUniformLocation;
  depthTexture: WebGLUniformLocation;
  presentMode: WebGLUniformLocation;
};

export type WebGl2InjectionPoint = 'pre-composite';

export type WebGl2InjectionContext = {
  gl: WebGL2RenderingContext;
  config: Readonly<RendererConfig>;
  frameIndex: number;
  timeSeconds: number;
  deltaTimeMs: number;
  width: number;
  height: number;
  colorTexture: WebGLTexture;
  depthTexture: WebGLTexture;
  normalTexture: WebGLTexture;
};

export type WebGl2InjectionStage = {
  name: string;
  injectionPoint: WebGl2InjectionPoint;
  execute: (context: WebGl2InjectionContext) => void;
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
    Math.sin(elevation),
    Math.sin(azimuth) * horizontal,
  ]);
};

export class WebGl2DeferredPipeline {
  private readonly gl: WebGL2RenderingContext;
  private readonly resources: WebGl2ResourceManager;
  private readonly shadowAtlasPass: ShadowAtlasPass;
  private readonly gBufferPass: GBufferPass;
  private readonly lightingPass: LightingPass;
  private readonly ambientOcclusionPass: AmbientOcclusionPass;
  private readonly bloomPass: BloomPass;
  private readonly emissiveEffectsPass: EmissiveEffectsPass;
  private readonly depthOfFieldPass: DepthOfFieldPass;
  private readonly motionBlurPass: MotionBlurPass;
  private readonly compositePass: CompositePass;
  private readonly reflectionsPass: ReflectionsPass;
  private readonly antiAliasingPass: AntiAliasingPass;
  private readonly presentProgram: WebGLProgram;
  private readonly presentUniforms: PresentUniforms;
  private readonly stages: WebGl2InjectionStage[];
  private latestPostTexture: WebGLTexture | null = null;
  private warnedNoFloatSupport = false;
  private readonly camera: Camera;
  private previousCameraLocation: [number, number, number] | null = null;
  private canvasWidth = 1;
  private canvasHeight = 1;
  private renderWidth = 1;
  private renderHeight = 1;
  private renderScale = 1;

  constructor(gl: WebGL2RenderingContext, camera: Camera, stages?: WebGl2InjectionStage[]) {
    this.gl = gl;
    this.camera = camera;
    this.resources = new WebGl2ResourceManager(gl);
    this.shadowAtlasPass = new ShadowAtlasPass(gl);
    this.gBufferPass = new GBufferPass(gl);
    this.lightingPass = new LightingPass(gl);
    this.ambientOcclusionPass = new AmbientOcclusionPass(gl);
    this.bloomPass = new BloomPass(gl);
    this.emissiveEffectsPass = new EmissiveEffectsPass(gl);
    this.depthOfFieldPass = new DepthOfFieldPass(gl);
    this.motionBlurPass = new MotionBlurPass(gl);
    this.compositePass = new CompositePass(gl);
    this.reflectionsPass = new ReflectionsPass(gl);
    this.antiAliasingPass = new AntiAliasingPass(gl);
    this.presentProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, GBUFFER_DEBUG_PRESENT_FRAGMENT_SHADER);
    this.presentUniforms = {
      colorTexture: getUniformLocation(gl, this.presentProgram, 'uColorTexture'),
      depthTexture: getUniformLocation(gl, this.presentProgram, 'uDepthTexture'),
      presentMode: getUniformLocation(gl, this.presentProgram, 'uPresentMode'),
    };
    this.stages = stages ?? [];
  }

  resize(width: number, height: number): void {
    this.canvasWidth = Math.max(1, Math.floor(width));
    this.canvasHeight = Math.max(1, Math.floor(height));
  }

  render(
    scene: RenderScene | null,
    config: RendererConfig,
    timeSeconds: number,
    deltaTimeMs: number,
    frameIndex: number,
  ): RenderPassTimingResult[] {
    const timings: RenderPassTimingResult[] = [];
    this.updateRenderResolution(config);
    const capabilities = this.resources.getCapabilities();
    if (!capabilities.colorBufferFloatSupported && !this.warnedNoFloatSupport) {
      console.warn('[WebGl2DeferredPipeline] EXT_color_buffer_float unavailable. Deferred quality will be reduced.');
      this.warnedNoFloatSupport = true;
    }

    const shadowStart = performance.now();
    this.shadowAtlasPass.render(scene, config, this.camera);
    timings.push({
      passName: 'webgl2-shadows',
      cpuTimeMs: performance.now() - shadowStart,
    });

    const gBufferStart = performance.now();
    this.gBufferPass.render(scene, config, this.camera);
    timings.push({
      passName: 'webgl2-gbuffer',
      cpuTimeMs: performance.now() - gBufferStart,
    });

    if (scene) {
      const cameraLocation = this.camera.getDisplayLocation();
      const cameraDelta: [number, number, number] = this.previousCameraLocation
        ? [
          cameraLocation[0] - this.previousCameraLocation[0],
          cameraLocation[1] - this.previousCameraLocation[1],
          cameraLocation[2] - this.previousCameraLocation[2],
        ]
        : [0, 0, 0];
      this.previousCameraLocation = [cameraLocation[0], cameraLocation[1], cameraLocation[2]];
      const keyLightUv = this.resolveKeyLightUv(scene, config);

      const lightingStart = performance.now();
      const albedoMetallicTexture = this.gBufferPass.getAttachment(0);
      const normalRoughnessTexture = this.gBufferPass.getAttachment(1);
      const emissiveAoTexture = this.gBufferPass.getAttachment(2);
      const worldPositionTexture = this.gBufferPass.getAttachment(3);
      const directionalShadowTexture = this.shadowAtlasPass.getDirectionalDepthTexture();
      const directionalCascades = this.shadowAtlasPass.getDirectionalCascades();
      const directionalShadowMapSize = this.shadowAtlasPass.getDirectionalMapSize();
      const pointSpotShadowTexture = this.shadowAtlasPass.getPointSpotAtlasDepthTexture();
      const pointSpotEntries = this.shadowAtlasPass.getPointSpotEntries();
      const cameraPosition = this.camera.getDisplayLocation();
      const cameraViewMatrix = this.camera.getViewMatrix();
      const cameraNear = this.camera.getNear();
      const cameraFar = this.camera.getFar();
      const cameraFovYRadians = this.camera.getDisplayFovYRadians();
      const cameraAspectRatio = this.camera.getAspectRatio();
      if (albedoMetallicTexture && normalRoughnessTexture && emissiveAoTexture && worldPositionTexture) {
        this.lightingPass.render(
          scene,
          config,
          albedoMetallicTexture,
          normalRoughnessTexture,
          emissiveAoTexture,
          worldPositionTexture,
          directionalShadowTexture,
          directionalCascades,
          directionalShadowMapSize,
          cameraPosition,
          cameraViewMatrix,
          cameraNear,
          cameraFar,
          cameraFovYRadians,
          cameraAspectRatio,
          pointSpotShadowTexture,
          pointSpotEntries,
        );
      }
      let postTexture = this.lightingPass.getColorTexture();
      timings.push({
        passName: 'webgl2-lighting',
        cpuTimeMs: performance.now() - lightingStart,
      });

      const shouldRunAo =
        (config.ambientOcclusion.enabled || config.clustered.debugView === 'ssao-buffer')
        && normalRoughnessTexture
        && this.gBufferPass.getDepthTexture();
      if (shouldRunAo) {
        const aoStart = performance.now();
        const depthTexture = this.gBufferPass.getDepthTexture();
        if (postTexture && depthTexture) {
          this.ambientOcclusionPass.render(
            config,
            this.camera,
            postTexture,
            normalRoughnessTexture,
            depthTexture,
          );
          postTexture = this.ambientOcclusionPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-ssao',
          cpuTimeMs: performance.now() - aoStart,
        });
      }

      if (config.bloom.enabled) {
        const bloomStart = performance.now();
        if (postTexture) {
          this.bloomPass.render(config, postTexture);
          postTexture = this.bloomPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-bloom',
          cpuTimeMs: performance.now() - bloomStart,
        });
      }

      if (config.emissiveEffects.enabled) {
        const emissiveStart = performance.now();
        const depthTexture = this.gBufferPass.getDepthTexture();
        if (postTexture && emissiveAoTexture && depthTexture) {
          this.emissiveEffectsPass.render(config, postTexture, emissiveAoTexture, depthTexture, keyLightUv);
          postTexture = this.emissiveEffectsPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-emissive-effects',
          cpuTimeMs: performance.now() - emissiveStart,
        });
      }

      if (config.depthOfField.enabled) {
        const depthOfFieldStart = performance.now();
        const depthTexture = this.gBufferPass.getDepthTexture();
        if (postTexture && depthTexture) {
          this.depthOfFieldPass.render(config, this.camera, postTexture, depthTexture);
          postTexture = this.depthOfFieldPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-depth-of-field',
          cpuTimeMs: performance.now() - depthOfFieldStart,
        });
      }

      if (config.motionBlur.enabled) {
        const motionBlurStart = performance.now();
        const depthTexture = this.gBufferPass.getDepthTexture();
        if (postTexture && depthTexture) {
          this.motionBlurPass.render(config, postTexture, depthTexture, cameraDelta);
          postTexture = this.motionBlurPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-motion-blur',
          cpuTimeMs: performance.now() - motionBlurStart,
        });
      }

      {
        const depthTexture = this.gBufferPass.getDepthTexture();
        const normalTexture = this.gBufferPass.getAttachment(1);
        if (postTexture && depthTexture && normalTexture) {
          for (const stage of this.stages) {
            if (stage.injectionPoint !== 'pre-composite') {
              continue;
            }
            const stageStart = performance.now();
            try {
              stage.execute({
                gl: this.gl,
                config,
                frameIndex,
                timeSeconds,
                deltaTimeMs,
                width: this.renderWidth,
                height: this.renderHeight,
                colorTexture: postTexture,
                depthTexture,
                normalTexture,
              });
            } catch (error: unknown) {
              console.warn(`[WebGl2DeferredPipeline] Injection stage '${stage.name}' failed.`, error);
            }
            timings.push({
              passName: `webgl2-stage-${stage.name}`,
              cpuTimeMs: performance.now() - stageStart,
            });
          }
        }
      }

      {
        const compositeStart = performance.now();
        const depthTexture = this.gBufferPass.getDepthTexture();
        if (postTexture && worldPositionTexture && depthTexture) {
          this.compositePass.render(
            config,
            this.camera,
            postTexture,
            worldPositionTexture,
            depthTexture,
            keyLightUv,
          );
          postTexture = this.compositePass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-composite',
          cpuTimeMs: performance.now() - compositeStart,
        });
      }

      {
        const reflectionsStart = performance.now();
        const albedoMetallicTexture = this.gBufferPass.getAttachment(0);
        const emissiveAoTexture = this.gBufferPass.getAttachment(2);
        const depthTexture = this.gBufferPass.getDepthTexture();
        const hasReflectionProbes = (scene?.reflectionProbes?.length ?? 0) > 0;
        const hasPlanarReflections = (scene?.planarReflections?.length ?? 0) > 0;
        const effectiveReflectionMode = config.reflections.mode === 'screenSpace'
          ? 'probe'
          : config.reflections.mode;
        const probesEnabled =
          effectiveReflectionMode === 'probe'
          && config.reflections.probe.enabled
          && config.reflections.probe.strength > 0
          && hasReflectionProbes;
        const planarEnabled =
          effectiveReflectionMode === 'probe'
          && config.reflections.planar.enabled
          && config.reflections.planar.strength > 0
          && hasPlanarReflections;
        const shouldRunReflections = effectiveReflectionMode !== 'none' && (probesEnabled || planarEnabled);
        if (
          shouldRunReflections
          && scene
          && postTexture
          && albedoMetallicTexture
          && normalRoughnessTexture
          && worldPositionTexture
          && depthTexture
          && emissiveAoTexture
        ) {
          this.reflectionsPass.render(
            scene,
            config,
            this.camera,
            postTexture,
            albedoMetallicTexture,
            normalRoughnessTexture,
            worldPositionTexture,
            depthTexture,
            emissiveAoTexture,
          );
          postTexture = this.reflectionsPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: 'webgl2-reflections',
          cpuTimeMs: performance.now() - reflectionsStart,
        });
      }

      if (config.antiAliasing.mode !== 'none') {
        const antiAliasingStart = performance.now();
        if (postTexture) {
          this.antiAliasingPass.render(postTexture, config.antiAliasing.mode);
          postTexture = this.antiAliasingPass.getCompositedTexture() ?? postTexture;
        }
        timings.push({
          passName: config.antiAliasing.mode === 'smaa' ? 'webgl2-smaa' : 'webgl2-fxaa',
          cpuTimeMs: performance.now() - antiAliasingStart,
        });
      }

      this.latestPostTexture = postTexture;
    } else {
      this.latestPostTexture = null;
      this.previousCameraLocation = null;
    }

    const presentStart = performance.now();
    this.presentToBackbuffer(scene, config);

    timings.push({
      passName: 'webgl2-debug-present',
      cpuTimeMs: performance.now() - presentStart,
    });
    return timings;
  }

  dispose(): void {
    this.shadowAtlasPass.dispose();
    this.gBufferPass.dispose();
    this.lightingPass.dispose();
    this.ambientOcclusionPass.dispose();
    this.bloomPass.dispose();
    this.emissiveEffectsPass.dispose();
    this.depthOfFieldPass.dispose();
    this.motionBlurPass.dispose();
    this.compositePass.dispose();
    this.reflectionsPass.dispose();
    this.antiAliasingPass.dispose();
    this.gl.deleteProgram(this.presentProgram);
    this.resources.dispose();
  }

  private presentToBackbuffer(scene: RenderScene | null, config: RendererConfig): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvasWidth, this.canvasHeight);

    if (!scene) {
      const clearColor = config.environment.skyEnabled
        ? (config.environment.skyColorAboveHorizon ?? DEFAULT_UPPER_SKY)
        : ([0, 0, 0] as [number, number, number]);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.disable(gl.BLEND);
      gl.clearColor(clearColor[0], clearColor[1], clearColor[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      return;
    }

    const mode = WEBGL2_DEBUG_MODES[config.clustered.debugView] ?? { attachment: 0 as const, presentMode: 0 as const };
    const deferredColorTexture = this.latestPostTexture ?? this.lightingPass.getColorTexture();
    const selectedColorTexture = config.clustered.debugView === 'off'
      ? deferredColorTexture
      : config.clustered.debugView === 'deferred-lighting'
        ? this.lightingPass.getColorTexture()
        : config.clustered.debugView === 'ssao-buffer'
          ? this.ambientOcclusionPass.getOcclusionTexture()
      : config.clustered.debugView === 'emissive-buffer'
        ? this.emissiveEffectsPass.getEmissiveDebugTexture() ?? this.gBufferPass.getAttachment(2)
          : this.gBufferPass.getAttachment(mode.attachment);
    const depthTexture = this.gBufferPass.getDepthTexture();
    if (!selectedColorTexture || !depthTexture) {
      const clearColor = config.environment.skyEnabled
        ? (config.environment.skyColorAboveHorizon ?? DEFAULT_UPPER_SKY)
        : ([0, 0, 0] as [number, number, number]);
      gl.clearColor(clearColor[0], clearColor[1], clearColor[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      return;
    }

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.useProgram(this.presentProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, selectedColorTexture);
    gl.uniform1i(this.presentUniforms.colorTexture, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.uniform1i(this.presentUniforms.depthTexture, 1);
    gl.uniform1f(this.presentUniforms.presentMode, mode.presentMode);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private updateRenderResolution(config: RendererConfig): void {
    const nextRenderScale = Math.min(1, Math.max(0.25, config.webgl2.renderScale));
    const nextRenderWidth = Math.max(1, Math.floor(this.canvasWidth * nextRenderScale));
    const nextRenderHeight = Math.max(1, Math.floor(this.canvasHeight * nextRenderScale));
    const needsResize =
      this.renderWidth !== nextRenderWidth
      || this.renderHeight !== nextRenderHeight
      || this.renderScale !== nextRenderScale;
    if (!needsResize) {
      return;
    }

    this.renderScale = nextRenderScale;
    this.renderWidth = nextRenderWidth;
    this.renderHeight = nextRenderHeight;
    this.gBufferPass.resize(this.renderWidth, this.renderHeight);
    this.lightingPass.resize(this.renderWidth, this.renderHeight);
    this.ambientOcclusionPass.resize(this.renderWidth, this.renderHeight);
    this.bloomPass.resize(this.renderWidth, this.renderHeight);
    this.emissiveEffectsPass.resize(this.renderWidth, this.renderHeight);
    this.depthOfFieldPass.resize(this.renderWidth, this.renderHeight);
    this.motionBlurPass.resize(this.renderWidth, this.renderHeight);
    this.compositePass.resize(this.renderWidth, this.renderHeight);
    this.reflectionsPass.resize(this.renderWidth, this.renderHeight);
    this.antiAliasingPass.resize(this.renderWidth, this.renderHeight);
  }

  private resolveKeyLightUv(scene: RenderScene, config: RendererConfig): [number, number] {
    const direction = scene.keyLightDirection
      ? normalize(scene.keyLightDirection)
      : directionFromAngles(config.globalIllumination.keyLightAzimuthDeg, config.globalIllumination.keyLightElevationDeg);

    const cameraLocation = this.camera.getDisplayLocation();
    const sunDistance = Math.max(10, this.camera.getFar() * 0.75);
    const sunPosition: [number, number, number] = [
      cameraLocation[0] + direction[0] * sunDistance,
      cameraLocation[1] + direction[1] * sunDistance,
      cameraLocation[2] + direction[2] * sunDistance,
    ];

    const viewProjection = this.camera.getViewProjectionMatrix();
    const clipX =
      viewProjection[0] * sunPosition[0] +
      viewProjection[4] * sunPosition[1] +
      viewProjection[8] * sunPosition[2] +
      viewProjection[12];
    const clipY =
      viewProjection[1] * sunPosition[0] +
      viewProjection[5] * sunPosition[1] +
      viewProjection[9] * sunPosition[2] +
      viewProjection[13];
    const clipW =
      viewProjection[3] * sunPosition[0] +
      viewProjection[7] * sunPosition[1] +
      viewProjection[11] * sunPosition[2] +
      viewProjection[15];

    if (clipW <= 0.00001) {
      return [0.5, 1.1];
    }

    const ndcX = clipX / clipW;
    const ndcY = clipY / clipW;
    const uvX = ndcX * 0.5 + 0.5;
    const uvY = ndcY * 0.5 + 0.5;
    return [uvX, uvY];
  }
}
