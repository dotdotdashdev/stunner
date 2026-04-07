export const MOTION_BLUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uDepth;
uniform vec2 uDirection;
uniform float uBlurAmount;
uniform float uSampleCount;

out vec4 outColor;

void main() {
  vec2 direction = normalize(uDirection);
  if (length(uDirection) < 0.00001 || uBlurAmount <= 0.00001) {
    outColor = texture(uSource, vUv);
    return;
  }

  float depth = texture(uDepth, vUv).r;
  float depthScale = clamp(0.35 + depth * 0.9, 0.2, 1.2);
  float span = uBlurAmount * depthScale * 0.015;

  vec3 accum = vec3(0.0);
  float weightSum = 0.0;

  for (int i = 0; i < 32; i += 1) {
    if (float(i) >= uSampleCount) {
      break;
    }
    float t = (float(i) / max(1.0, uSampleCount - 1.0)) * 2.0 - 1.0;
    float weight = 1.0 - abs(t);
    vec2 sampleUv = clamp(vUv + direction * t * span, vec2(0.0), vec2(1.0));
    accum += texture(uSource, sampleUv).rgb * weight;
    weightSum += weight;
  }

  vec3 color = accum / max(0.0001, weightSum);
  outColor = vec4(color, 1.0);
}
`;