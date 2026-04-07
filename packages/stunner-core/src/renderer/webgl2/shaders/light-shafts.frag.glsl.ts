export const LIGHT_SHAFTS_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform vec2 uLightUv;
uniform float uIntensity;
uniform float uDecay;
uniform float uThreshold;
uniform float uSampleCount;

out vec4 outColor;

void main() {
  vec2 delta = (uLightUv - vUv) / max(1.0, uSampleCount);
  vec2 uv = vUv;
  vec3 accum = vec3(0.0);
  float illumination = 1.0;
  for (int i = 0; i < 128; i += 1) {
    if (float(i) >= uSampleCount) {
      break;
    }
    uv += delta;
    vec3 sampleColor = texture(uSource, clamp(uv, vec2(0.0), vec2(1.0))).rgb;
    float luma = dot(sampleColor, vec3(0.2126, 0.7152, 0.0722));
    float gated = max(0.0, luma - uThreshold);
    accum += sampleColor * gated * illumination;
    illumination *= clamp(uDecay, 0.0, 1.0);
  }
  outColor = vec4(accum * max(0.0, uIntensity), 1.0);
}
`;
