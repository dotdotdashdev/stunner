export const GBUFFER_INSTANCED_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in vec4 aInstanceModel0;
layout(location = 4) in vec4 aInstanceModel1;
layout(location = 5) in vec4 aInstanceModel2;
layout(location = 6) in vec4 aInstanceModel3;

uniform mat4 uViewProjection;
uniform vec4 uUvScaleOffset;

out vec3 vWorldNormal;
out vec2 vUv;
out vec3 vWorldPos;

void main() {
  mat4 model = mat4(aInstanceModel0, aInstanceModel1, aInstanceModel2, aInstanceModel3);
  vec4 worldPos = model * vec4(aPosition, 1.0);
  mat3 normalMatrix = transpose(inverse(mat3(model)));
  vWorldNormal = normalize(normalMatrix * aNormal);
  vUv = aUv * uUvScaleOffset.xy + uUvScaleOffset.zw;
  vWorldPos = worldPos.xyz;
  gl_Position = uViewProjection * worldPos;
}
`;