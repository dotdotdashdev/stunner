import type { Camera } from '../../../camera/Camera';
import type { RendererConfig } from '../../config/RendererConfig';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { DOF_PREFILTER_FRAGMENT_SHADER } from '../shaders/dof-prefilter.frag.glsl';
import { DOF_BLUR_FRAGMENT_SHADER } from '../shaders/dof-blur.frag.glsl';
import { DOF_COMPOSE_FRAGMENT_SHADER } from '../shaders/dof-compose.frag.glsl';

type PrefilterUniforms = {
  source: WebGLUniformLocation;
  depth: WebGLUniformLocation;
  nearFar: WebGLUniformLocation;
  focusDistance: WebGLUniformLocation;
  focusRange: WebGLUniformLocation;
  aperture: WebGLUniformLocation;
  maxCoC: WebGLUniformLocation;
};

type BlurUniforms = {
  source: WebGLUniformLocation;
  direction: WebGLUniformLocation;
  blurScale: WebGLUniformLocation;
};

type ComposeUniforms = {
  source: WebGLUniformLocation;
  blurred: WebGLUniformLocation;
};

export class DepthOfFieldPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly prefilterProgram: WebGLProgram;
  private readonly blurProgram: WebGLProgram;
  private readonly composeProgram: WebGLProgram;
  private readonly prefilterUniforms: PrefilterUniforms;
  private readonly blurUniforms: BlurUniforms;
  private readonly composeUniforms: ComposeUniforms;

  private prefilterFramebuffer: WebGLFramebuffer | null = null;
  private prefilterTexture: WebGLTexture | null = null;
  private blurFramebuffer: WebGLFramebuffer | null = null;
  private blurTexture: WebGLTexture | null = null;
  private composeFramebuffer: WebGLFramebuffer | null = null;
  private composeTexture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.prefilterProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, DOF_PREFILTER_FRAGMENT_SHADER);
    this.blurProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, DOF_BLUR_FRAGMENT_SHADER);
    this.composeProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, DOF_COMPOSE_FRAGMENT_SHADER);

    this.prefilterUniforms = {
      source: getUniformLocation(gl, this.prefilterProgram, 'uSource'),
      depth: getUniformLocation(gl, this.prefilterProgram, 'uDepth'),
      nearFar: getUniformLocation(gl, this.prefilterProgram, 'uNearFar'),
      focusDistance: getUniformLocation(gl, this.prefilterProgram, 'uFocusDistance'),
      focusRange: getUniformLocation(gl, this.prefilterProgram, 'uFocusRange'),
      aperture: getUniformLocation(gl, this.prefilterProgram, 'uAperture'),
      maxCoC: getUniformLocation(gl, this.prefilterProgram, 'uMaxCoC'),
    };

    this.blurUniforms = {
      source: getUniformLocation(gl, this.blurProgram, 'uSource'),
      direction: getUniformLocation(gl, this.blurProgram, 'uDirection'),
      blurScale: getUniformLocation(gl, this.blurProgram, 'uBlurScale'),
    };

    this.composeUniforms = {
      source: getUniformLocation(gl, this.composeProgram, 'uSource'),
      blurred: getUniformLocation(gl, this.composeProgram, 'uBlurred'),
    };
  }

  resize(width: number, height: number): void {
    const nextWidth = Math.max(1, Math.floor(width));
    const nextHeight = Math.max(1, Math.floor(height));
    if (this.width === nextWidth && this.height === nextHeight && this.composeFramebuffer) {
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
    depthTexture: WebGLTexture,
  ): void {
    if (!this.prefilterFramebuffer || !this.prefilterTexture || !this.blurFramebuffer || !this.blurTexture || !this.composeFramebuffer || !this.composeTexture) {
      return;
    }

    const gl = this.gl;
    const maxCoC = Math.max(0.001, config.depthOfField.maxCoC);
    const blurScale = Math.min(12, Math.max(0.5, maxCoC * 0.35));
    const invX = 1 / this.width;
    const invY = 1 / this.height;

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.prefilterFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prefilterProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(this.prefilterUniforms.source, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.uniform1i(this.prefilterUniforms.depth, 1);
    gl.uniform2f(this.prefilterUniforms.nearFar, camera.getNear(), camera.getFar());
    gl.uniform1f(this.prefilterUniforms.focusDistance, Math.max(0.001, config.depthOfField.focusDistance));
    gl.uniform1f(this.prefilterUniforms.focusRange, Math.max(0.0001, config.depthOfField.focusRange));
    gl.uniform1f(this.prefilterUniforms.aperture, Math.max(0, config.depthOfField.aperture));
    gl.uniform1f(this.prefilterUniforms.maxCoC, maxCoC);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.blurFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.blurProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.prefilterTexture);
    gl.uniform1i(this.blurUniforms.source, 0);
    gl.uniform2f(this.blurUniforms.direction, invX, 0);
    gl.uniform1f(this.blurUniforms.blurScale, blurScale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.prefilterFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.blurProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.blurTexture);
    gl.uniform1i(this.blurUniforms.source, 0);
    gl.uniform2f(this.blurUniforms.direction, 0, invY);
    gl.uniform1f(this.blurUniforms.blurScale, blurScale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.composeFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.composeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(this.composeUniforms.source, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.prefilterTexture);
    gl.uniform1i(this.composeUniforms.blurred, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  getCompositedTexture(): WebGLTexture | null {
    return this.composeTexture;
  }

  dispose(): void {
    if (this.prefilterFramebuffer) {
      this.gl.deleteFramebuffer(this.prefilterFramebuffer);
      this.prefilterFramebuffer = null;
    }
    if (this.prefilterTexture) {
      this.gl.deleteTexture(this.prefilterTexture);
      this.prefilterTexture = null;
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

    this.gl.deleteProgram(this.prefilterProgram);
    this.gl.deleteProgram(this.blurProgram);
    this.gl.deleteProgram(this.composeProgram);
  }

  private recreateResources(): void {
    const gl = this.gl;

    if (this.prefilterFramebuffer) {
      gl.deleteFramebuffer(this.prefilterFramebuffer);
      this.prefilterFramebuffer = null;
    }
    if (this.prefilterTexture) {
      gl.deleteTexture(this.prefilterTexture);
      this.prefilterTexture = null;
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

    const prefilterFramebuffer = gl.createFramebuffer();
    const prefilterTexture = gl.createTexture();
    const blurFramebuffer = gl.createFramebuffer();
    const blurTexture = gl.createTexture();
    const composeFramebuffer = gl.createFramebuffer();
    const composeTexture = gl.createTexture();
    if (!prefilterFramebuffer || !prefilterTexture || !blurFramebuffer || !blurTexture || !composeFramebuffer || !composeTexture) {
      throw new Error('Failed to allocate WebGL2 depth of field resources.');
    }

    this.prefilterFramebuffer = prefilterFramebuffer;
    this.prefilterTexture = prefilterTexture;
    this.blurFramebuffer = blurFramebuffer;
    this.blurTexture = blurTexture;
    this.composeFramebuffer = composeFramebuffer;
    this.composeTexture = composeTexture;

    this.configureColorFramebuffer(prefilterFramebuffer, prefilterTexture);
    this.configureColorFramebuffer(blurFramebuffer, blurTexture);
    this.configureColorFramebuffer(composeFramebuffer, composeTexture);
  }

  private configureColorFramebuffer(framebuffer: WebGLFramebuffer, texture: WebGLTexture): void {
    const gl = this.gl;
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
      throw new Error(`Depth of field framebuffer incomplete (status ${status}).`);
    }
  }
}