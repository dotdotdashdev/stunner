export const DEFERRED_LIGHTING_FRAGMENT_SHADER = `#version 300 es
precision highp float;

#define MAX_CLUSTER_LIGHTS_PER_PIXEL 128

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
uniform float uFillLightStrength;
uniform float uEnvironmentSpecularStrength;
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
uniform float uShadowMinVisibility;
uniform float uPcfRadius;

uniform vec2 uPointSpotShadowTexelSize;
uniform sampler2D uClusterRecords;
uniform ivec2 uClusterRecordsSize;
uniform sampler2D uClusterLightIndices;
uniform ivec2 uClusterLightIndicesSize;
uniform vec4 uClusterGrid;
uniform vec4 uClusterDepth;
uniform int uClusterMaxLightsPerPixel;
uniform mat4 uCameraViewMatrix;
uniform int uClusteredLightCount;
uniform sampler2D uLightPositionRange;
uniform sampler2D uLightColorType;
uniform sampler2D uLightDirectionOuterCos;
uniform sampler2D uLightExtra;
uniform ivec2 uLightTextureSize;
uniform sampler2D uShadowMatrixTexture;
uniform ivec2 uShadowMatrixTextureSize;
uniform sampler2D uShadowRectTexture;
uniform ivec2 uShadowRectTextureSize;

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

ivec2 linearToCoord(int index, ivec2 size) {
  int x = index % size.x;
  int y = index / size.x;
  return ivec2(x, y);
}

float fetchLinearR(sampler2D textureRef, int index, ivec2 size) {
  return texelFetch(textureRef, linearToCoord(index, size), 0).r;
}

vec2 fetchLinearRG(sampler2D textureRef, int index, ivec2 size) {
  return texelFetch(textureRef, linearToCoord(index, size), 0).rg;
}

vec4 fetchLinearRGBA(sampler2D textureRef, int index, ivec2 size) {
  return texelFetch(textureRef, linearToCoord(index, size), 0);
}

mat4 fetchShadowMatrix(int matrixIndex) {
  int texelBase = matrixIndex * 4;
  vec4 c0 = fetchLinearRGBA(uShadowMatrixTexture, texelBase + 0, uShadowMatrixTextureSize);
  vec4 c1 = fetchLinearRGBA(uShadowMatrixTexture, texelBase + 1, uShadowMatrixTextureSize);
  vec4 c2 = fetchLinearRGBA(uShadowMatrixTexture, texelBase + 2, uShadowMatrixTextureSize);
  vec4 c3 = fetchLinearRGBA(uShadowMatrixTexture, texelBase + 3, uShadowMatrixTextureSize);
  return mat4(c0, c1, c2, c3);
}

int depthToSlice(float viewDepth, float nearPlane, float farPlane, int sliceCount) {
  float clampedNear = max(nearPlane, 0.0001);
  float clampedFar = max(farPlane, clampedNear + 0.0001);
  float depth = clamp(viewDepth, clampedNear, clampedFar);
  float linearNormalized = (depth - clampedNear) / (clampedFar - clampedNear);
  float logNear = log(clampedNear);
  float logFar = log(clampedFar);
  float logNormalized = (log(depth) - logNear) / max(logFar - logNear, 0.00001);
  float hybrid = linearNormalized * 0.25 + logNormalized * 0.75;
  return int(clamp(floor(hybrid * float(sliceCount)), 0.0, float(sliceCount - 1)));
}

void main() {
  vec4 albedoMetallic = texture(uAlbedoMetallic, vUv);
  vec4 normalRoughness = texture(uNormalRoughness, vUv);
  vec4 emissiveAo = texture(uEmissiveAo, vUv);
  vec4 worldPositionSample = texture(uWorldPosition, vUv);
  vec3 worldPos = worldPositionSample.xyz;
  float transparentMask = clamp(worldPositionSample.a, 0.0, 1.0);

  vec3 albedo = albedoMetallic.rgb;
  float metallic = clamp(albedoMetallic.a, 0.0, 1.0);
  vec3 normal = normalize(normalRoughness.rgb * 2.0 - 1.0);
  float roughness = clamp(normalRoughness.a, 0.04, 1.0);

  vec3 lightDirection = normalize(-uDirectionalLightDirection);
  vec3 viewDirection = normalize(uCameraPosition - worldPos);
  float ndl = max(dot(normal, lightDirection), 0.0);
  float ndv = max(dot(normal, viewDirection), 0.0);
  vec3 halfVector = normalize(lightDirection + viewDirection);
  float ndh = max(dot(normal, halfVector), 0.0);
  float fillNdl = max(dot(normal, -lightDirection), 0.0);

  vec3 diffuse = albedo * (1.0 - metallic);
  vec3 f0 = mix(vec3(0.04), albedo, metallic);
  vec3 specularTint = mix(vec3(1.0), f0, metallic);
  float transmissionLightingSuppression = mix(1.0, 0.22, transparentMask);
  float transmissionSpecularSuppression = mix(1.0, 0.38, transparentMask);
  diffuse *= transmissionLightingSuppression;
  float specPower = mix(16.0, 192.0, 1.0 - roughness);
  float specFactor = pow(ndh, specPower) * ndl * mix(0.04, 1.0, metallic);
  vec3 specular = specFactor * uDirectionalLightColor * specularTint * transmissionSpecularSuppression;
  vec3 fillDiffuse = diffuse * fillNdl * clamp(uFillLightStrength, 0.0, 2.0) * 0.5 * uDirectionalLightColor;

  float fresnel = pow(1.0 - ndv, 5.0);
  float envSpecStrength = clamp(uEnvironmentSpecularStrength, 0.0, 2.0);
  float envSpecBase = mix(0.08, 0.9, metallic) * mix(0.2, 1.0, 1.0 - roughness);
  float envSpecAngular = 0.35 + 0.65 * fresnel;
  vec3 envSpecColor = mix(vec3(0.06, 0.08, 0.1), uDirectionalLightColor, 0.6);
  vec3 envSpecular = envSpecColor * envSpecBase * envSpecAngular * envSpecStrength * 1.8 * specularTint * transmissionSpecularSuppression;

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
      // Shadow matrices are authored in 0..1 clip depth while GL depth textures store (ndc * 0.5 + 0.5).
      float receiverDepth = shadowNdc.z * 0.5 + 0.5 - uShadowBias;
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
      shadowFactor = max(clamp(uShadowMinVisibility, 0.0, 1.0), shadowFactor);
    }
  }

  vec3 lighting =
    diffuse * uAmbientStrength * uDirectionalLightColor +
    diffuse * (ndl * uDirectionalLightIntensity * shadowFactor) * uDirectionalLightColor +
    fillDiffuse +
    specular * shadowFactor +
    envSpecular;

  int clustersX = int(max(1.0, uClusterGrid.x));
  int clustersY = int(max(1.0, uClusterGrid.y));
  int clustersZ = int(max(1.0, uClusterGrid.z));
  float tileSizeX = max(1.0, uClusterDepth.z);
  float tileSizeY = max(1.0, uClusterDepth.w);
  int clusterX = int(clamp(floor(gl_FragCoord.x / tileSizeX), 0.0, float(clustersX - 1)));
  int clusterY = int(clamp(floor(gl_FragCoord.y / tileSizeY), 0.0, float(clustersY - 1)));
  vec3 viewPos = (uCameraViewMatrix * vec4(worldPos, 1.0)).xyz;
  int clusterZ = depthToSlice(-viewPos.z, uClusterDepth.x, uClusterDepth.y, clustersZ);
  int clusterIndex = clusterX + clusterY * clustersX + clusterZ * clustersX * clustersY;
  vec2 clusterRecord = fetchLinearRG(uClusterRecords, clusterIndex, uClusterRecordsSize);
  int listOffset = int(clusterRecord.x + 0.5);
  int listCount = int(clusterRecord.y + 0.5);
  int maxPerPixel = min(uClusterMaxLightsPerPixel, MAX_CLUSTER_LIGHTS_PER_PIXEL);
  int lightLoopCount = min(listCount, maxPerPixel);

  for (int i = 0; i < MAX_CLUSTER_LIGHTS_PER_PIXEL; i += 1) {
    if (i >= lightLoopCount) {
      break;
    }
    int lightIndex = int(fetchLinearR(uClusterLightIndices, listOffset + i, uClusterLightIndicesSize) + 0.5);
    if (lightIndex < 0 || lightIndex >= uClusteredLightCount) {
      continue;
    }

    vec4 posRange = fetchLinearRGBA(uLightPositionRange, lightIndex, uLightTextureSize);
    vec4 colorType = fetchLinearRGBA(uLightColorType, lightIndex, uLightTextureSize);
    vec4 dirOuter = fetchLinearRGBA(uLightDirectionOuterCos, lightIndex, uLightTextureSize);
    vec4 extra = fetchLinearRGBA(uLightExtra, lightIndex, uLightTextureSize);

    vec3 lightPos = posRange.xyz;
    float lightRange = max(0.001, posRange.w);
    vec3 toLight = lightPos - worldPos;
    float distanceToLight = length(toLight);
    if (distanceToLight > lightRange) {
      continue;
    }
    vec3 localLightDir = toLight / max(distanceToLight, 0.00001);
    float ndlLocal = max(dot(normal, localLightDir), 0.0);
    if (ndlLocal <= 0.0001) {
      continue;
    }

    float attenuation = clamp(1.0 - distanceToLight / lightRange, 0.0, 1.0);
    attenuation *= attenuation;
    float isSpot = colorType.a;
    if (isSpot > 0.5) {
      vec3 spotDir = normalize(dirOuter.xyz);
      float outerCos = dirOuter.w;
      float innerCos = extra.x;
      float coneCos = dot(-localLightDir, spotDir);
      float coneAtten = clamp((coneCos - outerCos) / max(0.0001, innerCos - outerCos), 0.0, 1.0);
      if (coneAtten <= 0.0001) {
        continue;
      }
      attenuation *= coneAtten;
    }

    float localShadowFactor = 1.0;
    if (extra.z > 0.5 && extra.w >= 0.0) {
      int shadowBaseIndex = int(extra.w + 0.5);
      int matrixIndex = shadowBaseIndex;
      if (isSpot <= 0.5) {
        int face = selectPointFace(worldPos - lightPos);
        matrixIndex = shadowBaseIndex + face;
      }
      mat4 shadowMatrix = fetchShadowMatrix(matrixIndex);
      vec4 clip = shadowMatrix * vec4(worldPos, 1.0);
      vec3 ndc = clip.xyz / max(clip.w, 0.00001);
      vec2 uvLocal = ndc.xy * 0.5 + 0.5;
      vec4 rect = fetchLinearRGBA(uShadowRectTexture, matrixIndex, uShadowRectTextureSize);
      vec2 uv = uvLocal * rect.xy + rect.zw;
      bool inBounds = uvLocal.x >= 0.0 && uvLocal.x <= 1.0 && uvLocal.y >= 0.0 && uvLocal.y <= 1.0;
      if (inBounds) {
        float receiverDepth = ndc.z * 0.5 + 0.5 - uShadowBias;
        float shadowed = sampleShadowPcf(
          uPointSpotShadowAtlas,
          uv,
          receiverDepth,
          uPointSpotShadowTexelSize,
          clamp(uPcfRadius, 0.0, 2.0)
        );
        localShadowFactor = mix(1.0, 1.0 - shadowed, clamp(uShadowStrength, 0.0, 1.0));
        localShadowFactor = max(clamp(uShadowMinVisibility, 0.0, 1.0), localShadowFactor);
      }
    }

    vec3 localColor = colorType.rgb;
    float localIntensity = extra.y;
    lighting += diffuse * ndlLocal * attenuation * localIntensity * localShadowFactor * localColor;
  }
  vec3 finalColor = lighting + emissiveAo.rgb;

  outColor = vec4(finalColor, 1.0);
}
`;
