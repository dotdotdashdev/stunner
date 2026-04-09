import type { Camera } from '../../../camera/Camera';
import type { RendererConfig } from '../../config/RendererConfig';
import type { RenderScene } from '../../mesh/SceneTypes';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { REFLECTIONS_FRAGMENT_SHADER } from '../shaders/reflections.frag.glsl';

type ReflectionsUniforms = {
  source: WebGLUniformLocation;
  albedoMetallic: WebGLUniformLocation;
  normalRoughness: WebGLUniformLocation;
  worldPosition: WebGLUniformLocation;
  depth: WebGLUniformLocation;
  cameraPosition: WebGLUniformLocation;
  cameraRight: WebGLUniformLocation;
  cameraUp: WebGLUniformLocation;
  cameraForward: WebGLUniformLocation;
  cameraTanHalfFov: WebGLUniformLocation;
  cameraAspect: WebGLUniformLocation;
  reflectionProbeCount: WebGLUniformLocation;
  reflectionProbePositionRadius: WebGLUniformLocation;
  reflectionProbeTintStrength: WebGLUniformLocation;
  probeReflectionStrength: WebGLUniformLocation;
  planarReflectionCount: WebGLUniformLocation;
  planarReflectionNormalOffset: WebGLUniformLocation;
  planarReflectionFadeRange: WebGLUniformLocation;
  planarReflectionStrength: WebGLUniformLocation;
  planarReflectionsStrength: WebGLUniformLocation;
  reflectionEdgeFadeStart: WebGLUniformLocation;
  reflectionEdgeFadeEnd: WebGLUniformLocation;
};

const MAX_REFLECTION_PROBES = 4;
const MAX_PLANAR_REFLECTIONS = 2;

const normalize = (value: [number, number, number]): [number, number, number] => {
  const length = Math.hypot(value[0], value[1], value[2]);
  if (length <= 0.000001) {
    return [0, 1, 0];
  }
  return [value[0] / length, value[1] / length, value[2] / length];
};

