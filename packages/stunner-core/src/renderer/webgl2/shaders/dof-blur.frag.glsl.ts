export const DOF_BLUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform vec2 uDirection;
uniform float uBlurScale;

out vec4 outColor;

void main() {
  vec4 centerSample = texture(uSource, vUv);
  float cocRadius = centerSample.a * uBlurScale;

  vec3 accum = centerSample.rgb;
  float alphaAccum = centerSample.a;
  float weightAccum = 1.0;

  for (int tap = 1; tap <= 4; tap += 1) {
    float offset = float(tap) * (1.0 + cocRadius);
    vec2 delta = uDirection * offset;

    vec4 sampleA = texture(uSource, clamp(vUv + delta, vec2(0.0), vec2(1.0)));
    vec4 sampleB = texture(uSource, clamp(vUv - delta, vec2(0.0), vec2(1.0)));

    float weight = 1.0 / (1.0 + float(tap) * 0.85);
    accum += (sampleA.rgb + sampleB.rgb) * weight;
    alphaAccum += (sampleA.a + sampleB.a) * weight;
    weightAccum += 2.0 * weight;
  }

  outColor = vec4(accum / max(0.0001, weightAccum), alphaAccum / max(0.0001, weightAccum));
}
`;