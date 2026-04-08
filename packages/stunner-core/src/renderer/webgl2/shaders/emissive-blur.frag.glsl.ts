export const EMISSIVE_BLUR_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform vec2 uDirection;

out vec4 outColor;

void main() {
  vec3 color = texture(uSource, vUv).rgb * 0.227027;
  color += texture(uSource, vUv + uDirection * 1.384615).rgb * 0.316216;
  color += texture(uSource, vUv - uDirection * 1.384615).rgb * 0.316216;
  color += texture(uSource, vUv + uDirection * 3.230769).rgb * 0.070270;
  color += texture(uSource, vUv - uDirection * 3.230769).rgb * 0.070270;
  outColor = vec4(color, 1.0);
}
`;
