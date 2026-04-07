export const DEFERRED_LIGHTING_FRAGMENT_SHADER = `#version 300 es
precision highp float;

#define MAX_SPOT_LIGHTS 8
#define MAX_POINT_LIGHTS 4

in vec2 vUv;

uniform sampler2D uAlbedoMetallic;
uniform sampler2D uNormalRoughness;
uniform sampler2D uEmissiveAo;
uniform sampler2D uWorldPosition;
uniform sampler2D uDirectionalShadowMap;
uniform sampler2D uPointSpotShadowAtlas;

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

uniform int uSpotLightCount;
uniform vec4 uSpotLightPositionRange[MAX_SPOT_LIGHTS];
uniform vec4 uSpotLightDirectionOuterCos[MAX_SPOT_LIGHTS];
uniform vec4 uSpotLightColorIntensity[MAX_SPOT_LIGHTS];
uniform float uSpotLightInnerCos[MAX_SPOT_LIGHTS];
uniform float uSpotLightShadowEnabled[MAX_SPOT_LIGHTS];
uniform mat4 uSpotLightShadowMatrix[MAX_SPOT_LIGHTS];
uniform vec4 uSpotLightShadowRect[MAX_SPOT_LIGHTS];

uniform int uPointLightCount;
uniform vec4 uPointLightPositionRange[MAX_POINT_LIGHTS];
uniform vec4 uPointLightColorIntensity[MAX_POINT_LIGHTS];
uniform float uPointLightShadowEnabled[MAX_POINT_LIGHTS];
uniform mat4 uPointLightShadowMatrix[MAX_POINT_LIGHTS * 6];
uniform vec4 uPointLightShadowRect[MAX_POINT_LIGHTS * 6];
uniform vec2 uPointSpotShadowTexelSize;

out vec4 outColor;

float sampleShadowPcf(sampler2D shadowMap, vec2 uv, float receiverDepth, vec2 texelSize, float radius) {
  float shadowed = 0.0;
  float weight = 0.0;
  for (int y = -2; y <= 2; y += 1) {
    for (int x = -2; x <= 2; x += 1) {
      if (abs(float(x)) > radius || abs(float(y)) > radius) {
        continue;
      }
      vec2 offset = vec2(float(x), float(y)) * texelSize;
      float sampleDepth = texture(shadowMap, uv + offset).r;
      shadowed += receiverDepth > sampleDepth ? 1.0 : 0.0;
      weight += 1.0;
    }
  }
  return weight > 0.0 ? shadowed / weight : 0.0;
}

int selectPointFace(vec3 dir) {
  vec3 ad = abs(dir);
  if (ad.x >= ad.y && ad.x >= ad.z) {
    return dir.x >= 0.0 ? 0 : 1;
  }
  if (ad.y >= ad.x && ad.y >= ad.z) {
    return dir.y >= 0.0 ? 2 : 3;
  }
  return dir.z >= 0.0 ? 4 : 5;
}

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

  for (int i = 0; i < MAX_SPOT_LIGHTS; i += 1) {
    if (i >= uSpotLightCount) {
      break;
    }
    vec3 lightPos = uSpotLightPositionRange[i].xyz;
    float lightRange = max(0.001, uSpotLightPositionRange[i].w);
    vec3 toLight = lightPos - worldPos;
    float distanceToLight = length(toLight);
    if (distanceToLight > lightRange) {
      continue;
    }
    vec3 lightDir = toLight / max(distanceToLight, 0.00001);
    float atten = clamp(1.0 - distanceToLight / lightRange, 0.0, 1.0);
    atten *= atten;

    vec3 spotDir = normalize(uSpotLightDirectionOuterCos[i].xyz);
    float outerCos = uSpotLightDirectionOuterCos[i].w;
    float innerCos = uSpotLightInnerCos[i];
    float coneCos = dot(-lightDir, spotDir);
    float coneAtten = clamp((coneCos - outerCos) / max(0.0001, innerCos - outerCos), 0.0, 1.0);
    if (coneAtten <= 0.0001) {
      continue;
    }

    float ndlSpot = max(dot(normal, lightDir), 0.0);
    if (ndlSpot <= 0.0001) {
      continue;
    }

    float spotShadowFactor = 1.0;
    if (uSpotLightShadowEnabled[i] > 0.5) {
      vec4 clip = uSpotLightShadowMatrix[i] * vec4(worldPos, 1.0);
      vec3 ndc = clip.xyz / max(clip.w, 0.00001);
      vec2 uvLocal = ndc.xy * 0.5 + 0.5;
      vec4 rect = uSpotLightShadowRect[i];
      vec2 uv = uvLocal * rect.xy + rect.zw;
      bool inBounds = uvLocal.x >= 0.0 && uvLocal.x <= 1.0 && uvLocal.y >= 0.0 && uvLocal.y <= 1.0;
      if (inBounds) {
        float receiverDepth = ndc.z - uShadowBias;
        float shadowed = sampleShadowPcf(uPointSpotShadowAtlas, uv, receiverDepth, uPointSpotShadowTexelSize, clamp(uPcfRadius, 0.0, 2.0));
        spotShadowFactor = mix(1.0, 1.0 - shadowed, clamp(uShadowStrength, 0.0, 1.0));
      }
    }

    vec3 color = uSpotLightColorIntensity[i].rgb;
    float intensity = uSpotLightColorIntensity[i].a;
    lighting += diffuse * ndlSpot * atten * coneAtten * intensity * spotShadowFactor * color;
  }

  for (int i = 0; i < MAX_POINT_LIGHTS; i += 1) {
    if (i >= uPointLightCount) {
      break;
    }
    vec3 lightPos = uPointLightPositionRange[i].xyz;
    float lightRange = max(0.001, uPointLightPositionRange[i].w);
    vec3 toLight = lightPos - worldPos;
    float distanceToLight = length(toLight);
    if (distanceToLight > lightRange) {
      continue;
    }
    vec3 lightDir = toLight / max(distanceToLight, 0.00001);
    float ndlPoint = max(dot(normal, lightDir), 0.0);
    if (ndlPoint <= 0.0001) {
      continue;
    }
    float atten = clamp(1.0 - distanceToLight / lightRange, 0.0, 1.0);
    atten *= atten;

    float pointShadowFactor = 1.0;
    if (uPointLightShadowEnabled[i] > 0.5) {
      int face = selectPointFace(worldPos - lightPos);
      int matrixIndex = i * 6 + face;
      vec4 clip = uPointLightShadowMatrix[matrixIndex] * vec4(worldPos, 1.0);
      vec3 ndc = clip.xyz / max(clip.w, 0.00001);
      vec2 uvLocal = ndc.xy * 0.5 + 0.5;
      vec4 rect = uPointLightShadowRect[matrixIndex];
      vec2 uv = uvLocal * rect.xy + rect.zw;
      bool inBounds = uvLocal.x >= 0.0 && uvLocal.x <= 1.0 && uvLocal.y >= 0.0 && uvLocal.y <= 1.0;
      if (inBounds) {
        float receiverDepth = ndc.z - uShadowBias;
        float shadowed = sampleShadowPcf(uPointSpotShadowAtlas, uv, receiverDepth, uPointSpotShadowTexelSize, clamp(uPcfRadius, 0.0, 2.0));
        pointShadowFactor = mix(1.0, 1.0 - shadowed, clamp(uShadowStrength, 0.0, 1.0));
      }
    }

    vec3 color = uPointLightColorIntensity[i].rgb;
    float intensity = uPointLightColorIntensity[i].a;
    lighting += diffuse * ndlPoint * atten * intensity * pointShadowFactor * color;
  }
  vec3 finalColor = lighting + specular + emissiveAo.rgb;

  outColor = vec4(finalColor, 1.0);
}
`;
