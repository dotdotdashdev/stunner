# Clustered Lighting Evaluator Integration

Agent target: understand what the current clustered evaluator is used for in-frame.

## Source of truth

- `packages/stunner-core/src/renderer/shading/ClusteredLightingEvaluator.ts`
- `packages/stunner-core/src/renderer/RendererEngine.ts`

## Current role

- The evaluator computes a heuristic RGB lighting result plus cluster assignment metadata.
- Current runtime engines do not consume this evaluator directly.
- Evaluator output is consumed by `PostProcessingGraph` reference flow.

## Debug modes

Driven by `clustered.debugView`:
- `off`
- `clusters`
- `lights`
- `shadows`
- `emissive`

## Agent guidance

- Treat evaluator output as renderer control signal / visualization aid.
- Do not assume this module is a full material-light BRDF pipeline.
