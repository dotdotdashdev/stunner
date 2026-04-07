export const EMISSIVE_COMPOSE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uEmissive;
uniform sampler2D uShafts;
uniform float uTrailMix;
uniform float uShaftsEnabled;

out vec4 outColor;

void main() {
  vec3 source = texture(uSource, vUv).rgb;
  vec3 emissive = texture(uEmissive, vUv).rgb;
  vec3 shafts = texture(uShafts, vUv).rgb;
  vec3 result = source + emissive * max(0.0, uTrailMix);
  if (uShaftsEnabled > 0.5) {
    result += shafts;
  }
  outColor = vec4(result, 1.0);
}
`;
