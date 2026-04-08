export const EMISSIVE_EXTRACT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uEmissiveAo;
uniform sampler2D uDepth;
uniform float uBoost;
uniform float uKeyLightEnabled;
uniform float uKeyLightSourceVisible;
uniform float uKeyLightSourceEmissive;
uniform vec2 uKeyLightUv;
uniform float uKeyLightSourceRadius;
uniform float uKeyLightSourceEdgeSoftness;
uniform float uKeyLightIntensity;
uniform vec3 uKeyLightColor;

out vec4 outColor;

float clamp01(float value) {
  return clamp(value, 0.0, 1.0);
}

void main() {
  vec3 emissive = texture(uEmissiveAo, vUv).rgb * max(0.0, uBoost);
  vec3 keyLightEmissive = vec3(0.0);
  float depth = texture(uDepth, vUv).r;
  bool isSky = depth >= 0.9999;

  if (isSky && uKeyLightEnabled > 0.5 && uKeyLightSourceVisible > 0.5 && uKeyLightSourceEmissive > 0.5) {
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
    keyLightEmissive = uKeyLightColor * uKeyLightIntensity * disk;
  }

  outColor = vec4(emissive + keyLightEmissive, 1.0);
}
`;
