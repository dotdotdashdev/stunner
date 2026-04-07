export const EMISSIVE_EXTRACT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uEmissiveAo;
uniform float uBoost;

out vec4 outColor;

void main() {
  vec3 emissive = texture(uEmissiveAo, vUv).rgb;
  outColor = vec4(emissive * max(0.0, uBoost), 1.0);
}
`;
