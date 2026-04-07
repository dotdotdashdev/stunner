export const EMISSIVE_ACCUMULATE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uCurrent;
uniform sampler2D uHistory;
uniform float uTrailLength;
uniform float uHistoryValid;

out vec4 outColor;

void main() {
  vec3 currentValue = texture(uCurrent, vUv).rgb;
  vec3 historyValue = texture(uHistory, vUv).rgb;
  float trail = clamp(uTrailLength, 0.0, 0.995);
  vec3 accumulated = mix(currentValue, historyValue, trail);
  vec3 result = mix(currentValue, accumulated, step(0.5, uHistoryValid));
  outColor = vec4(result, 1.0);
}
`;
