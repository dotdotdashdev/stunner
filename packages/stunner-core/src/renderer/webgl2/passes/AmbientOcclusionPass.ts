import type { Camera } from '../../../camera/Camera';
import type { RendererConfig } from '../../config/RendererConfig';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { SSAO_FRAGMENT_SHADER } from '../shaders/ssao.frag.glsl';
import { SSAO_BLUR_FRAGMENT_SHADER } from '../shaders/ssao-blur.frag.glsl';
import { SSAO_COMPOSE_FRAGMENT_SHADER } from '../shaders/ssao-compose.frag.glsl';

type SsaoUniforms = {
  normalRoughness: WebGLUniformLocation;
  depth: WebGLUniformLocation;
  invResolution: WebGLUniformLocation;
  nearFar: WebGLUniformLocation;
  radius: WebGLUniformLocation;
  intensity: WebGLUniformLocation;
  sampleScale: WebGLUniformLocation;
};

type BlurUniforms = {
  occlusion: WebGLUniformLocation;
  invResolution: WebGLUniformLocation;
};

type ComposeUniforms = {
  lighting: WebGLUniformLocation;
  occlusion: WebGLUniformLocation;
};

export class AmbientOcclusionPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly ssaoProgram: WebGLProgram;
  private readonly blurProgram: WebGLProgram;
  private readonly composeProgram: WebGLProgram;
  private readonly ssaoUniforms: SsaoUniforms;
  private readonly blurUniforms: BlurUniforms;
  private readonly composeUniforms: ComposeUniforms;

  private aoFramebuffer: WebGLFramebuffer | null = null;
  private aoTexture: WebGLTexture | null = null;
  private blurFramebuffer: WebGLFramebuffer | null = null;
  private blurTexture: WebGLTexture | null = null;
  private composeFramebuffer: WebGLFramebuffer | null = null;
  private composeTexture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ssaoProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, SSAO_FRAGMENT_SHADER);
    this.blurProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, SSAO_BLUR_FRAGMENT_SHADER);
    this.composeProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, SSAO_COMPOSE_FRAGMENT_SHADER);

    this.ssaoUniforms = {
      normalRoughness: getUniformLocation(gl, this.ssaoProgram, 'uNormalRoughness'),
      depth: getUniformLocation(gl, this.ssaoProgram, 'uDepth'),
      invResolution: getUniformLocation(gl, this.ssaoProgram, 'uInvResolution'),
      nearFar: getUniformLocation(gl, this.ssaoProgram, 'uNearFar'),
      radius: getUniformLocation(gl, this.ssaoProgram, 'uRadius'),
      intensity: getUniformLocation(gl, this.ssaoProgram, 'uIntensity'),
      sampleScale: getUniformLocation(gl, this.ssaoProgram, 'uSampleScale'),
    };

    this.blurUniforms = {
      occlusion: getUniformLocation(gl, this.blurProgram, 'uOcclusion'),
      invResolution: getUniformLocation(gl, this.blurProgram, 'uInvResolution'),
    };

    this.composeUniforms = {
      lighting: getUniformLocation(gl, this.composeProgram, 'uLighting'),
      occlusion: getUniformLocation(gl, this.composeProgram, 'uOcclusion'),
    };
  }

  resize(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.width === nextWidth && this.height === nextHeight && this.aoFramebuffer && this.composeFramebuffer) {
      return;
    }

    this.width = nextWidth;
    this.height = nextHeight;
    this.recreateResources();
  }

  render(
    config: RendererConfig,
    camera: Camera,
    lightingTexture: WebGLTexture,
    normalRoughnessTexture: WebGLTexture,
    depthTexture: WebGLTexture,
  ): void {
    if (!this.aoFramebuffer || !this.aoTexture || !this.blurFramebuffer || !this.blurTexture || !this.composeFramebuffer || !this.composeTexture) {
      return;
    }

    const gl = this.gl;
    const invResolutionX = 1 / this.width;
    const invResolutionY = 1 / this.height;
    const qualityScale = config.ambientOcclusion.quality === 'high'
      ? 1.2
      : config.ambientOcclusion.quality === 'medium'
        ? 1.0
        : 0.8;

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.aoFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.ssaoProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, normalRoughnessTexture);
    gl.uniform1i(this.ssaoUniforms.normalRoughness, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.uniform1i(this.ssaoUniforms.depth, 1);

    gl.uniform2f(this.ssaoUniforms.invResolution, invResolutionX, invResolutionY);
    gl.uniform2f(this.ssaoUniforms.nearFar, camera.getNear(), camera.getFar());
    gl.uniform1f(this.ssaoUniforms.radius, Math.max(0.01, config.ambientOcclusion.radius));
    gl.uniform1f(this.ssaoUniforms.intensity, Math.max(0, config.ambientOcclusion.intensity));
    gl.uniform1f(this.ssaoUniforms.sampleScale, qualityScale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.blurFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.blurProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.aoTexture);
    gl.uniform1i(this.blurUniforms.occlusion, 0);
    gl.uniform2f(this.blurUniforms.invResolution, invResolutionX, invResolutionY);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.composeFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.composeProgram);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, lightingTexture);
    gl.uniform1i(this.composeUniforms.lighting, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.blurTexture);
    gl.uniform1i(this.composeUniforms.occlusion, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  getCompositedTexture(): WebGLTexture | null {
    return this.composeTexture;
  }

  getOcclusionTexture(): WebGLTexture | null {
    return this.blurTexture;
  }

  dispose(): void {
    if (this.aoFramebuffer) {
      this.gl.deleteFramebuffer(this.aoFramebuffer);
      this.aoFramebuffer = null;
    }
    if (this.aoTexture) {
      this.gl.deleteTexture(this.aoTexture);
      this.aoTexture = null;
    }
    if (this.blurFramebuffer) {
      this.gl.deleteFramebuffer(this.blurFramebuffer);
      this.blurFramebuffer = null;
    }
    if (this.blurTexture) {
      this.gl.deleteTexture(this.blurTexture);
      this.blurTexture = null;
    }
    if (this.composeFramebuffer) {
      this.gl.deleteFramebuffer(this.composeFramebuffer);
      this.composeFramebuffer = null;
    }
    if (this.composeTexture) {
      this.gl.deleteTexture(this.composeTexture);
      this.composeTexture = null;
    }

    this.gl.deleteProgram(this.ssaoProgram);
    this.gl.deleteProgram(this.blurProgram);
    this.gl.deleteProgram(this.composeProgram);
  }

  private recreateResources(): void {
    const gl = this.gl;

    if (this.aoFramebuffer) {
      gl.deleteFramebuffer(this.aoFramebuffer);
      this.aoFramebuffer = null;
    }
    if (this.aoTexture) {
      gl.deleteTexture(this.aoTexture);
      this.aoTexture = null;
    }
    if (this.blurFramebuffer) {
      gl.deleteFramebuffer(this.blurFramebuffer);
      this.blurFramebuffer = null;
    }
    if (this.blurTexture) {
      gl.deleteTexture(this.blurTexture);
      this.blurTexture = null;
    }
    if (this.composeFramebuffer) {
      gl.deleteFramebuffer(this.composeFramebuffer);
      this.composeFramebuffer = null;
    }
    if (this.composeTexture) {
      gl.deleteTexture(this.composeTexture);
      this.composeTexture = null;
    }

    const aoFramebuffer = gl.createFramebuffer();
    const aoTexture = gl.createTexture();
    const blurFramebuffer = gl.createFramebuffer();
    const blurTexture = gl.createTexture();
    const composeFramebuffer = gl.createFramebuffer();
    const composeTexture = gl.createTexture();
    if (!aoFramebuffer || !aoTexture || !blurFramebuffer || !blurTexture || !composeFramebuffer || !composeTexture) {
      throw new Error('Failed to allocate WebGL2 ambient occlusion resources.');
    }

    this.aoFramebuffer = aoFramebuffer;
    this.aoTexture = aoTexture;
    this.blurFramebuffer = blurFramebuffer;
    this.blurTexture = blurTexture;
    this.composeFramebuffer = composeFramebuffer;
    this.composeTexture = composeTexture;

    this.configureSingleChannelFramebuffer(aoFramebuffer, aoTexture);
    this.configureSingleChannelFramebuffer(blurFramebuffer, blurTexture);

    const usesFloatColor = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const internalFormat = usesFloatColor ? gl.RGBA16F : gl.RGBA8;
    const type = usesFloatColor ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    gl.bindTexture(gl.TEXTURE_2D, composeTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, this.width, this.height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, composeFramebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, composeTexture, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Ambient occlusion compose framebuffer incomplete (status ${status}).`);
    }
  }

  private configureSingleChannelFramebuffer(framebuffer: WebGLFramebuffer, texture: WebGLTexture): void {
    const gl = this.gl;

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.width, this.height, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Ambient occlusion framebuffer incomplete (status ${status}).`);
    }
  }
}
