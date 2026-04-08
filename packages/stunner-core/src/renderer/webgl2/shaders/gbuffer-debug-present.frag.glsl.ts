export const GBUFFER_DEBUG_PRESENT_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uColorTexture;
uniform sampler2D uDepthTexture;
uniform float uPresentMode;

out vec4 outColor;

void main() {
  if (uPresentMode < 0.5) {
    outColor = texture(uColorTexture, vUv);
    return;
  }

  float depth = texture(uDepthTexture, vUv).r;
  float visual = 1.0 - depth;
  outColor = vec4(vec3(visual), 1.0);
}
`;
