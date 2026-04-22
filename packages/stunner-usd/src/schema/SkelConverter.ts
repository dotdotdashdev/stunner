// SkelConverter — minimal stub for UsdSkel. Phase D rev 1 records the
// skeleton + animation metadata; full integration with Stunner's
// `AnimatedRigController` is deferred to a follow-up. We expose enough data
// for downstream wiring (joint names, bindTransforms, blend-shape names) so
// the demo can at least render the skinned mesh in bind pose.

import type { Stage } from '../Stage';
import type { ComposedPrim } from '../compose/PrimIndex';
import { asFloat32Array, asStringArray, getAttr } from './Values';

export type SkelData = {
  primPath: string;
  joints: string[];
  bindTransforms: Float32Array;
  restTransforms: Float32Array;
  /** Animation source path (`skel:animationSource` rel) when bound. */
  animationSourcePath?: string;
  blendShapeNames?: string[];
};

export const convertSkeleton = (
  stage: Stage,
  prim: ComposedPrim,
): SkelData | undefined => {
  const joints = asStringArray(getAttr(stage, prim, 'joints'));
  const bindTransforms = asFloat32Array(getAttr(stage, prim, 'bindTransforms'));
  const restTransforms = asFloat32Array(getAttr(stage, prim, 'restTransforms'));
  if (!joints || !bindTransforms || !restTransforms) return undefined;
  const animRel = prim.properties.get('skel:animationSource');
  let animPath: string | undefined;
  if (animRel?.kind === 'relationship' && animRel.targets && animRel.targets.length > 0) {
    animPath = animRel.targets[0]!;
  }
  const blendShapesRel = prim.properties.get('skel:blendShapes');
  let blendShapeNames: string[] | undefined;
  if (blendShapesRel?.kind === 'relationship' && blendShapesRel.targets) {
    blendShapeNames = [...blendShapesRel.targets];
  }
  return {
    primPath: prim.path,
    joints,
    bindTransforms,
    restTransforms,
    ...(animPath ? { animationSourcePath: animPath } : {}),
    ...(blendShapeNames ? { blendShapeNames } : {}),
  };
};
