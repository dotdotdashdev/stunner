export const DOF_PREFILTER_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uDepth;
uniform vec2 uNearFar;
uniform float uFocusDistance;
uniform float uFocusRange;
uniform float uAperture;
uniform float uMaxCoC;

out vec4 outColor;

float linearizeDepth(float depth, float nearPlane, float farPlane) {
  return (nearPlane * farPlane) / max(0.00001, farPlane - depth * (farPlane - nearPlane));
}

void main() {
  vec3 source = texture(uSource, vUv).rgb;
  float depth = texture(uDepth, vUv).r;
  float linearDepth = linearizeDepth(depth, uNearFar.x, uNearFar.y);

  float focusDistance = max(0.001, uFocusDistance);
  float focusRange = max(0.0001, uFocusRange);
  float maxCoC = max(0.0001, uMaxCoC);

  float coc = abs(linearDepth - focusDistance) / focusRange;
  coc = clamp(coc * max(0.0, uAperture), 0.0, maxCoC);
  float normalizedCoC = coc / maxCoC;

  outColor = vec4(source, normalizedCoC);
}
`;