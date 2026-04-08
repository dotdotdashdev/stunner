# Cluster Assignment API

Agent target: assign lights to cluster depth bands and produce compact index buffers.

## Source of truth

- `packages/stunner-core/src/renderer/cluster/ClusterAssignment.ts`
- Function: `assignLightsToClusters(input)`

## Output buffers

- `counts[clusterId]`: number of lights for the cluster
- `offsets[clusterId]`: start index into `lightIndices`
- `lightIndices`: flat light index list

## Important behavior

- Directional lights are assigned across the full depth range.
- Non-directional lights with non-positive view depth are skipped.
- When `tanHalfFovX` and `tanHalfFovY` are provided, non-directional lights use frustum-aware projected X/Y tile ranges.
- If FOV projection inputs are missing, non-directional lights fall back to full X/Y coverage for the computed Z range.
