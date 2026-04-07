export const DEFERRED_LIGHTING_FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uAlbedoMetallic;
uniform sampler2D uNormalRoughness;
uniform sampler2D uEmissiveAo;
uniform sampler2D uWorldPosition;
uniform sampler2D uDirectionalShadowMap;

uniform vec3 uDirectionalLightDirection;
uniform vec3 uDirectionalLightColor;
uniform float uDirectionalLightIntensity;
uniform float uAmbientStrength;
uniform mat4 uDirectionalShadowMatrix0;
uniform mat4 uDirectionalShadowMatrix1;
uniform mat4 uDirectionalShadowMatrix2;
uniform mat4 uDirectionalShadowMatrix3;
uniform vec4 uDirectionalCascadeFar;
uniform float uDirectionalCascadeCount;
uniform vec2 uDirectionalShadowTexelSize;
uniform vec3 uCameraPosition;
uniform float uDirectionalShadowEnabled;
uniform float uShadowBias;
uniform float uShadowStrength;
uniform float uPcfRadius;

out vec4 outColor;

void main() {
  vec4 albedoMetallic = texture(uAlbedoMetallic, vUv);
  vec4 normalRoughness = texture(uNormalRoughness, vUv);
  vec4 emissiveAo = texture(uEmissiveAo, vUv);
  vec3 worldPos = texture(uWorldPosition, vUv).xyz;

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

  float shadowFactor = 1.0;
  if (uDirectionalShadowEnabled > 0.5 && ndl > 0.0001) {
    float cascadeCount = max(1.0, uDirectionalCascadeCount);
    float viewDistance = distance(worldPos, uCameraPosition);
    int cascadeIndex = 0;
    if (viewDistance > uDirectionalCascadeFar.x && cascadeCount > 1.5) {
      cascadeIndex = 1;
    }
    if (viewDistance > uDirectionalCascadeFar.y && cascadeCount > 2.5) {
      cascadeIndex = 2;
    }
    if (viewDistance > uDirectionalCascadeFar.z && cascadeCount > 3.5) {
      cascadeIndex = 3;
    }

    vec4 shadowClip = uDirectionalShadowMatrix0 * vec4(worldPos, 1.0);
    if (cascadeIndex == 1) {
      shadowClip = uDirectionalShadowMatrix1 * vec4(worldPos, 1.0);
    } else if (cascadeIndex == 2) {
      shadowClip = uDirectionalShadowMatrix2 * vec4(worldPos, 1.0);
    } else if (cascadeIndex == 3) {
      shadowClip = uDirectionalShadowMatrix3 * vec4(worldPos, 1.0);
    }

    vec3 shadowNdc = shadowClip.xyz / max(shadowClip.w, 0.00001);
    vec2 shadowUv = shadowNdc.xy * 0.5 + 0.5;
    shadowUv.y = (float(cascadeIndex) + shadowUv.y) / cascadeCount;
    bool inBounds = shadowUv.x >= 0.0 && shadowUv.x <= 1.0 && shadowUv.y >= 0.0 && shadowUv.y <= 1.0;
    if (inBounds) {
      float receiverDepth = shadowNdc.z - uShadowBias;
      float radius = clamp(uPcfRadius, 0.0, 2.0);
      float shadowed = 0.0;
      float weight = 0.0;
      for (int y = -2; y <= 2; y += 1) {
        for (int x = -2; x <= 2; x += 1) {
          if (abs(float(x)) > radius || abs(float(y)) > radius) {
            continue;
          }
          vec2 offset = vec2(float(x), float(y)) * uDirectionalShadowTexelSize;
          float sampleDepth = texture(uDirectionalShadowMap, shadowUv + offset).r;
          shadowed += receiverDepth > sampleDepth ? 1.0 : 0.0;
          weight += 1.0;
        }
      }
      shadowed = weight > 0.0 ? shadowed / weight : 0.0;
      shadowFactor = mix(1.0, 1.0 - shadowed, clamp(uShadowStrength, 0.0, 1.0));
    }
  }

  vec3 lighting = diffuse * (uAmbientStrength + ndl * uDirectionalLightIntensity * shadowFactor) * uDirectionalLightColor;
  vec3 finalColor = lighting + specular + emissiveAo.rgb;

  outColor = vec4(finalColor, 1.0);
}
`;
