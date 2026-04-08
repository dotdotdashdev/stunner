export const SMAA_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform vec2 uInvResolution;

out vec4 outColor;

float luminance(vec3 color) {
  return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec3 center = texture(uSource, vUv).rgb;
  float lumaCenter = luminance(center);

  vec2 px = uInvResolution;
  float lumaL = luminance(texture(uSource, vUv + vec2(-px.x, 0.0)).rgb);
  float lumaR = luminance(texture(uSource, vUv + vec2(px.x, 0.0)).rgb);
  float lumaU = luminance(texture(uSource, vUv + vec2(0.0, px.y)).rgb);
  float lumaD = luminance(texture(uSource, vUv + vec2(0.0, -px.y)).rgb);

  float edgeH = abs(lumaL - lumaCenter) + abs(lumaR - lumaCenter);
  float edgeV = abs(lumaU - lumaCenter) + abs(lumaD - lumaCenter);
  float edge = max(edgeH, edgeV);

  // SMAA-style thresholding with local contrast adaptation.
  float threshold = max(0.03, lumaCenter * 0.08);
  if (edge < threshold) {
    outColor = vec4(center, 1.0);
    return;
  }

  bool horizontalEdge = edgeH >= edgeV;

  // Gather taps along the dominant edge direction (morphological neighborhood blend).
  vec3 a = horizontalEdge
    ? texture(uSource, vUv + vec2(-px.x, 0.0)).rgb
    : texture(uSource, vUv + vec2(0.0, -px.y)).rgb;
  vec3 b = horizontalEdge
    ? texture(uSource, vUv + vec2(px.x, 0.0)).rgb
    : texture(uSource, vUv + vec2(0.0, px.y)).rgb;
  vec3 c = horizontalEdge
    ? texture(uSource, vUv + vec2(-2.0 * px.x, 0.0)).rgb
    : texture(uSource, vUv + vec2(0.0, -2.0 * px.y)).rgb;
  vec3 d = horizontalEdge
    ? texture(uSource, vUv + vec2(2.0 * px.x, 0.0)).rgb
    : texture(uSource, vUv + vec2(0.0, 2.0 * px.y)).rgb;

  vec3 blended1 = (a + b) * 0.5;
  vec3 blended2 = (c + d) * 0.5;

  float blendWeight = clamp((edge - threshold) * 7.0, 0.0, 1.0);
  vec3 aa = mix(center, mix(blended1, blended2, 0.35), blendWeight * 0.85);

  outColor = vec4(aa, 1.0);
}
`;
