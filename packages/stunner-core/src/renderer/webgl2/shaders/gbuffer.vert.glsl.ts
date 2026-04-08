export const GBUFFER_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;

uniform mat4 uViewProjection;
uniform mat4 uModel;
uniform vec4 uUvScaleOffset;

out vec3 vWorldNormal;
out vec2 vUv;
out vec3 vWorldPos;

void main() {
  vec4 worldPos = uModel * vec4(aPosition, 1.0);
  mat3 normalMatrix = transpose(inverse(mat3(uModel)));
  vWorldNormal = normalize(normalMatrix * aNormal);
  vUv = aUv * uUvScaleOffset.xy + uUvScaleOffset.zw;
  vWorldPos = worldPos.xyz;
  gl_Position = uViewProjection * worldPos;
}
`;
