import type { RendererConfig } from '../../config/RendererConfig';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { MOTION_BLUR_FRAGMENT_SHADER } from '../shaders/motion-blur.frag.glsl';

type MotionBlurUniforms = {
  source: WebGLUniformLocation;
  depth: WebGLUniformLocation;
  direction: WebGLUniformLocation;
  blurAmount: WebGLUniformLocation;
  sampleCount: WebGLUniformLocation;
};

export class MotionBlurPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: MotionBlurUniforms;
  private framebuffer: WebGLFramebuffer | null = null;
  private texture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, MOTION_BLUR_FRAGMENT_SHADER);
    this.uniforms = {
      source: getUniformLocation(gl, this.program, 'uSource'),
      depth: getUniformLocation(gl, this.program, 'uDepth'),
      direction: getUniformLocation(gl, this.program, 'uDirection'),
      blurAmount: getUniformLocation(gl, this.program, 'uBlurAmount'),
      sampleCount: getUniformLocation(gl, this.program, 'uSampleCount'),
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
    sourceTexture: WebGLTexture,
    depthTexture: WebGLTexture,
    cameraDelta: [number, number, number],
  ): void {
    if (!this.framebuffer || !this.texture) {
      return;
    }

    const gl = this.gl;
    const cameraSpeed = Math.hypot(cameraDelta[0], cameraDelta[1], cameraDelta[2]);
    const shutterScale = Math.min(2, Math.max(0, config.motionBlur.shutterAngle / 360));
    const blurAmount = Math.min(1, Math.max(0, cameraSpeed * config.motionBlur.intensity * shutterScale));

    const planarLength = Math.hypot(cameraDelta[0], cameraDelta[2]);
    const directionX = planarLength > 0.00001 ? cameraDelta[0] / planarLength : 0;
    const directionY = planarLength > 0.00001 ? cameraDelta[2] / planarLength : 0;
    const sampleCount = Math.max(1, Math.min(32, Math.round(config.motionBlur.sampleCount)));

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
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.uniform1i(this.uniforms.depth, 1);
    gl.uniform2f(this.uniforms.direction, directionX, directionY);
    gl.uniform1f(this.uniforms.blurAmount, blurAmount);
    gl.uniform1f(this.uniforms.sampleCount, sampleCount);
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
      throw new Error('Failed to allocate WebGL2 motion blur resources.');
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
      throw new Error(`Motion blur framebuffer incomplete (status ${status}).`);
    }
  }
}