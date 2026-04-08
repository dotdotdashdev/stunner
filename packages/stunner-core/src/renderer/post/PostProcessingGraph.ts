import type { RendererConfig } from '../config/RendererConfig';
import { RenderGraph } from '../graph/RenderGraph';
import type { RenderPassTimingResult } from '../graph/RenderGraphTypes';
import type { RenderLight, Vec3 } from '../lights/LightTypes';
import {
  evaluateClusteredLighting,
  type ClusteredLightingResult,
} from '../shading/ClusteredLightingEvaluator';
import { evaluateAmbientOcclusion, type AmbientOcclusionResult } from './AmbientOcclusion';
import { evaluateBloom, type BloomResult } from './Bloom';
import { evaluateDepthOfField, type DepthOfFieldResult } from './DepthOfField';
import { evaluateFog, type FogResult } from './Fog';
import { applyColorGrading } from './ColorGrading';
import { evaluateMotionBlur, type MotionBlurResult } from './MotionBlur';
export type PostProcessFrameInput = {
  lights: RenderLight[];
  timeSeconds: number;
  viewportWidth: number;
  viewportHeight: number;
  cameraLocation: Vec3;
  cameraForward: Vec3;
  shadowOcclusionHint: number;
};
export type PostProcessFrameResult = {
  finalColor: Vec3;
  timings: RenderPassTimingResult[];
  lighting: ClusteredLightingResult;
  ao: AmbientOcclusionResult | null;
  bloom: BloomResult | null;
  dof: DepthOfFieldResult | null;
  motionBlur: MotionBlurResult | null;
  fog: FogResult | null;
};
type PostProcessState = {
  input: PostProcessFrameInput | null;
  previousCameraLocation: Vec3 | null;
  emissiveHistory: Vec3 | null;
};
const clamp01 = (value: number): number => {
  return Math.min(1, Math.max(0, value));
};

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(max, Math.max(min, value));
};

