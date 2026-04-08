export const BLOOM_PREFILTER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform float uThreshold;
uniform float uKnee;

out vec4 outColor;

void main() {
  vec3 color = texture(uSource, vUv).rgb;
  float brightness = max(color.r, max(color.g, color.b));
  float knee = max(0.0001, uKnee);
  float soft = clamp((brightness - uThreshold + knee) / (2.0 * knee), 0.0, 1.0);
  float contribution = max(brightness - uThreshold, 0.0) + soft * soft * knee;
  contribution /= max(brightness, 0.0001);
  outColor = vec4(color * contribution, 1.0);
}
`;
