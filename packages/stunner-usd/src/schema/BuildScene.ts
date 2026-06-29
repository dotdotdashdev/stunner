// BuildScene — top-level translation pipeline. Walks a composed `Stage` and
// emits a Stunner `RenderScene` plus side-channel data (cameras, skel rigs,
// warnings).

import type { Stage } from '../Stage';
import type { ComposedPrim } from '../compose/PrimIndex';
import type {
  PbrMaterial,
  RenderLight,
  RenderScene,
  SceneInstancedMesh,
  SceneMeshInstance,
  SceneEnvironment,
} from '@dotdotdash/stunner-core';
import { createDefaultMaterial } from '@dotdotdash/stunner-core';
import { evaluateXformable, xformResetsStack, type Mat4 } from './Xformable';
import { convertMesh } from './MeshConverter';
import { resolveMaterialBinding } from './MaterialBinding';
import { convertShadeMaterial } from './Shade/ShadeGraph';
import { convertLight } from './LightConverter';
import { convertCamera, type CameraConvertResult } from './CameraConverter';
import { convertSkeleton, type SkelData } from './SkelConverter';
import { readPointInstancer } from './PointInstancer';

export type BuildSceneOptions = {
  /** Time sample to evaluate; default = stage's start. */
  time?: number;
  /** Aspect ratio used by camera conversion. Default 16/9. */
  cameraAspectRatio?: number;
  /** When true (default), prims with `purpose=guide|proxy` are skipped. */
  renderPurposesOnly?: boolean;
  /**
   * When true, the stage's `metersPerUnit` and `upAxis` metadata are baked
   * into a synthetic root transform so the resulting scene sits in metres,
   * Y-up — matching the engine's convention. Default is `false`: many real-
   * world USDZ assets (Sketchfab, Reality Composer, etc.) author one of
   * these fields incorrectly, so apply it deliberately per asset.
   */
  applyStageMetadata?: boolean;
};

export type BuildSceneResult = {
  scene: RenderScene;
  cameras: CameraConvertResult[];
  skeletons: SkelData[];
  warnings: string[];
};

const identity = (): Mat4 => {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
};

const multiply = (a: Mat4, b: Mat4): Mat4 => {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r]
        = a[0 * 4 + r]! * b[c * 4 + 0]!
        + a[1 * 4 + r]! * b[c * 4 + 1]!
        + a[2 * 4 + r]! * b[c * 4 + 2]!
        + a[3 * 4 + r]! * b[c * 4 + 3]!;
    }
  }
  return out;
};

/**
 * Build a synthetic root transform from the stage's `metersPerUnit` and
 * `upAxis` metadata. Returns `undefined` when both default to identity (Y-up,
 * 1 unit-per-metre) so we can avoid an unnecessary matmul on every prim.
 *
 * USD spec: `metersPerUnit` is a uniform world-space scale and `upAxis` is
 * either `'Y'` (default) or `'Z'`. The engine works in metres and Y-up; for
 * Z-up assets we rotate -90° around the X axis so the asset's +Z becomes the
 * engine's +Y.
 */
const buildStageMetadataRoot = (stage: Stage): Mat4 | undefined => {
  const layer = stage.layerStack.layers[0]?.layer;
  if (!layer) return undefined;
  const metersPerUnit = typeof layer.metersPerUnit === 'number' && layer.metersPerUnit > 0
    ? layer.metersPerUnit
    : 1;
  const upAxis: 'Y' | 'Z' = layer.upAxis === 'Z' ? 'Z' : 'Y';
  if (metersPerUnit === 1 && upAxis === 'Y') return undefined;

  const m = new Float32Array(16);
  if (upAxis === 'Z') {
    // Column-major rotate(-90°, X) * scale(metersPerUnit):
    //   X' = X
    //   Y' = Z
    //   Z' = -Y
    m[0] = metersPerUnit;
    m[5] = 0;
    m[6] = -metersPerUnit;
    m[9] = metersPerUnit;
    m[10] = 0;
    m[15] = 1;
  } else {
    m[0] = metersPerUnit;
    m[5] = metersPerUnit;
    m[10] = metersPerUnit;
    m[15] = 1;
  }
  return m;
};

