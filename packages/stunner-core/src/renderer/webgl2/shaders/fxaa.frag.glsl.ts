export const FXAA_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSource;
uniform vec2 uInvResolution;

out vec4 outColor;

float luma(vec3 color) {
  return dot(color, vec3(0.299, 0.587, 0.114));
}

void main() {
  vec3 rgbM = texture(uSource, vUv).rgb;
  vec3 rgbNW = texture(uSource, vUv + vec2(-1.0, -1.0) * uInvResolution).rgb;
  vec3 rgbNE = texture(uSource, vUv + vec2(1.0, -1.0) * uInvResolution).rgb;
  vec3 rgbSW = texture(uSource, vUv + vec2(-1.0, 1.0) * uInvResolution).rgb;
  vec3 rgbSE = texture(uSource, vUv + vec2(1.0, 1.0) * uInvResolution).rgb;

  float lumaM = luma(rgbM);
  float lumaNW = luma(rgbNW);
  float lumaNE = luma(rgbNE);
  float lumaSW = luma(rgbSW);
  float lumaSE = luma(rgbSE);

  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  float range = lumaMax - lumaMin;
  if (range < max(0.0312, lumaMax * 0.125)) {
    outColor = vec4(rgbM, 1.0);
    return;
  }

  vec2 dir;
  dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
  dir.y = (lumaNW + lumaSW) - (lumaNE + lumaSE);

  float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.0625 * 0.25, 0.001);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * uInvResolution;

  vec3 rgbA = 0.5 * (
    texture(uSource, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
    texture(uSource, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture(uSource, vUv + dir * -0.5).rgb +
    texture(uSource, vUv + dir * 0.5).rgb
  );

  float lumaB = luma(rgbB);
  if (lumaB < lumaMin || lumaB > lumaMax) {
    outColor = vec4(rgbA, 1.0);
    return;
  }

  outColor = vec4(rgbB, 1.0);
}
`;