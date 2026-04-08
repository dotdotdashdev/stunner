export const SSAO_BLUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uOcclusion;
uniform vec2 uInvResolution;

out vec4 outColor;

void main() {
  float sum = 0.0;
  float weight = 0.0;
  for (int y = -1; y <= 1; y += 1) {
    for (int x = -1; x <= 1; x += 1) {
      vec2 offset = vec2(float(x), float(y)) * uInvResolution;
      float w = (x == 0 && y == 0) ? 2.0 : 1.0;
      sum += texture(uOcclusion, vUv + offset).r * w;
      weight += w;
    }
  }
  float ao = sum / max(0.0001, weight);
  outColor = vec4(vec3(ao), 1.0);
}
`;