export const buildRenderScene = (
  stage: Stage,
  options: BuildSceneOptions = {},
): BuildSceneResult => {
  const time = options.time ?? stage.getTimeRange().start;
  const aspect = options.cameraAspectRatio ?? 16 / 9;

  const meshes: SceneMeshInstance[] = [];
  const instancedMeshes: SceneInstancedMesh[] = [];
  const lights: RenderLight[] = [];
  const cameras: CameraConvertResult[] = [];
  const skeletons: SkelData[] = [];
  const warnings: string[] = [];
  const textureLibrary: Record<string, string> = {};
  let environment: SceneEnvironment | undefined;

  // Material cache keyed by material prim path.
  const materialCache = new Map<string, PbrMaterial>();
  const getMaterial = (matPath: string): PbrMaterial => {
    const cached = materialCache.get(matPath);
    if (cached) return cached;
    const matPrim = stage.getPrim(matPath);
    if (!matPrim) {
      warnings.push(`material binding refers to missing prim ${matPath}`);
      const fb = createDefaultMaterial({ name: matPath });
      materialCache.set(matPath, fb);
      return fb;
    }
    const result = convertShadeMaterial(stage, matPrim, warnings);
    for (const tex of result.textures) {
      if (!textureLibrary[tex.id]) textureLibrary[tex.id] = tex.uri;
    }
    materialCache.set(matPath, result.material);
    return result.material;
  };

  const visit = (prim: ComposedPrim, parentTransform: Mat4, ancestors: ComposedPrim[]): void => {
    if (!prim.active) return;
    if (options.renderPurposesOnly !== false) {
      if (prim.purpose === 'guide' || prim.purpose === 'proxy') return;
    }

    const local = evaluateXformable(stage, prim, time);
    const worldTransform = xformResetsStack(stage, prim, time)
      ? (stageRoot ? multiply(stageRoot, local) : local)
      : multiply(parentTransform, local);

    switch (prim.typeName) {
      case 'Mesh': {
        const mesh = convertMesh(stage, prim, { time, warnings });
        if (mesh) {
          const binding = resolveMaterialBinding(prim, ancestors);
          const material = binding ? getMaterial(binding.materialPath) : createDefaultMaterial({ name: prim.path });
          if (mesh.hasVertexColor) material.vertexColorMode = material.vertexColorMode ?? 'multiply';
          meshes.push({
            geometry: mesh.geometry,
            material,
            transform: worldTransform,
          });
        }
        break;
      }
      case 'PointInstancer': {
        const result = readPointInstancer(stage, prim, time);
        if (!result) break;
        for (let i = 0; i < result.prototypePaths.length; i += 1) {
          const protoPath = result.prototypePaths[i]!;
          const transforms = result.perPrototype[i]!;
          if (transforms.length === 0) continue;
          const proto = stage.getPrim(protoPath);
          if (!proto) { warnings.push(`PointInstancer ${prim.path}: missing prototype ${protoPath}`); continue; }
          // Find the first Mesh inside the prototype subtree.
          const meshPrim = findFirstByType(proto, 'Mesh');
          if (!meshPrim) { warnings.push(`PointInstancer ${prim.path}: prototype ${protoPath} has no Mesh`); continue; }
          const meshConv = convertMesh(stage, meshPrim, { time, warnings });
          if (!meshConv) continue;
          const binding = resolveMaterialBinding(meshPrim, [...ancestors, prim]);
          const material = binding ? getMaterial(binding.materialPath) : createDefaultMaterial({ name: meshPrim.path });
          const worldTrs = transforms.map((t) => multiply(worldTransform, t));
          instancedMeshes.push({
            geometry: meshConv.geometry,
            material,
            instanceTransforms: worldTrs,
          });
        }
        break;
      }
      case 'SphereLight':
      case 'DistantLight':
      case 'RectLight':
      case 'DiskLight':
      case 'CylinderLight':
      case 'DomeLight': {
        const r = convertLight(stage, prim, worldTransform);
        if (r.environment) {
          environment = environment ?? r.environment;
          if (r.environment.textureId && !textureLibrary[r.environment.textureId]) {
            // record under id even though uri unknown (DomeLight asset path)
            textureLibrary[r.environment.textureId] = r.environment.textureId.replace(/^usd:/, '');
          }
        }
        if (r.light) lights.push(r.light);
        break;
      }
      case 'Camera': {
        cameras.push(convertCamera(stage, prim, worldTransform, aspect, time));
        break;
      }
      case 'Skeleton': {
        const skel = convertSkeleton(stage, prim);
        if (skel) skeletons.push(skel);
        break;
      }
      default:
        break;
    }

    const nextAncestors = [...ancestors, prim];
    for (const child of prim.children) visit(child, worldTransform, nextAncestors);
  };

  const stageRoot = options.applyStageMetadata === true
    ? buildStageMetadataRoot(stage)
    : undefined;
  const startTransform = stageRoot ?? identity();
  for (const child of stage.root.children) visit(child, startTransform, []);

  const scene: RenderScene = {
    meshes,
    lights,
    ...(instancedMeshes.length > 0 ? { instancedMeshes } : {}),
    ...(Object.keys(textureLibrary).length > 0 ? { textureLibrary } : {}),
    ...(environment ? { environment } : {}),
  };

  return { scene, cameras, skeletons, warnings };
};

const findFirstByType = (root: ComposedPrim, typeName: string): ComposedPrim | undefined => {
  const stack: ComposedPrim[] = [root];
  while (stack.length > 0) {
    const p = stack.pop()!;
    if (p.typeName === typeName) return p;
    for (const c of p.children) stack.push(c);
  }
  return undefined;
};
