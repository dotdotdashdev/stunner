export const DOF_COMPOSE_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform sampler2D uBlurred;

out vec4 outColor;

void main() {
  vec3 source = texture(uSource, vUv).rgb;
  vec4 blurred = texture(uBlurred, vUv);
  float blurMix = smoothstep(0.02, 0.98, blurred.a);
  vec3 result = mix(source, blurred.rgb, blurMix);
  outColor = vec4(result, 1.0);
}
`;