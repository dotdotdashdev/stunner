export const BLOOM_COMPOSE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uBloom;
uniform float uBloomIntensity;

out vec4 outColor;

void main() {
  vec3 source = texture(uSource, vUv).rgb;
  vec3 bloom = texture(uBloom, vUv).rgb;
  outColor = vec4(source + bloom * max(0.0, uBloomIntensity), 1.0);
}
`;
