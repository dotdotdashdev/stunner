import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { FXAA_FRAGMENT_SHADER } from '../shaders/fxaa.frag.glsl';
import { SMAA_FRAGMENT_SHADER } from '../shaders/smaa.frag.glsl';

type WebGl2AntiAliasingMode = 'fxaa' | 'smaa';

type AntiAliasingUniforms = {
  source: WebGLUniformLocation;
  invResolution: WebGLUniformLocation;
};

export class AntiAliasingPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly fxaaProgram: WebGLProgram;
  private readonly smaaProgram: WebGLProgram;
  private readonly fxaaUniforms: AntiAliasingUniforms;
  private readonly smaaUniforms: AntiAliasingUniforms;
  private framebuffer: WebGLFramebuffer | null = null;
  private texture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.fxaaProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, FXAA_FRAGMENT_SHADER);
    this.smaaProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, SMAA_FRAGMENT_SHADER);
    this.fxaaUniforms = {
      source: getUniformLocation(gl, this.fxaaProgram, 'uSource'),
      invResolution: getUniformLocation(gl, this.fxaaProgram, 'uInvResolution'),
    };
    this.smaaUniforms = {
      source: getUniformLocation(gl, this.smaaProgram, 'uSource'),
      invResolution: getUniformLocation(gl, this.smaaProgram, 'uInvResolution'),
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

  render(sourceTexture: WebGLTexture, mode: WebGl2AntiAliasingMode): void {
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
    const program = mode === 'smaa' ? this.smaaProgram : this.fxaaProgram;
    const uniforms = mode === 'smaa' ? this.smaaUniforms : this.fxaaUniforms;
    gl.useProgram(program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(uniforms.source, 0);
    gl.uniform2f(uniforms.invResolution, 1 / this.width, 1 / this.height);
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
    this.gl.deleteProgram(this.fxaaProgram);
    this.gl.deleteProgram(this.smaaProgram);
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
      throw new Error('Failed to allocate WebGL2 anti-aliasing resources.');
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
      throw new Error(`Anti-aliasing framebuffer incomplete (status ${status}).`);
    }
  }
}