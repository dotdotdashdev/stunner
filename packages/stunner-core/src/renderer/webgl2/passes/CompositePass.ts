import type { Camera } from '../../../camera/Camera';
import type { RendererConfig, Tonemapper } from '../../config/RendererConfig';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { COMPOSITE_FRAGMENT_SHADER } from '../shaders/composite.frag.glsl';

type CompositeUniforms = {
  source: WebGLUniformLocation;
  worldPosition: WebGLUniformLocation;
  depth: WebGLUniformLocation;
  nearFar: WebGLUniformLocation;
  cameraRight: WebGLUniformLocation;
  cameraUp: WebGLUniformLocation;
  cameraForward: WebGLUniformLocation;
  cameraTanHalfFov: WebGLUniformLocation;
  cameraAspect: WebGLUniformLocation;
  fogEnabled: WebGLUniformLocation;
  fogColor: WebGLUniformLocation;
  fogStartDistance: WebGLUniformLocation;
  fogEndDistance: WebGLUniformLocation;
  fogDensity: WebGLUniformLocation;
  fogHeightFalloff: WebGLUniformLocation;
  horizonBlendStart: WebGLUniformLocation;
  horizonBlendEnd: WebGLUniformLocation;
  horizonFogInfluence: WebGLUniformLocation;
  groundLift: WebGLUniformLocation;
  skyColorAbove: WebGLUniformLocation;
  skyColorBelow: WebGLUniformLocation;
  horizonFogColor: WebGLUniformLocation;
  keyLightEnabled: WebGLUniformLocation;
  keyLightSourceVisible: WebGLUniformLocation;
  keyLightSourceEmissive: WebGLUniformLocation;
  keyLightUv: WebGLUniformLocation;
  keyLightSourceRadius: WebGLUniformLocation;
  keyLightSourceEdgeSoftness: WebGLUniformLocation;
  keyLightIntensity: WebGLUniformLocation;
  keyLightColor: WebGLUniformLocation;
  colorGradingEnabled: WebGLUniformLocation;
  tonemapper: WebGLUniformLocation;
  exposure: WebGLUniformLocation;
  contrast: WebGLUniformLocation;
  saturation: WebGLUniformLocation;
  temperature: WebGLUniformLocation;
  tint: WebGLUniformLocation;
};

const tonemapperToIndex = (tonemapper: Tonemapper): number => {
  if (tonemapper === 'filmic') {
    return 1;
  }
  if (tonemapper === 'reinhard') {
    return 2;
  }
  return 0;
};

