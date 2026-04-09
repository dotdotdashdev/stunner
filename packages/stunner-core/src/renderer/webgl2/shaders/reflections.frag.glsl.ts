export const REFLECTIONS_FRAGMENT_SHADER = `#version 300 es
precision highp float;

#define MAX_REFLECTION_PROBES 4
#define MAX_PLANAR_REFLECTIONS 2

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uAlbedoMetallic;
uniform sampler2D uNormalRoughness;
uniform sampler2D uWorldPosition;
uniform sampler2D uDepth;
uniform sampler2D uEmissiveAo;

uniform vec3 uCameraPosition;
uniform mat4 uViewProjection;

uniform int uReflectionProbeCount;
uniform vec4 uReflectionProbePositionRadius[MAX_REFLECTION_PROBES];
uniform vec4 uReflectionProbeTintStrength[MAX_REFLECTION_PROBES];
uniform float uProbeReflectionStrength;

uniform int uPlanarReflectionCount;
uniform vec4 uPlanarReflectionNormalOffset[MAX_PLANAR_REFLECTIONS];
uniform vec2 uPlanarReflectionFadeRange[MAX_PLANAR_REFLECTIONS];
uniform float uPlanarReflectionStrength[MAX_PLANAR_REFLECTIONS];
uniform float uPlanarReflectionsStrength;

uniform float uReflectionEdgeFadeStart;
uniform float uReflectionEdgeFadeEnd;

out vec4 outColor;

float clamp01(float value) {
  return clamp(value, 0.0, 1.0);
}

bool isUvInBounds(vec2 uv) {
  return uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
}

vec3 sampleReflectionTexture(vec2 uv) {
  return texture(uSource, uv).rgb;
}

vec2 projectWorldToUv(vec3 worldPosition) {
  vec4 clip = uViewProjection * vec4(worldPosition, 1.0);
  if (clip.w <= 0.0001) {
    return vec2(-1.0, -1.0);
  }
  vec2 ndc = clip.xy / clip.w;
  return ndc * 0.5 + 0.5;
}

void main() {
  vec3 sourceColor = texture(uSource, vUv).rgb;
  float depth = texture(uDepth, vUv).r;
  if (depth >= 0.9999) {
    outColor = vec4(sourceColor, 1.0);
    return;
  }

  vec4 albedoMetallic = texture(uAlbedoMetallic, vUv);
  vec4 normalRoughness = texture(uNormalRoughness, vUv);
  vec4 worldPositionSample = texture(uWorldPosition, vUv);
  vec3 worldPosition = worldPositionSample.xyz;
  float transparentMask = clamp(worldPositionSample.a, 0.0, 1.0);

  vec3 albedo = clamp(albedoMetallic.rgb, 0.0, 1.0);
  float metallic = clamp(albedoMetallic.a, 0.0, 1.0);
  float roughness = clamp(normalRoughness.a, 0.04, 1.0);
  vec3 normal = normalize(normalRoughness.rgb * 2.0 - 1.0);
  vec3 viewDirection = normalize(uCameraPosition - worldPosition);
  vec3 reflectionDirection = reflect(-viewDirection, normal);

  float ndv = max(dot(normal, viewDirection), 0.0);
  float fresnel = pow(1.0 - ndv, 5.0);
  float opaqueMask = 1.0 - transparentMask;
  float opaqueRoughnessSuppression = smoothstep(0.28, 0.9, roughness) * 0.45;
  float opaqueRoughnessAttenuation = mix(1.0, 1.0 - opaqueRoughnessSuppression, opaqueMask);
  float metallicWeight = metallic * (1.0 - roughness * 0.82);
  float dielectricWeight = transparentMask * (0.06 + fresnel * 0.24) * (1.0 - roughness * 0.6);
  float baseWeight = clamp(max(metallicWeight * (0.5 + 0.4 * fresnel) * opaqueRoughnessAttenuation, dielectricWeight), 0.0, 0.9);
  if (baseWeight <= 0.0001) {
    outColor = vec4(sourceColor, 1.0);
    return;
  }

  float edgeFadeStart = clamp(uReflectionEdgeFadeStart, 0.0, 0.999);
  float edgeFadeEnd = clamp(max(edgeFadeStart + 0.001, uReflectionEdgeFadeEnd), 0.001, 1.0);

  vec3 reflectionAccum = vec3(0.0);
  float reflectionWeight = 0.0;

  for (int i = 0; i < MAX_REFLECTION_PROBES; i += 1) {
    if (i >= uReflectionProbeCount) {
      break;
    }

    vec4 probePositionRadius = uReflectionProbePositionRadius[i];
    vec4 probeTintStrength = uReflectionProbeTintStrength[i];
    float probeRadius = max(0.001, probePositionRadius.w);
    float distanceToProbe = distance(worldPosition, probePositionRadius.xyz);
    if (distanceToProbe > probeRadius) {
      continue;
    }

    // Trace from the shaded surface along the reflected ray to the probe boundary.
    // Sampling from probe-center direction biases heavily toward sky-only results.
    vec3 probeDirection = normalize(
      vec3(
        reflectionDirection.x,
        mix(reflectionDirection.y, -reflectionDirection.y, opaqueMask),
        reflectionDirection.z
      )
    );
    vec3 toProbeCenter = worldPosition - probePositionRadius.xyz;
    float sphereB = dot(toProbeCenter, probeDirection);
    float sphereC = dot(toProbeCenter, toProbeCenter) - probeRadius * probeRadius;
    float sphereH = sphereB * sphereB - sphereC;
    if (sphereH <= 0.0) {
      continue;
    }

    float probeHitDistance = max(0.0, -sphereB + sqrt(sphereH));
    vec3 probeSamplePosition = worldPosition + probeDirection * probeHitDistance;
    vec2 probeUv = projectWorldToUv(probeSamplePosition);
    if (!isUvInBounds(probeUv)) {
      continue;
    }

    float attenuation = 1.0 - clamp01(distanceToProbe / probeRadius);
    float probeWeight = baseWeight * attenuation * probeTintStrength.w * max(0.0, uProbeReflectionStrength);
    float probeEdgeDistance = min(min(probeUv.x, 1.0 - probeUv.x), min(probeUv.y, 1.0 - probeUv.y));
    float probeEdgeDistance01 = clamp(probeEdgeDistance * 2.0, 0.0, 1.0);
    float probeEdgeFade = smoothstep(edgeFadeStart, edgeFadeEnd, probeEdgeDistance01);
    probeWeight *= probeEdgeFade;
    if (probeWeight <= 0.0001) {
      continue;
    }
    vec3 probeSampleColor = sampleReflectionTexture(probeUv) * probeTintStrength.rgb;
    reflectionAccum += probeSampleColor * probeWeight;
    reflectionWeight += probeWeight;
  }

  for (int i = 0; i < MAX_PLANAR_REFLECTIONS; i += 1) {
    if (i >= uPlanarReflectionCount) {
      break;
    }

    vec4 planeNormalOffset = uPlanarReflectionNormalOffset[i];
    vec3 planeNormal = normalize(planeNormalOffset.xyz);
    float planeDistance = dot(planeNormal, worldPosition) + planeNormalOffset.w;
    vec3 reflectedPosition = worldPosition - 2.0 * planeDistance * planeNormal;
    vec2 planarUv = projectWorldToUv(reflectedPosition);
    if (!isUvInBounds(planarUv)) {
      continue;
    }

    vec2 fadeRange = uPlanarReflectionFadeRange[i];
    float fadeStart = min(fadeRange.x, fadeRange.y);
    float fadeEnd = max(fadeRange.x, fadeRange.y);
    float fade = 1.0;
    if (fadeEnd > fadeStart + 0.0001) {
      fade = 1.0 - smoothstep(fadeStart, fadeEnd, abs(planeDistance));
    }

    float planeDistanceAbs = abs(planeDistance);
    float receiverPlanarity = smoothstep(0.93, 0.995, abs(dot(normal, planeNormal)));
    float nearPlaneStart = max(0.02, fadeStart + 0.05);
    float nearPlaneEnd = max(nearPlaneStart + 0.05, fadeStart + 0.45);
    float receiverNearPlane = 1.0 - smoothstep(nearPlaneStart, nearPlaneEnd, planeDistanceAbs);

    float planarEdgeDistance = min(min(planarUv.x, 1.0 - planarUv.x), min(planarUv.y, 1.0 - planarUv.y));
    float planarEdgeDistance01 = clamp(planarEdgeDistance * 2.0, 0.0, 1.0);
    float planarEdgeFade = smoothstep(edgeFadeStart, edgeFadeEnd, planarEdgeDistance01);

    float planarWeight =
      baseWeight *
      fade *
      receiverPlanarity *
      receiverNearPlane *
      max(0.0, uPlanarReflectionStrength[i]) *
      max(0.0, uPlanarReflectionsStrength) *
      planarEdgeFade;
    if (planarWeight <= 0.0001) {
      continue;
    }
    vec3 planarSampleColor = sampleReflectionTexture(planarUv);
    reflectionAccum += planarSampleColor * planarWeight;
    reflectionWeight += planarWeight;
  }

  vec3 reflectedColor = sourceColor;
  if (reflectionWeight > 0.0001) {
    vec3 reflectionColor = reflectionAccum / reflectionWeight;
    float opaqueReflectionMax = mix(0.86, 0.74, smoothstep(0.35, 0.9, roughness) * opaqueMask);
    reflectedColor = mix(sourceColor, reflectionColor, clamp(reflectionWeight, 0.0, opaqueReflectionMax));
  }

  if (transparentMask > 0.0001) {
    float edgeFresnel = pow(1.0 - ndv, 3.0);
    float grazingStability = smoothstep(0.0, 0.35, ndv);
    vec2 refractDir = normalize(normal.xy + vec2(0.0001, 0.0001));
    float distortion = (0.0012 + (1.0 - roughness) * 0.0065) * transparentMask * grazingStability;
    vec2 refractUv = clamp(vUv + refractDir * distortion, vec2(0.0), vec2(1.0));
    float hitWeight = 0.0;
    float refractDepth = texture(uDepth, refractUv).r;

    // March along the refraction direction to find geometry behind the glass.
    // This recovers scene color detail (textures/stripes) that a single sample misses.
    for (int marchStep = 1; marchStep <= 8; marchStep += 1) {
      float stepT = float(marchStep) / 8.0;
      vec2 candidateUv = clamp(vUv + refractDir * distortion * (1.0 + stepT * 4.0), vec2(0.0), vec2(1.0));
      float candidateDepth = texture(uDepth, candidateUv).r;
      float hasGeometry = 1.0 - step(0.9999, candidateDepth);
      // Transparent pixels do not reliably write depth in this path, so treat
      // nearby/equal depth as valid transmission targets instead of strict "behind" only.
      float depthLikelyValid = smoothstep(depth - 0.003, depth + 0.08, candidateDepth) * hasGeometry;
      float capture = (1.0 - hitWeight) * depthLikelyValid;
      refractUv = mix(refractUv, candidateUv, capture);
      refractDepth = mix(refractDepth, candidateDepth, capture);
      hitWeight = clamp(hitWeight + capture, 0.0, 1.0);
    }

    float refractHasGeometry = 1.0 - step(0.9999, refractDepth);
    vec3 refractedColor = sampleReflectionTexture(refractUv);
    vec3 refractedEmissive = texture(uEmissiveAo, refractUv).rgb;
    vec3 refractedAlbedo = texture(uAlbedoMetallic, refractUv).rgb;
    float albedoPresence = refractHasGeometry * smoothstep(0.02, 0.95, dot(refractedAlbedo, vec3(0.3333)));
    vec3 transmissionColor = mix(refractedColor, mix(refractedColor, refractedAlbedo, 0.7), albedoPresence) + refractedEmissive;
    transmissionColor *= mix(1.24, 1.08, edgeFresnel);
    float transmissionAmount = clamp((1.02 - edgeFresnel * 0.16) * transparentMask, 0.0, 0.99);
    transmissionAmount *= mix(0.9, 1.0, max(hitWeight, refractHasGeometry));

    float reflectionEnergy = clamp(0.12 + edgeFresnel * 0.62 + metallic * 0.08, 0.1, 0.82);
    vec3 transmissionBase = mix(sourceColor, transmissionColor, transmissionAmount);
    vec3 glassColor = mix(transmissionBase, reflectedColor, reflectionEnergy);
    // Keep transparent surfaces present against empty background without milky whitening.
    float subtlePresence = transparentMask * (0.003 + edgeFresnel * 0.02);
    vec3 absorptionTint = mix(vec3(1.0), mix(vec3(0.985, 0.992, 1.0), albedo, 0.06), subtlePresence);
    reflectedColor = glassColor * absorptionTint;
  }

  outColor = vec4(reflectedColor, 1.0);
}
`;
