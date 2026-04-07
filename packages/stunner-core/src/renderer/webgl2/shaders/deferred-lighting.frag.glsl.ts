export const DEFERRED_LIGHTING_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uAlbedoMetallic;
uniform sampler2D uNormalRoughness;
uniform sampler2D uEmissiveAo;

uniform vec3 uDirectionalLightDirection;
uniform vec3 uDirectionalLightColor;
uniform float uDirectionalLightIntensity;
uniform float uAmbientStrength;

out vec4 outColor;

void main() {
  vec4 albedoMetallic = texture(uAlbedoMetallic, vUv);
  vec4 normalRoughness = texture(uNormalRoughness, vUv);
  vec4 emissiveAo = texture(uEmissiveAo, vUv);

  vec3 albedo = albedoMetallic.rgb;
  float metallic = clamp(albedoMetallic.a, 0.0, 1.0);
  vec3 normal = normalize(normalRoughness.rgb * 2.0 - 1.0);
  float roughness = clamp(normalRoughness.a, 0.04, 1.0);

  vec3 lightDirection = normalize(-uDirectionalLightDirection);
  float ndl = max(dot(normal, lightDirection), 0.0);

  vec3 diffuse = albedo * (1.0 - metallic * 0.6);
  float specPower = mix(8.0, 96.0, 1.0 - roughness);
  float specFactor = pow(ndl, specPower) * mix(0.04, 1.0, metallic);
  vec3 specular = specFactor * uDirectionalLightColor;

  vec3 lighting = diffuse * (uAmbientStrength + ndl * uDirectionalLightIntensity) * uDirectionalLightColor;
  vec3 finalColor = lighting + specular + emissiveAo.rgb;

  outColor = vec4(finalColor, 1.0);
}
`;
