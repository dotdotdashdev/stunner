import type { RenderLight } from '../lights/LightTypes';
import {
  depthToSlice,
  getClusterIndex,
  type ClusterGridInfo,
  type ZSlicePolicy,
} from './ClusterGrid';
export type ClusterAssignmentInput = {
  grid: ClusterGridInfo;
  nearPlane: number;
  farPlane: number;
  zPolicy: ZSlicePolicy;
  lights: RenderLight[];
  tanHalfFovX?: number;
  tanHalfFovY?: number;
};
export type ClusterLightAssignment = {
  counts: Uint32Array;
  offsets: Uint32Array;
  lightIndices: Uint32Array;
};
const clamp = (value: number, min: number, max: number): number => {
  return Math.min(max, Math.max(min, value));
};
const toDepthRange = (
  light: RenderLight,
  nearPlane: number,
  farPlane: number,
): [number, number] | null => {
  if (light.type === 'directional') {
    return [nearPlane, farPlane];
  }
  if (light.type === 'dome') {
    return null;
  }
  const viewDepth = -light.position[2];
  if (viewDepth <= 0) {
    return null;
  }
  const range = Math.max(0.0001, light.range);
  const minDepth = clamp(viewDepth - range, nearPlane, farPlane);
  const maxDepth = clamp(viewDepth + range, nearPlane, farPlane);
  if (maxDepth <= nearPlane || minDepth >= farPlane) {
    return null;
  }
  return [minDepth, maxDepth];
};

const toTileRange = (
  light: RenderLight,
  grid: ClusterGridInfo,
  nearPlane: number,
  tanHalfFovX?: number,
  tanHalfFovY?: number,
): { minX: number; maxX: number; minY: number; maxY: number } => {
  if (light.type === 'directional') {
    return {
      minX: 0,
      maxX: grid.clustersX - 1,
      minY: 0,
      maxY: grid.clustersY - 1,
    };
  }
  if (light.type === 'dome') {
    return {
      minX: 0,
      maxX: -1,
      minY: 0,
      maxY: -1,
    };
  }
  if (!tanHalfFovX || !tanHalfFovY || tanHalfFovX <= 0 || tanHalfFovY <= 0) {
    return {
      minX: 0,
      maxX: grid.clustersX - 1,
      minY: 0,
      maxY: grid.clustersY - 1,
    };
  }

  const radius = Math.max(0.0001, light.range);
  const depth = -light.position[2];
  if (depth <= 0) {
    return {
      minX: 0,
      maxX: -1,
      minY: 0,
      maxY: -1,
    };
  }

  const nearDepth = Math.max(nearPlane, depth - radius);
  const farDepth = Math.max(nearDepth, depth + radius);

  // Use both near/far candidate depths for conservative projected coverage.
  // This avoids underestimating one side of the light bounds for off-center lights.
  const xCandidates = [
    (light.position[0] - radius) / (nearDepth * tanHalfFovX),
    (light.position[0] + radius) / (nearDepth * tanHalfFovX),
    (light.position[0] - radius) / (farDepth * tanHalfFovX),
    (light.position[0] + radius) / (farDepth * tanHalfFovX),
  ];
  const yCandidates = [
    (light.position[1] - radius) / (nearDepth * tanHalfFovY),
    (light.position[1] + radius) / (nearDepth * tanHalfFovY),
    (light.position[1] - radius) / (farDepth * tanHalfFovY),
    (light.position[1] + radius) / (farDepth * tanHalfFovY),
  ];

  const minNdcX = Math.min(...xCandidates);
  const maxNdcX = Math.max(...xCandidates);
  const minNdcY = Math.min(...yCandidates);
  const maxNdcY = Math.max(...yCandidates);

  const toClusterX = (ndc: number): number => {
    const normalized = ndc * 0.5 + 0.5;
    return clamp(Math.floor(normalized * grid.clustersX), 0, grid.clustersX - 1);
  };
  const toClusterY = (ndc: number): number => {
    const normalized = ndc * 0.5 + 0.5;
    return clamp(Math.floor(normalized * grid.clustersY), 0, grid.clustersY - 1);
  };

  const minX = toClusterX(Math.min(minNdcX, maxNdcX));
  const maxX = toClusterX(Math.max(minNdcX, maxNdcX));
  const minY = toClusterY(Math.min(minNdcY, maxNdcY));
  const maxY = toClusterY(Math.max(minNdcY, maxNdcY));

  return {
    minX,
    maxX,
    minY,
    maxY,
  };
};

export const assignLightsToClusters = (input: ClusterAssignmentInput): ClusterLightAssignment => {
  const clusterLights: number[][] = Array.from({ length: input.grid.clusterCount }, () => []);
  const maxZ = input.grid.clustersZ - 1;
  for (let lightIndex = 0; lightIndex < input.lights.length; lightIndex += 1) {
    const light = input.lights[lightIndex];
    const depthRange = toDepthRange(light, input.nearPlane, input.farPlane);
    if (!depthRange) {
      continue;
    }
    const minSlice = clamp(
      depthToSlice(
        depthRange[0],
        input.nearPlane,
        input.farPlane,
        input.grid.clustersZ,
        input.zPolicy,
      ),
      0,
      maxZ,
    );
    const maxSlice = clamp(
      depthToSlice(
        depthRange[1],
        input.nearPlane,
        input.farPlane,
        input.grid.clustersZ,
        input.zPolicy,
      ),
      0,
      maxZ,
    );

    const tileRange = toTileRange(
      light,
      input.grid,
      input.nearPlane,
      input.tanHalfFovX,
      input.tanHalfFovY,
    );
    if (tileRange.maxX < tileRange.minX || tileRange.maxY < tileRange.minY) {
      continue;
    }

    for (let z = minSlice; z <= maxSlice; z += 1) {
      for (let y = tileRange.minY; y <= tileRange.maxY; y += 1) {
        for (let x = tileRange.minX; x <= tileRange.maxX; x += 1) {
          const clusterIndex = getClusterIndex(x, y, z, input.grid);
          clusterLights[clusterIndex].push(lightIndex);
        }
      }
    }
  }
  const counts = new Uint32Array(input.grid.clusterCount);
  const offsets = new Uint32Array(input.grid.clusterCount);
  let totalLightIndices = 0;
  for (let index = 0; index < clusterLights.length; index += 1) {
    offsets[index] = totalLightIndices;
    counts[index] = clusterLights[index].length;
    totalLightIndices += clusterLights[index].length;
  }
  const lightIndices = new Uint32Array(totalLightIndices);
  let writeOffset = 0;
  for (const list of clusterLights) {
    for (const lightIndex of list) {
      lightIndices[writeOffset] = lightIndex;
      writeOffset += 1;
    }
  }
  return {
    counts,
    offsets,
    lightIndices,
  };
};
