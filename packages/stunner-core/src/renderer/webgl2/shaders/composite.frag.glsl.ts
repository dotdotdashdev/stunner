export const COMPOSITE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uWorldPosition;
uniform sampler2D uDepth;
uniform vec2 uNearFar;
uniform vec3 uCameraRight;
uniform vec3 uCameraUp;
uniform vec3 uCameraForward;
uniform float uCameraTanHalfFov;
uniform float uCameraAspect;

uniform float uFogEnabled;
uniform vec3 uFogColor;
uniform float uFogStartDistance;
uniform float uFogEndDistance;
uniform float uFogDensity;
uniform float uFogHeightFalloff;

uniform float uHorizonBlendStart;
uniform float uHorizonBlendEnd;
uniform float uHorizonFogInfluence;
uniform float uGroundLift;
uniform vec3 uSkyColorAbove;
uniform vec3 uSkyColorBelow;
uniform vec3 uHorizonFogColor;

uniform float uKeyLightEnabled;
uniform float uKeyLightSourceVisible;
uniform float uKeyLightSourceEmissive;
uniform vec2 uKeyLightUv;
uniform float uKeyLightSourceRadius;
uniform float uKeyLightSourceEdgeSoftness;
uniform float uKeyLightIntensity;
uniform vec3 uKeyLightColor;

uniform float uColorGradingEnabled;
uniform float uTonemapper;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;
uniform float uTint;

out vec4 outColor;

float clamp01(float value) {
  return clamp(value, 0.0, 1.0);
}

float linearizeDepth(float depth, float nearPlane, float farPlane) {
  return (nearPlane * farPlane) / max(0.00001, farPlane - depth * (farPlane - nearPlane));
}

float reinhard(float value) {
  return value / (1.0 + value);
}

float filmic(float value) {
  float x = max(0.0, value - 0.004);
  return (x * (6.2 * x + 0.5)) / (x * (6.2 * x + 1.7) + 0.06);
}

float acesApprox(float value) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((value * (a * value + b)) / (value * (c * value + d) + e), 0.0, 1.0);
}

float tonemap(float value, float operatorIndex) {
  if (operatorIndex < 0.5) {
    return acesApprox(value);
  }
  if (operatorIndex < 1.5) {
    return filmic(value);
  }
  return reinhard(value);
}

vec3 computeSkyRayDirection(vec2 uv) {
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 ray = normalize(
    uCameraForward
    + uCameraRight * (ndc.x * uCameraAspect * uCameraTanHalfFov)
    + uCameraUp * (ndc.y * uCameraTanHalfFov)
  );
  return ray;
}

vec3 applyColorGrading(vec3 color) {
  if (uColorGradingEnabled < 0.5) {
    return color;
  }

  float exposureScale = exp2(uExposure);
  vec3 graded = color * exposureScale;

  float luma = dot(graded, vec3(0.2126, 0.7152, 0.0722));
  graded = vec3(luma) + (graded - vec3(luma)) * max(0.0, uSaturation);
  graded = (graded - vec3(0.5)) * max(0.0, uContrast) + vec3(0.5);
  graded.r += uTemperature * 0.02 + uTint * 0.01;
  graded.g -= uTint * 0.01;
  graded.b -= uTemperature * 0.02;

  graded = max(graded, vec3(0.0));
  return vec3(
    tonemap(graded.r, uTonemapper),
    tonemap(graded.g, uTonemapper),
    tonemap(graded.b, uTonemapper)
  );
}

void main() {
  vec3 source = texture(uSource, vUv).rgb;
  vec3 worldPos = texture(uWorldPosition, vUv).xyz;
  float depth = texture(uDepth, vUv).r;
  bool isSky = depth >= 0.9999;

  vec3 skyRay = computeSkyRayDirection(vUv);
  float vertical = skyRay.y;
  float skyT = smoothstep(uHorizonBlendStart, uHorizonBlendEnd, vertical + uGroundLift);
  vec3 skyColor = mix(uSkyColorBelow, uSkyColorAbove, skyT);

  vec3 color = isSky ? skyColor : source;

  if (!isSky && uFogEnabled > 0.5) {
    float linearDepth = linearizeDepth(depth, uNearFar.x, uNearFar.y);
    float depthRange = max(0.001, uFogEndDistance - uFogStartDistance);
    float distanceFactor = clamp01((linearDepth - uFogStartDistance) / depthRange);
    float densityFactor = 1.0 - exp(-max(0.0, linearDepth) * max(0.0, uFogDensity));
    float heightFactor = uFogHeightFalloff > 0.0
      ? exp(-max(0.0, worldPos.y + uGroundLift) * uFogHeightFalloff)
      : 1.0;
    float fogAmount = clamp01(distanceFactor * densityFactor * heightFactor);
    vec3 fogColor = mix(uFogColor, uHorizonFogColor, clamp01(uHorizonFogInfluence));
    color = mix(color, fogColor, fogAmount);
  }

  if (isSky && uKeyLightEnabled > 0.5 && uKeyLightSourceVisible > 0.5) {
    vec2 delta = vUv - uKeyLightUv;
    vec2 depthSize = vec2(textureSize(uDepth, 0));
    float aspect = depthSize.x / max(1.0, depthSize.y);
    delta.x *= aspect;
    float radius = max(0.001, uKeyLightSourceRadius * 0.08);
    float distanceToCenter = length(delta);
    float hardDisk = step(distanceToCenter, radius);
    float radialGradient = 1.0 - clamp01(distanceToCenter / radius);
    float edgeSoftness = clamp01(uKeyLightSourceEdgeSoftness);
    float disk = mix(hardDisk, radialGradient, edgeSoftness);
    float emissiveScale = uKeyLightSourceEmissive > 0.5 ? 1.0 : 0.35;
    color += uKeyLightColor * uKeyLightIntensity * disk * emissiveScale;
  }

  color = applyColorGrading(color);
  outColor = vec4(color, 1.0);
}
`;