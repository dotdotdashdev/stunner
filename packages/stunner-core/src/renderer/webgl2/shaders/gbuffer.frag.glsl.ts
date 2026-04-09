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
uniform float uUseOrmTexture;
uniform sampler2D uOrmTexture;
uniform float uUseRmTexture;
uniform sampler2D uRmTexture;
uniform float uUseRoughnessTexture;
uniform sampler2D uRoughnessTexture;
uniform float uUseMetallicTexture;
uniform sampler2D uMetallicTexture;

layout(location = 0) out vec4 outAlbedoMetallic;
layout(location = 1) out vec4 outNormalRoughness;
layout(location = 2) out vec4 outEmissiveAo;
layout(location = 3) out vec4 outMaterialFlags;

void main() {
  vec4 sampledBaseColor = texture(uBaseColorTexture, vUv);
  vec3 sampledEmissive = texture(uEmissiveTexture, vUv).rgb;
  vec3 sampledOrm = texture(uOrmTexture, vUv).rgb;
  vec2 sampledRm = texture(uRmTexture, vUv).rg;
  float sampledRoughness = texture(uRoughnessTexture, vUv).r;
  float sampledMetallic = texture(uMetallicTexture, vUv).r;
  vec4 effectiveBaseColor = mix(uBaseColor, uBaseColor * sampledBaseColor, step(0.5, uUseBaseColorTexture));
  vec3 effectiveEmissive = mix(uEmissive, uEmissive * sampledEmissive, step(0.5, uUseEmissiveTexture));
  vec3 effectiveOrm = mix(vec3(1.0), sampledOrm, step(0.5, uUseOrmTexture));
  vec2 effectiveRm = mix(vec2(1.0), sampledRm, step(0.5, uUseRmTexture));
  float effectiveRoughnessTexture = mix(1.0, sampledRoughness, step(0.5, uUseRoughnessTexture));
  float effectiveMetallicTexture = mix(1.0, sampledMetallic, step(0.5, uUseMetallicTexture));
  vec3 packedNormal = normalize(vWorldNormal) * 0.5 + 0.5;
  float transparentMask = step(0.5, uTransparent);
  float alphaCoverage = mix(1.0, clamp(effectiveBaseColor.a, 0.0, 1.0), transparentMask);
  float surfaceRoughness = clamp(
    uRoughness * effectiveOrm.g * effectiveRm.x * effectiveRoughnessTexture,
    0.04,
    1.0
  );
  float surfaceMetallic = clamp(
    uMetallic * effectiveOrm.b * effectiveRm.y * effectiveMetallicTexture,
    0.0,
    1.0
  );
  vec3 gBufferAlbedo = effectiveBaseColor.rgb * alphaCoverage;
  float gBufferMetallic = mix(surfaceMetallic, alphaCoverage, transparentMask);

  outAlbedoMetallic = vec4(gBufferAlbedo, gBufferMetallic);
  outNormalRoughness = vec4(packedNormal, surfaceRoughness);
  outEmissiveAo = vec4(max(effectiveEmissive, vec3(0.0)), 1.0);
  outMaterialFlags = vec4(vWorldPos, clamp(uTransparent, 0.0, 1.0));
}
`;
