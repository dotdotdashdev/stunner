export const SSAO_COMPOSE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uLighting;
uniform sampler2D uOcclusion;

out vec4 outColor;

void main() {
  vec3 lit = texture(uLighting, vUv).rgb;
  float ao = texture(uOcclusion, vUv).r;
  outColor = vec4(lit * ao, 1.0);
}
`;
