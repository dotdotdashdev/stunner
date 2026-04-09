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

uniform vec3 uCameraPosition;
uniform vec3 uCameraRight;
uniform vec3 uCameraUp;
uniform vec3 uCameraForward;
uniform float uCameraTanHalfFov;
uniform float uCameraAspect;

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

vec2 projectWorldToUv(vec3 worldPosition) {
  vec3 toPoint = worldPosition - uCameraPosition;
  float z = dot(toPoint, uCameraForward);
  if (z <= 0.0001) {
    return vec2(-1.0, -1.0);
  }

  float x = dot(toPoint, uCameraRight);
  float y = dot(toPoint, uCameraUp);

  float ndcX = x / (z * uCameraAspect * max(0.0001, uCameraTanHalfFov));
  float ndcY = y / (z * max(0.0001, uCameraTanHalfFov));
  vec2 uv = vec2(ndcX, ndcY) * 0.5 + 0.5;
  // WebGL2 reflection sampling uses the opposite raster-space orientation for
  // this post source texture path; flip both axes to keep mirror probes aligned.
  return vec2(1.0 - uv.x, 1.0 - uv.y);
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
  vec3 worldPosition = texture(uWorldPosition, vUv).xyz;

  float metallic = clamp(albedoMetallic.a, 0.0, 1.0);
  float roughness = clamp(normalRoughness.a, 0.04, 1.0);
  vec3 normal = normalize(normalRoughness.rgb * 2.0 - 1.0);
  vec3 viewDirection = normalize(uCameraPosition - worldPosition);
  vec3 reflectionDirection = reflect(-viewDirection, normal);

  float ndv = max(dot(normal, viewDirection), 0.0);
  float fresnel = pow(1.0 - ndv, 5.0);
  float metallicWeight = metallic * (1.0 - roughness * 0.82);
  float baseWeight = clamp(metallicWeight * (0.55 + 0.45 * fresnel), 0.0, 0.92);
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
    vec3 toProbeCenter = worldPosition - probePositionRadius.xyz;
    float sphereB = dot(toProbeCenter, reflectionDirection);
    float sphereC = dot(toProbeCenter, toProbeCenter) - probeRadius * probeRadius;
    float sphereH = sphereB * sphereB - sphereC;
    if (sphereH <= 0.0) {
      continue;
    }

    float probeHitDistance = max(0.0, -sphereB + sqrt(sphereH));
    vec3 probeSamplePosition = worldPosition + reflectionDirection * probeHitDistance;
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
    vec3 probeSampleColor = texture(uSource, probeUv).rgb * probeTintStrength.rgb;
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
    vec3 planarSampleColor = texture(uSource, planarUv).rgb;
    reflectionAccum += planarSampleColor * planarWeight;
    reflectionWeight += planarWeight;
  }

  vec3 reflectedColor = sourceColor;
  if (reflectionWeight > 0.0001) {
    vec3 reflectionColor = reflectionAccum / reflectionWeight;
    reflectedColor = mix(sourceColor, reflectionColor, clamp(reflectionWeight, 0.0, 0.85));
  }

  outColor = vec4(reflectedColor, 1.0);
}
`;
