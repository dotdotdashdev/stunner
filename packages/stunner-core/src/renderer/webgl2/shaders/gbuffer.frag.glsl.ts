export const GBUFFER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vWorldNormal;
in vec2 vUv;
in vec3 vWorldPos;

uniform vec4 uBaseColor;
uniform vec3 uEmissive;
uniform float uRoughness;
uniform float uMetallic;
uniform float uTransparent;
uniform float uUseBaseColorTexture;
uniform sampler2D uBaseColorTexture;
uniform float uUseEmissiveTexture;
uniform sampler2D uEmissiveTexture;

layout(location = 0) out vec4 outAlbedoMetallic;
layout(location = 1) out vec4 outNormalRoughness;
layout(location = 2) out vec4 outEmissiveAo;
layout(location = 3) out vec4 outMaterialFlags;

void main() {
  vec4 sampledBaseColor = texture(uBaseColorTexture, vUv);
  vec3 sampledEmissive = texture(uEmissiveTexture, vUv).rgb;
  vec4 effectiveBaseColor = mix(uBaseColor, uBaseColor * sampledBaseColor, step(0.5, uUseBaseColorTexture));
  vec3 effectiveEmissive = mix(uEmissive, uEmissive * sampledEmissive, step(0.5, uUseEmissiveTexture));
  vec3 packedNormal = normalize(vWorldNormal) * 0.5 + 0.5;
  float transparentMask = step(0.5, uTransparent);
  float alphaCoverage = mix(1.0, clamp(effectiveBaseColor.a, 0.0, 1.0), transparentMask);
  vec3 gBufferAlbedo = effectiveBaseColor.rgb * alphaCoverage;
  float gBufferMetallic = mix(clamp(uMetallic, 0.0, 1.0), alphaCoverage, transparentMask);

  outAlbedoMetallic = vec4(gBufferAlbedo, gBufferMetallic);
  outNormalRoughness = vec4(packedNormal, clamp(uRoughness, 0.04, 1.0));
  outEmissiveAo = vec4(max(effectiveEmissive, vec3(0.0)), 1.0);
  outMaterialFlags = vec4(vWorldPos, clamp(uTransparent, 0.0, 1.0));
}
`;