export class ReflectionsPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: ReflectionsUniforms;
  private framebuffer: WebGLFramebuffer | null = null;
  private texture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, REFLECTIONS_FRAGMENT_SHADER);
    this.uniforms = {
      source: getUniformLocation(gl, this.program, 'uSource'),
      albedoMetallic: getUniformLocation(gl, this.program, 'uAlbedoMetallic'),
      normalRoughness: getUniformLocation(gl, this.program, 'uNormalRoughness'),
      worldPosition: getUniformLocation(gl, this.program, 'uWorldPosition'),
      depth: getUniformLocation(gl, this.program, 'uDepth'),
      cameraPosition: getUniformLocation(gl, this.program, 'uCameraPosition'),
      cameraRight: getUniformLocation(gl, this.program, 'uCameraRight'),
      cameraUp: getUniformLocation(gl, this.program, 'uCameraUp'),
      cameraForward: getUniformLocation(gl, this.program, 'uCameraForward'),
      cameraTanHalfFov: getUniformLocation(gl, this.program, 'uCameraTanHalfFov'),
      cameraAspect: getUniformLocation(gl, this.program, 'uCameraAspect'),
      reflectionProbeCount: getUniformLocation(gl, this.program, 'uReflectionProbeCount'),
      reflectionProbePositionRadius: getUniformLocation(gl, this.program, 'uReflectionProbePositionRadius[0]'),
      reflectionProbeTintStrength: getUniformLocation(gl, this.program, 'uReflectionProbeTintStrength[0]'),
      probeReflectionStrength: getUniformLocation(gl, this.program, 'uProbeReflectionStrength'),
      planarReflectionCount: getUniformLocation(gl, this.program, 'uPlanarReflectionCount'),
      planarReflectionNormalOffset: getUniformLocation(gl, this.program, 'uPlanarReflectionNormalOffset[0]'),
      planarReflectionFadeRange: getUniformLocation(gl, this.program, 'uPlanarReflectionFadeRange[0]'),
      planarReflectionStrength: getUniformLocation(gl, this.program, 'uPlanarReflectionStrength[0]'),
      planarReflectionsStrength: getUniformLocation(gl, this.program, 'uPlanarReflectionsStrength'),
      reflectionEdgeFadeStart: getUniformLocation(gl, this.program, 'uReflectionEdgeFadeStart'),
      reflectionEdgeFadeEnd: getUniformLocation(gl, this.program, 'uReflectionEdgeFadeEnd'),
    };
  }

  resize(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.width === nextWidth && this.height === nextHeight && this.framebuffer) {
      return;
    }

    this.width = nextWidth;
    this.height = nextHeight;
    this.recreateResources();
  }

  render(
    scene: RenderScene,
    config: RendererConfig,
    camera: Camera,
    sourceTexture: WebGLTexture,
    albedoMetallicTexture: WebGLTexture,
    normalRoughnessTexture: WebGLTexture,
    worldPositionTexture: WebGLTexture,
    depthTexture: WebGLTexture,
  ): void {
    if (!this.framebuffer || !this.texture) {
      return;
    }

    const probes = scene.reflectionProbes ?? [];
    const planes = scene.planarReflections ?? [];

    const gl = this.gl;

    const probePositionRadiusData = new Float32Array(MAX_REFLECTION_PROBES * 4);
    const probeTintStrengthData = new Float32Array(MAX_REFLECTION_PROBES * 4);
    const probeCount = Math.min(MAX_REFLECTION_PROBES, probes.length);
    for (let i = 0; i < probeCount; i += 1) {
      const probe = probes[i];
      const probeOffset = i * 4;
      probePositionRadiusData[probeOffset + 0] = probe.position[0];
      probePositionRadiusData[probeOffset + 1] = probe.position[1];
      probePositionRadiusData[probeOffset + 2] = probe.position[2];
      probePositionRadiusData[probeOffset + 3] = Math.max(0.001, probe.radius);

      const tint = probe.tint ?? [1, 1, 1];
      probeTintStrengthData[probeOffset + 0] = tint[0];
      probeTintStrengthData[probeOffset + 1] = tint[1];
      probeTintStrengthData[probeOffset + 2] = tint[2];
      probeTintStrengthData[probeOffset + 3] = Math.max(0, probe.strength ?? 0.45);
    }

    const planeNormalOffsetData = new Float32Array(MAX_PLANAR_REFLECTIONS * 4);
    const planeFadeRangeData = new Float32Array(MAX_PLANAR_REFLECTIONS * 2);
    const planeStrengthData = new Float32Array(MAX_PLANAR_REFLECTIONS);
    const planeCount = Math.min(MAX_PLANAR_REFLECTIONS, planes.length);
    for (let i = 0; i < planeCount; i += 1) {
      const plane = planes[i];
      const normal = normalize(plane.normal);
      const planeOffset = i * 4;
      const fadeOffset = i * 2;
      planeNormalOffsetData[planeOffset + 0] = normal[0];
      planeNormalOffsetData[planeOffset + 1] = normal[1];
      planeNormalOffsetData[planeOffset + 2] = normal[2];
      planeNormalOffsetData[planeOffset + 3] = plane.offset;

      planeFadeRangeData[fadeOffset + 0] = Math.max(0, plane.fadeStart ?? 0.15);
      planeFadeRangeData[fadeOffset + 1] = Math.max(0, plane.fadeEnd ?? 3.0);
      planeStrengthData[i] = Math.max(0, plane.strength ?? 0.6);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(this.uniforms.source, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, albedoMetallicTexture);
    gl.uniform1i(this.uniforms.albedoMetallic, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, normalRoughnessTexture);
    gl.uniform1i(this.uniforms.normalRoughness, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, worldPositionTexture);
    gl.uniform1i(this.uniforms.worldPosition, 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.uniform1i(this.uniforms.depth, 4);

    const cameraPosition = camera.getLocation();
    const cameraRight = camera.rightDir();
    const cameraUp = camera.upDir();
    const cameraForward = camera.forwardDir();

    gl.uniform3f(this.uniforms.cameraPosition, cameraPosition[0], cameraPosition[1], cameraPosition[2]);
    gl.uniform3f(this.uniforms.cameraRight, cameraRight[0], cameraRight[1], cameraRight[2]);
    gl.uniform3f(this.uniforms.cameraUp, cameraUp[0], cameraUp[1], cameraUp[2]);
    gl.uniform3f(this.uniforms.cameraForward, cameraForward[0], cameraForward[1], cameraForward[2]);
    gl.uniform1f(this.uniforms.cameraTanHalfFov, Math.tan(camera.getFovYRadians() * 0.5));
    gl.uniform1f(this.uniforms.cameraAspect, camera.getAspectRatio());

    gl.uniform1i(this.uniforms.reflectionProbeCount, probeCount);
    gl.uniform4fv(this.uniforms.reflectionProbePositionRadius, probePositionRadiusData);
    gl.uniform4fv(this.uniforms.reflectionProbeTintStrength, probeTintStrengthData);
    gl.uniform1f(this.uniforms.probeReflectionStrength, Math.max(0, config.reflections.probe.strength));

    gl.uniform1i(this.uniforms.planarReflectionCount, planeCount);
    gl.uniform4fv(this.uniforms.planarReflectionNormalOffset, planeNormalOffsetData);
    gl.uniform2fv(this.uniforms.planarReflectionFadeRange, planeFadeRangeData);
    gl.uniform1fv(this.uniforms.planarReflectionStrength, planeStrengthData);
    gl.uniform1f(this.uniforms.planarReflectionsStrength, Math.max(0, config.reflections.planar.strength));

    const edgeFadeStart = Math.min(0.999, Math.max(0, config.reflections.edgeFadeStart));
    const edgeFadeEnd = Math.min(1, Math.max(edgeFadeStart + 0.001, config.reflections.edgeFadeEnd));
    gl.uniform1f(this.uniforms.reflectionEdgeFadeStart, edgeFadeStart);
    gl.uniform1f(this.uniforms.reflectionEdgeFadeEnd, edgeFadeEnd);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  getCompositedTexture(): WebGLTexture | null {
    return this.texture;
  }

  dispose(): void {
    if (this.framebuffer) {
      this.gl.deleteFramebuffer(this.framebuffer);
      this.framebuffer = null;
    }
    if (this.texture) {
      this.gl.deleteTexture(this.texture);
      this.texture = null;
    }
    this.gl.deleteProgram(this.program);
  }

  private recreateResources(): void {
    const gl = this.gl;
    if (this.framebuffer) {
      gl.deleteFramebuffer(this.framebuffer);
      this.framebuffer = null;
    }
    if (this.texture) {
      gl.deleteTexture(this.texture);
      this.texture = null;
    }

    const framebuffer = gl.createFramebuffer();
    const texture = gl.createTexture();
    if (!framebuffer || !texture) {
      throw new Error('Failed to allocate WebGL2 reflections resources.');
    }
    this.framebuffer = framebuffer;
    this.texture = texture;

    const usesFloatColor = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const internalFormat = usesFloatColor ? gl.RGBA16F : gl.RGBA8;
    const type = usesFloatColor ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, this.width, this.height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Reflections framebuffer incomplete (status ${status}).`);
    }
  }
}