export class CompositePass {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: CompositeUniforms;
  private framebuffer: WebGLFramebuffer | null = null;
  private texture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, COMPOSITE_FRAGMENT_SHADER);
    this.uniforms = {
      source: getUniformLocation(gl, this.program, 'uSource'),
      worldPosition: getUniformLocation(gl, this.program, 'uWorldPosition'),
      depth: getUniformLocation(gl, this.program, 'uDepth'),
      nearFar: getUniformLocation(gl, this.program, 'uNearFar'),
      cameraRight: getUniformLocation(gl, this.program, 'uCameraRight'),
      cameraUp: getUniformLocation(gl, this.program, 'uCameraUp'),
      cameraForward: getUniformLocation(gl, this.program, 'uCameraForward'),
      cameraTanHalfFov: getUniformLocation(gl, this.program, 'uCameraTanHalfFov'),
      cameraAspect: getUniformLocation(gl, this.program, 'uCameraAspect'),
      fogEnabled: getUniformLocation(gl, this.program, 'uFogEnabled'),
      fogColor: getUniformLocation(gl, this.program, 'uFogColor'),
      fogStartDistance: getUniformLocation(gl, this.program, 'uFogStartDistance'),
      fogEndDistance: getUniformLocation(gl, this.program, 'uFogEndDistance'),
      fogDensity: getUniformLocation(gl, this.program, 'uFogDensity'),
      fogHeightFalloff: getUniformLocation(gl, this.program, 'uFogHeightFalloff'),
      horizonBlendStart: getUniformLocation(gl, this.program, 'uHorizonBlendStart'),
      horizonBlendEnd: getUniformLocation(gl, this.program, 'uHorizonBlendEnd'),
      horizonFogInfluence: getUniformLocation(gl, this.program, 'uHorizonFogInfluence'),
      groundLift: getUniformLocation(gl, this.program, 'uGroundLift'),
      skyColorAbove: getUniformLocation(gl, this.program, 'uSkyColorAbove'),
      skyColorBelow: getUniformLocation(gl, this.program, 'uSkyColorBelow'),
      horizonFogColor: getUniformLocation(gl, this.program, 'uHorizonFogColor'),
      keyLightEnabled: getUniformLocation(gl, this.program, 'uKeyLightEnabled'),
      keyLightSourceVisible: getUniformLocation(gl, this.program, 'uKeyLightSourceVisible'),
      keyLightSourceEmissive: getUniformLocation(gl, this.program, 'uKeyLightSourceEmissive'),
      keyLightUv: getUniformLocation(gl, this.program, 'uKeyLightUv'),
      keyLightSourceRadius: getUniformLocation(gl, this.program, 'uKeyLightSourceRadius'),
      keyLightSourceEdgeSoftness: getUniformLocation(gl, this.program, 'uKeyLightSourceEdgeSoftness'),
      keyLightIntensity: getUniformLocation(gl, this.program, 'uKeyLightIntensity'),
      keyLightColor: getUniformLocation(gl, this.program, 'uKeyLightColor'),
      colorGradingEnabled: getUniformLocation(gl, this.program, 'uColorGradingEnabled'),
      tonemapper: getUniformLocation(gl, this.program, 'uTonemapper'),
      exposure: getUniformLocation(gl, this.program, 'uExposure'),
      contrast: getUniformLocation(gl, this.program, 'uContrast'),
      saturation: getUniformLocation(gl, this.program, 'uSaturation'),
      temperature: getUniformLocation(gl, this.program, 'uTemperature'),
      tint: getUniformLocation(gl, this.program, 'uTint'),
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
    config: RendererConfig,
    camera: Camera,
    sourceTexture: WebGLTexture,
    worldPositionTexture: WebGLTexture,
    depthTexture: WebGLTexture,
    keyLightUv: [number, number],
  ): void {
    if (!this.framebuffer || !this.texture) {
      return;
    }

    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(this.uniforms.source, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, worldPositionTexture);
    gl.uniform1i(this.uniforms.worldPosition, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.uniform1i(this.uniforms.depth, 2);

    gl.uniform2f(this.uniforms.nearFar, camera.getNear(), camera.getFar());
  const right = camera.displayRightDir();
  const up = camera.displayUpDir();
  const forward = camera.displayForwardDir();
  gl.uniform3f(this.uniforms.cameraRight, right[0], right[1], right[2]);
  gl.uniform3f(this.uniforms.cameraUp, up[0], up[1], up[2]);
  gl.uniform3f(this.uniforms.cameraForward, forward[0], forward[1], forward[2]);
  gl.uniform1f(this.uniforms.cameraTanHalfFov, Math.tan(camera.getDisplayFovYRadians() * 0.5));
  gl.uniform1f(this.uniforms.cameraAspect, camera.getAspectRatio());
    gl.uniform1f(this.uniforms.fogEnabled, config.fog.enabled ? 1 : 0);
    gl.uniform3f(this.uniforms.fogColor, config.fog.color[0], config.fog.color[1], config.fog.color[2]);
    gl.uniform1f(this.uniforms.fogStartDistance, config.fog.startDistance);
    gl.uniform1f(this.uniforms.fogEndDistance, config.fog.endDistance);
    gl.uniform1f(this.uniforms.fogDensity, config.fog.density);
    gl.uniform1f(this.uniforms.fogHeightFalloff, config.fog.heightFalloff);

    const skyEnabled = config.environment.skyEnabled;
    gl.uniform1f(this.uniforms.horizonBlendStart, config.environment.horizonBlendStart);
    gl.uniform1f(this.uniforms.horizonBlendEnd, config.environment.horizonBlendEnd);
    gl.uniform1f(this.uniforms.horizonFogInfluence, skyEnabled ? config.environment.horizonFogInfluence : 0);
    gl.uniform1f(this.uniforms.groundLift, skyEnabled ? config.environment.groundLift : 0);
    gl.uniform3f(
      this.uniforms.skyColorAbove,
      skyEnabled ? config.environment.skyColorAboveHorizon[0] : 0,
      skyEnabled ? config.environment.skyColorAboveHorizon[1] : 0,
      skyEnabled ? config.environment.skyColorAboveHorizon[2] : 0,
    );
    gl.uniform3f(
      this.uniforms.skyColorBelow,
      skyEnabled ? config.environment.skyColorBelowHorizon[0] : 0,
      skyEnabled ? config.environment.skyColorBelowHorizon[1] : 0,
      skyEnabled ? config.environment.skyColorBelowHorizon[2] : 0,
    );
    gl.uniform3f(
      this.uniforms.horizonFogColor,
      skyEnabled ? config.environment.horizonFogColor[0] : 0,
      skyEnabled ? config.environment.horizonFogColor[1] : 0,
      skyEnabled ? config.environment.horizonFogColor[2] : 0,
    );

    gl.uniform1f(this.uniforms.keyLightEnabled, config.globalIllumination.keyLightEnabled ? 1 : 0);
    gl.uniform1f(this.uniforms.keyLightSourceVisible, config.globalIllumination.keyLightSourceVisible ? 1 : 0);
    gl.uniform1f(this.uniforms.keyLightSourceEmissive, config.globalIllumination.keyLightSourceEmissive ? 1 : 0);
    gl.uniform2f(this.uniforms.keyLightUv, keyLightUv[0], keyLightUv[1]);
    gl.uniform1f(this.uniforms.keyLightSourceRadius, config.globalIllumination.keyLightSourceRadius);
    gl.uniform1f(this.uniforms.keyLightSourceEdgeSoftness, config.globalIllumination.keyLightSourceEdgeSoftness);
    gl.uniform1f(this.uniforms.keyLightIntensity, config.globalIllumination.keyLightIntensity);
    gl.uniform3f(this.uniforms.keyLightColor, config.globalIllumination.keyLightColor[0], config.globalIllumination.keyLightColor[1], config.globalIllumination.keyLightColor[2]);

    gl.uniform1f(this.uniforms.colorGradingEnabled, config.colorGrading.enabled ? 1 : 0);
    gl.uniform1f(this.uniforms.tonemapper, tonemapperToIndex(config.colorGrading.tonemapper));
    gl.uniform1f(this.uniforms.exposure, config.colorGrading.exposure);
    gl.uniform1f(this.uniforms.contrast, config.colorGrading.contrast);
    gl.uniform1f(this.uniforms.saturation, config.colorGrading.saturation);
    gl.uniform1f(this.uniforms.temperature, config.colorGrading.temperature);
    gl.uniform1f(this.uniforms.tint, config.colorGrading.tint);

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
      throw new Error('Failed to allocate WebGL2 composite resources.');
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
      throw new Error(`Composite framebuffer incomplete (status ${status}).`);
    }
  }
}