export class PostProcessingGraph {
  private readonly graph: RenderGraph;
  private readonly state: PostProcessState = {
    input: null,
    previousCameraLocation: null,
    emissiveHistory: null,
  };
  constructor(device: GPUDevice | null) {
    this.graph = new RenderGraph(device);
    this.registerPasses();
  }
  execute(
    config: RendererConfig,
    frameIndex: number,
    deltaTimeMs: number,
    input: PostProcessFrameInput,
  ): PostProcessFrameResult {
    this.state.input = input;
    if (!this.state.previousCameraLocation) {
      this.state.previousCameraLocation = [...input.cameraLocation] satisfies Vec3;
    }
    const timings = this.graph.executeSync(config, {
      frameIndex,
      deltaTimeMs,
    });
    const resources = this.graph.getLastResources();
    if (!resources) {
      throw new Error('Render graph did not expose a frame resource store.');
    }
    const lighting = resources.get<ClusteredLightingResult>('lighting-result');
    const finalColor = resources.get<Vec3>('final-color');
    if (!lighting || !finalColor) {
      throw new Error('Post-processing graph did not produce clustered lighting output.');
    }
    this.state.previousCameraLocation = [...input.cameraLocation] satisfies Vec3;
    return {
      finalColor,
      timings,
      lighting,
      ao: resources.get<AmbientOcclusionResult>('ao-result') ?? null,
      bloom: resources.get<BloomResult>('bloom-result') ?? null,
      dof: resources.get<DepthOfFieldResult>('dof-result') ?? null,
      motionBlur: resources.get<MotionBlurResult>('motion-blur-result') ?? null,
      fog: resources.get<FogResult>('fog-result') ?? null,
    };
  }
  private registerPasses(): void {
    this.graph.addPass({
      name: 'scene-prepass',
      writes: [
        { name: 'scene-depth', usage: 'write' },
        { name: 'scene-normal-alignment', usage: 'write' },
        { name: 'scene-local-contrast', usage: 'write' },
        { name: 'scene-highlight', usage: 'write' },
      ],
      execute: (context) => {
        if (!this.state.input) {
          return;
        }
        const sphereCenter: Vec3 = [
          Math.sin(this.state.input.timeSeconds * 0.5) * 1.25,
          0.9,
          -5.5,
        ];
        const toSphere: Vec3 = [
          sphereCenter[0] - this.state.input.cameraLocation[0],
          sphereCenter[1] - this.state.input.cameraLocation[1],
          sphereCenter[2] - this.state.input.cameraLocation[2],
        ];
        const sphereDistance = Math.hypot(toSphere[0], toSphere[1], toSphere[2]);
        const toSphereDir: Vec3 = [
          toSphere[0] / Math.max(0.0001, sphereDistance),
          toSphere[1] / Math.max(0.0001, sphereDistance),
          toSphere[2] / Math.max(0.0001, sphereDistance),
        ];
        const viewAlignment = Math.max(
          0,
          toSphereDir[0] * this.state.input.cameraForward[0] +
            toSphereDir[1] * this.state.input.cameraForward[1] +
            toSphereDir[2] * this.state.input.cameraForward[2],
        );
        const sceneDepth = Math.max(0.8, sphereDistance + 0.6);
        const normalAlignment = Math.min(0.98, 0.5 + viewAlignment * 0.45);
        const localContrast = Math.min(1, 0.35 + viewAlignment * 0.5 + 0.15 / sceneDepth);
        const highlight = Math.min(
          1,
          0.25 + viewAlignment * 0.7 + (Math.sin(this.state.input.timeSeconds * 0.7) * 0.5 + 0.5) * 0.1,
        );
        context.resources.set('scene-depth', sceneDepth);
        context.resources.set('scene-normal-alignment', normalAlignment);
        context.resources.set('scene-local-contrast', localContrast);
        context.resources.set('scene-highlight', highlight);
      },
    });
    this.graph.addPass({
      name: 'clustered-lighting',
      reads: [{ name: 'scene-depth', usage: 'read' }],
      writes: [
        { name: 'lighting-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        if (!this.state.input) {
          return;
        }
        const lighting = evaluateClusteredLighting(
          this.state.input.lights,
          context.config,
          this.state.input.viewportWidth,
          this.state.input.viewportHeight,
          this.state.input.timeSeconds,
          this.state.input.cameraLocation,
          this.state.input.cameraForward,
          this.state.input.shadowOcclusionHint,
        );
        context.resources.set('lighting-result', lighting);
        context.resources.set('hdr-color', lighting.color);
      },
    });
    this.graph.addPass({
      name: 'ambient-occlusion',
      enabled: (config) => config.ambientOcclusion.enabled,
      reads: [
        { name: 'scene-depth', usage: 'read' },
        { name: 'scene-normal-alignment', usage: 'read' },
        { name: 'scene-local-contrast', usage: 'read' },
        { name: 'hdr-color', usage: 'read' },
      ],
      writes: [
        { name: 'ao-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        const depth = context.resources.get<number>('scene-depth');
        const normalAlignment = context.resources.get<number>('scene-normal-alignment');
        const localContrast = context.resources.get<number>('scene-local-contrast');
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (
          depth === undefined ||
          normalAlignment === undefined ||
          localContrast === undefined ||
          !hdrColor
        ) {
          return;
        }
        const ao = evaluateAmbientOcclusion(context.config.ambientOcclusion, {
          depth,
          normalAlignment,
          localContrast,
        });
        context.resources.set('ao-result', ao);
        context.resources.set('hdr-color', [
          hdrColor[0] * ao.occlusion,
          hdrColor[1] * ao.occlusion,
          hdrColor[2] * ao.occlusion,
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'ambient-occlusion-bypass',
      enabled: (config) => !config.ambientOcclusion.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      execute: (context) => {
        if (!context.resources.has('ao-result')) {
          context.resources.set('ao-result', null);
        }
      },
    });
    this.graph.addPass({
      name: 'bloom',
      enabled: (config) => config.bloom.enabled,
      reads: [
        { name: 'hdr-color', usage: 'read' },
        { name: 'scene-highlight', usage: 'read' },
      ],
      writes: [
        { name: 'bloom-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        if (!this.state.input) {
          return;
        }
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor) {
          return;
        }
        const highlight = context.resources.get<number>('scene-highlight') ?? 0;
        const bloom = evaluateBloom(context.config.bloom, {
          color: hdrColor,
          viewportWidth: this.state.input.viewportWidth,
          viewportHeight: this.state.input.viewportHeight,
          highlight,
        });
        context.resources.set('bloom-result', bloom);
        const boost = bloom.extractWeight * bloom.intensity * (0.2 + highlight * 0.3);
        context.resources.set('hdr-color', [
          clamp01(hdrColor[0] + boost),
          clamp01(hdrColor[1] + boost * 0.9),
          clamp01(hdrColor[2] + boost * 0.8),
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'depth-of-field',
      enabled: (config) => config.depthOfField.enabled,
      reads: [
        { name: 'scene-depth', usage: 'read' },
        { name: 'scene-highlight', usage: 'read' },
        { name: 'hdr-color', usage: 'read' },
      ],
      writes: [
        { name: 'dof-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        const depth = context.resources.get<number>('scene-depth');
        const highlight = context.resources.get<number>('scene-highlight');
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (depth === undefined || highlight === undefined || !hdrColor) {
          return;
        }
        const dof = evaluateDepthOfField(context.config.depthOfField, {
          depth,
          highlight,
        });
        context.resources.set('dof-result', dof);
        const blend = clamp01((dof.coc / Math.max(0.001, context.config.depthOfField.maxCoC)) * 0.2);
        const target: Vec3 = [hdrColor[0] * 0.92, hdrColor[1] * 0.94, hdrColor[2]];
        context.resources.set('hdr-color', [
          hdrColor[0] * (1 - blend) + target[0] * blend,
          hdrColor[1] * (1 - blend) + target[1] * blend,
          hdrColor[2] * (1 - blend) + target[2] * blend,
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'motion-blur',
      enabled: (config) => config.motionBlur.enabled,
      reads: [
        { name: 'scene-depth', usage: 'read' },
        { name: 'scene-highlight', usage: 'read' },
        { name: 'hdr-color', usage: 'read' },
      ],
      writes: [
        { name: 'motion-blur-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        if (!this.state.input) {
          return;
        }
        const depth = context.resources.get<number>('scene-depth');
        const highlight = context.resources.get<number>('scene-highlight');
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (depth === undefined || highlight === undefined || !hdrColor) {
          return;
        }

        const previousLocation = this.state.previousCameraLocation ?? this.state.input.cameraLocation;
        const cameraDelta: Vec3 = [
          this.state.input.cameraLocation[0] - previousLocation[0],
          this.state.input.cameraLocation[1] - previousLocation[1],
          this.state.input.cameraLocation[2] - previousLocation[2],
        ];

        const motionBlur = evaluateMotionBlur(context.config.motionBlur, {
          color: hdrColor,
          depth,
          highlight,
          cameraDelta,
        });
        context.resources.set('motion-blur-result', motionBlur);

        const blend = clamp01(motionBlur.blurAmount * 0.75);
        const streak = clamp01(0.05 + highlight * 0.2 + depth * 0.01);
        const smeared: Vec3 = [
          clamp01(hdrColor[0] * (1 - blend * 0.25) + streak * blend),
          clamp01(hdrColor[1] * (1 - blend * 0.2) + streak * blend * 0.9),
          clamp01(hdrColor[2] * (1 - blend * 0.15) + streak * blend * 0.8),
        ];
        context.resources.set('hdr-color', [
          hdrColor[0] * (1 - blend) + smeared[0] * blend,
          hdrColor[1] * (1 - blend) + smeared[1] * blend,
          hdrColor[2] * (1 - blend) + smeared[2] * blend,
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'motion-blur-bypass',
      enabled: (config) => !config.motionBlur.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      execute: (context) => {
        if (!context.resources.has('motion-blur-result')) {
          context.resources.set('motion-blur-result', null);
        }
      },
    });
    this.graph.addPass({
      name: 'screen-space-reflections',
      enabled: (config) => config.reflections.mode === 'screenSpace' && config.reflections.screenSpaceReflections.enabled,
      reads: [
        { name: 'hdr-color', usage: 'read' },
        { name: 'scene-local-contrast', usage: 'read' },
        { name: 'scene-highlight', usage: 'read' },
      ],
      writes: [
        { name: 'screen-space-reflections-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor) {
          return;
        }

        const localContrast = context.resources.get<number>('scene-local-contrast') ?? 0;
        const highlight = context.resources.get<number>('scene-highlight') ?? 0;
        const ssr = context.config.reflections.screenSpaceReflections;
        const qualityFactor = ssr.quality === 'high' ? 1 : ssr.quality === 'medium' ? 0.7 : 0.45;
        const stageFactor = ssr.stage === 2 ? 1 : ssr.stage === 1 ? 0.65 : 0.35;
        const enabledFactor = ssr.experimentalEnabled ? 1 : 0.75;
        const blend = clamp01(
          ssr.resolve * 0.35 * qualityFactor * stageFactor * enabledFactor * (0.5 + localContrast * 0.5),
        );
        const reflectionTint: Vec3 = [
          clamp01(hdrColor[2] * 0.7 + highlight * 0.3),
          clamp01(hdrColor[1] * 0.85 + highlight * 0.18),
          clamp01(hdrColor[0] * 0.45 + localContrast * 0.2),
        ];
        context.resources.set('screen-space-reflections-result', {
          blend,
          quality: ssr.quality,
        });
        context.resources.set('hdr-color', [
          hdrColor[0] * (1 - blend) + reflectionTint[0] * blend,
          hdrColor[1] * (1 - blend) + reflectionTint[1] * blend,
          hdrColor[2] * (1 - blend) + reflectionTint[2] * blend,
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'screen-space-reflections-bypass',
      enabled: (config) => config.reflections.mode !== 'screenSpace' || !config.reflections.screenSpaceReflections.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      execute: (context) => {
        if (!context.resources.has('screen-space-reflections-result')) {
          context.resources.set('screen-space-reflections-result', null);
        }
      },
    });
    this.graph.addPass({
      name: 'light-shafts',
      enabled: (config) => config.emissiveEffects.enabled && config.emissiveEffects.lightShafts.enabled,
      reads: [
        { name: 'hdr-color', usage: 'read' },
        { name: 'scene-highlight', usage: 'read' },
      ],
      writes: [
        { name: 'light-shafts-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor) {
          return;
        }
        const highlight = context.resources.get<number>('scene-highlight') ?? 0;
        const shafts = context.config.emissiveEffects.lightShafts;
        const thresholdWindow = Math.max(0.0001, 1 + shafts.threshold);
        const source = clamp01((highlight * 2 - shafts.threshold) / thresholdWindow);
        const shaftEnergy = clamp01(source * shafts.intensity * 0.22);
        const decayMix = clamp01(1 / (1 + Math.max(0, shafts.decay) * 0.5));
        context.resources.set('light-shafts-result', {
          source,
          energy: shaftEnergy,
        });
        context.resources.set('hdr-color', [
          clamp01(hdrColor[0] + shaftEnergy * (0.85 + decayMix * 0.15)),
          clamp01(hdrColor[1] + shaftEnergy * (0.75 + decayMix * 0.2)),
          clamp01(hdrColor[2] + shaftEnergy * (0.55 + decayMix * 0.25)),
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'light-shafts-bypass',
      enabled: (config) => !config.emissiveEffects.enabled || !config.emissiveEffects.lightShafts.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      execute: (context) => {
        if (!context.resources.has('light-shafts-result')) {
          context.resources.set('light-shafts-result', null);
        }
      },
    });
    this.graph.addPass({
      name: 'emissive-effects',
      enabled: (config) => config.emissiveEffects.enabled,
      reads: [
        { name: 'hdr-color', usage: 'read' },
        { name: 'scene-highlight', usage: 'read' },
      ],
      writes: [
        { name: 'emissive-effects-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor) {
          return;
        }

        const emissive = context.config.emissiveEffects;
        const highlight = context.resources.get<number>('scene-highlight') ?? 0;
        const trailLength = clamp(emissive.trailLength, 0, 0.9995);
        const blurMix = clamp01(emissive.blur / 4);
        const boost = Math.max(0, emissive.boost);

        const currentEmissive: Vec3 = [
          clamp01((hdrColor[0] * 0.08 + highlight * 0.92) * boost * 0.08),
          clamp01((hdrColor[1] * 0.1 + highlight * 0.8) * boost * 0.07),
          clamp01((hdrColor[2] * 0.14 + highlight * 0.65) * boost * 0.06),
        ];

        const history = this.state.emissiveHistory ?? [0, 0, 0] satisfies Vec3;
        const accumulated: Vec3 = [
          history[0] * trailLength + currentEmissive[0] * (1 - trailLength),
          history[1] * trailLength + currentEmissive[1] * (1 - trailLength),
          history[2] * trailLength + currentEmissive[2] * (1 - trailLength),
        ];
        const avg = (accumulated[0] + accumulated[1] + accumulated[2]) / 3;
        const blurred: Vec3 = [
          accumulated[0] * (1 - blurMix) + avg * blurMix,
          accumulated[1] * (1 - blurMix) + avg * blurMix,
          accumulated[2] * (1 - blurMix) + avg * blurMix,
        ];
        this.state.emissiveHistory = blurred;

        context.resources.set('emissive-effects-result', {
          emissive: blurred,
          historyReady: true,
        });
        context.resources.set('hdr-color', [
          clamp01(hdrColor[0] + blurred[0]),
          clamp01(hdrColor[1] + blurred[1]),
          clamp01(hdrColor[2] + blurred[2]),
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'emissive-effects-bypass',
      enabled: (config) => !config.emissiveEffects.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      execute: (context) => {
        this.state.emissiveHistory = null;
        if (!context.resources.has('emissive-effects-result')) {
          context.resources.set('emissive-effects-result', null);
        }
      },
    });
    this.graph.addPass({
      name: 'environment-shaping',
      reads: [{ name: 'hdr-color', usage: 'read' }],
      writes: [{ name: 'hdr-color', usage: 'write' }],
      execute: (context) => {
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor || !this.state.input) {
          return;
        }

        const environment = context.config.environment;
        const lighting = context.config.globalIllumination;
        const skyEnabled = environment.skyEnabled;
        const horizonRange = Math.max(0.001, environment.horizonBlendEnd - environment.horizonBlendStart);
        const forwardY = this.state.input.cameraForward[1] + environment.groundLift;
        const horizonMix = clamp01((forwardY - environment.horizonBlendStart) / horizonRange);
        const skyColor: Vec3 = [
          environment.skyColorBelowHorizon[0] * (1 - horizonMix) + environment.skyColorAboveHorizon[0] * horizonMix,
          environment.skyColorBelowHorizon[1] * (1 - horizonMix) + environment.skyColorAboveHorizon[1] * horizonMix,
          environment.skyColorBelowHorizon[2] * (1 - horizonMix) + environment.skyColorAboveHorizon[2] * horizonMix,
        ];

        const fogInfluence = skyEnabled ? clamp01(environment.horizonFogInfluence * 0.22) : 0;
        const fogColor = skyEnabled ? environment.horizonFogColor : ([0, 0, 0] as Vec3);
        const environmentSpecular = skyEnabled
          ? clamp01(Math.max(0, lighting.environmentSpecularStrength) * 0.08)
          : 0;
        const ambientLift = clamp01(Math.max(0, lighting.ambientStrength) * 0.03);

        const skyBlended: Vec3 = [
          hdrColor[0] * (1 - fogInfluence) + skyColor[0] * fogInfluence,
          hdrColor[1] * (1 - fogInfluence) + skyColor[1] * fogInfluence,
          hdrColor[2] * (1 - fogInfluence) + skyColor[2] * fogInfluence,
        ];
        context.resources.set('hdr-color', [
          clamp01(skyBlended[0] + fogColor[0] * 0.05 + environmentSpecular + ambientLift),
          clamp01(skyBlended[1] + fogColor[1] * 0.05 + environmentSpecular + ambientLift),
          clamp01(skyBlended[2] + fogColor[2] * 0.05 + environmentSpecular + ambientLift),
        ] satisfies Vec3);
      },
    });
    this.graph.addPass({
      name: 'fog',
      enabled: (config) => config.fog.enabled,
      reads: [
        { name: 'scene-depth', usage: 'read' },
        { name: 'hdr-color', usage: 'read' },
      ],
      writes: [
        { name: 'fog-result', usage: 'write' },
        { name: 'hdr-color', usage: 'write' },
      ],
      execute: (context) => {
        const depth = context.resources.get<number>('scene-depth');
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (depth === undefined || !hdrColor) {
          return;
        }
        const fog = evaluateFog(context.config.fog, hdrColor, depth, 0.9);
        context.resources.set('fog-result', fog);
        context.resources.set('hdr-color', fog.blendedColor);
      },
    });
    this.graph.addPass({
      name: 'fog-bypass',
      enabled: (config) => !config.fog.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      execute: (context) => {
        if (!context.resources.has('fog-result')) {
          context.resources.set('fog-result', null);
        }
      },
    });
    this.graph.addPass({
      name: 'color-grading',
      enabled: (config) => config.colorGrading.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      writes: [{ name: 'final-color', usage: 'write' }],
      execute: (context) => {
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor) {
          return;
        }
        context.resources.set(
          'final-color',
          applyColorGrading(hdrColor, context.config.colorGrading),
        );
      },
    });
    this.graph.addPass({
      name: 'color-grading-bypass',
      enabled: (config) => !config.colorGrading.enabled,
      reads: [{ name: 'hdr-color', usage: 'read' }],
      writes: [{ name: 'final-color', usage: 'write' }],
      execute: (context) => {
        const hdrColor = context.resources.get<Vec3>('hdr-color');
        if (!hdrColor) {
          return;
        }
        context.resources.set('final-color', hdrColor);
      },
    });
  }
}
