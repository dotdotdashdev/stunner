export const GBUFFER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec3 vWorldNormal;
in vec2 vUv;

uniform vec4 uBaseColor;
uniform vec3 uEmissive;
uniform float uRoughness;
uniform float uMetallic;
uniform float uTransparent;
uniform float uUseBaseColorTexture;
uniform sampler2D uBaseColorTexture;

layout(location = 0) out vec4 outAlbedoMetallic;
layout(location = 1) out vec4 outNormalRoughness;
layout(location = 2) out vec4 outEmissiveAo;
layout(location = 3) out vec4 outMaterialFlags;

void main() {
  vec4 sampledBaseColor = texture(uBaseColorTexture, vUv);
  vec4 effectiveBaseColor = mix(uBaseColor, uBaseColor * sampledBaseColor, step(0.5, uUseBaseColorTexture));
  vec3 packedNormal = normalize(vWorldNormal) * 0.5 + 0.5;

  outAlbedoMetallic = vec4(effectiveBaseColor.rgb, clamp(uMetallic, 0.0, 1.0));
  outNormalRoughness = vec4(packedNormal, clamp(uRoughness, 0.04, 1.0));
  outEmissiveAo = vec4(max(uEmissive, vec3(0.0)), 1.0);
  outMaterialFlags = vec4(clamp(uTransparent, 0.0, 1.0), 0.0, 0.0, effectiveBaseColor.a);
}
`;
