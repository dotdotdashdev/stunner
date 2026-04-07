export const SSAO_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uNormalRoughness;
uniform sampler2D uDepth;
uniform vec2 uInvResolution;
uniform vec2 uNearFar;
uniform float uRadius;
uniform float uIntensity;
uniform float uSampleScale;

out vec4 outColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float linearizeDepth(float depth, float nearPlane, float farPlane) {
  return (nearPlane * farPlane) / max(0.00001, farPlane - depth * (farPlane - nearPlane));
}

void main() {
  vec3 normal = normalize(texture(uNormalRoughness, vUv).xyz * 2.0 - 1.0);
  float centerDepth = texture(uDepth, vUv).r;
  float centerLinear = linearizeDepth(centerDepth, uNearFar.x, uNearFar.y);

  float occlusion = 0.0;
  float weight = 0.0;
  int taps = 8;

  for (int i = 0; i < 16; i += 1) {
    if (i >= taps) {
      break;
    }
    float fi = float(i);
    float angle = fi * 2.39996323 + hash12(vUv + fi) * 6.2831853;
    float ring = sqrt((fi + 0.5) / float(taps));
    vec2 dir = vec2(cos(angle), sin(angle));
    vec2 offset = dir * ring * uRadius * uSampleScale * uInvResolution;

    vec2 sampleUv = clamp(vUv + offset, vec2(0.0), vec2(1.0));
    float sampleDepth = texture(uDepth, sampleUv).r;
    float sampleLinear = linearizeDepth(sampleDepth, uNearFar.x, uNearFar.y);

    float rangeWeight = smoothstep(0.0, 1.0, uRadius / max(0.0001, abs(sampleLinear - centerLinear)));
    float delta = centerLinear - sampleLinear;
    float horizon = max(0.0, delta - 0.001);
    float normalWeight = max(0.0, dot(normal, normalize(vec3(dir, 0.5))));

    occlusion += horizon * rangeWeight * normalWeight;
    weight += rangeWeight;
  }

  float occlusionFactor = clamp((occlusion / max(0.0001, weight)) * uIntensity * 0.75, 0.0, 0.8);
  float ao = 1.0 - occlusionFactor;
  outColor = vec4(vec3(ao), 1.0);
}
`;
