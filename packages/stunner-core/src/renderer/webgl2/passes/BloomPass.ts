import type { RendererConfig } from '../../config/RendererConfig';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { BLOOM_PREFILTER_FRAGMENT_SHADER } from '../shaders/bloom-prefilter.frag.glsl';
import { BLOOM_BLUR_FRAGMENT_SHADER } from '../shaders/bloom-blur.frag.glsl';
import { BLOOM_COMPOSE_FRAGMENT_SHADER } from '../shaders/bloom-compose.frag.glsl';

type PrefilterUniforms = {
  source: WebGLUniformLocation;
  threshold: WebGLUniformLocation;
  knee: WebGLUniformLocation;
};

type BlurUniforms = {
  source: WebGLUniformLocation;
  direction: WebGLUniformLocation;
};

type ComposeUniforms = {
  source: WebGLUniformLocation;
  bloom: WebGLUniformLocation;
  bloomIntensity: WebGLUniformLocation;
};

export class BloomPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly prefilterProgram: WebGLProgram;
  private readonly blurProgram: WebGLProgram;
  private readonly composeProgram: WebGLProgram;
  private readonly prefilterUniforms: PrefilterUniforms;
  private readonly blurUniforms: BlurUniforms;
  private readonly composeUniforms: ComposeUniforms;

  private brightFramebuffer: WebGLFramebuffer | null = null;
  private brightTexture: WebGLTexture | null = null;
  private tempFramebuffer: WebGLFramebuffer | null = null;
  private tempTexture: WebGLTexture | null = null;
  private composeFramebuffer: WebGLFramebuffer | null = null;
  private composeTexture: WebGLTexture | null = null;
  private width = 1;
  private height = 1;
  private bloomWidth = 1;
  private bloomHeight = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.prefilterProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, BLOOM_PREFILTER_FRAGMENT_SHADER);
    this.blurProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, BLOOM_BLUR_FRAGMENT_SHADER);
    this.composeProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, BLOOM_COMPOSE_FRAGMENT_SHADER);

    this.prefilterUniforms = {
      source: getUniformLocation(gl, this.prefilterProgram, 'uSource'),
      threshold: getUniformLocation(gl, this.prefilterProgram, 'uThreshold'),
      knee: getUniformLocation(gl, this.prefilterProgram, 'uKnee'),
    };
    this.blurUniforms = {
      source: getUniformLocation(gl, this.blurProgram, 'uSource'),
      direction: getUniformLocation(gl, this.blurProgram, 'uDirection'),
    };
    this.composeUniforms = {
      source: getUniformLocation(gl, this.composeProgram, 'uSource'),
      bloom: getUniformLocation(gl, this.composeProgram, 'uBloom'),
      bloomIntensity: getUniformLocation(gl, this.composeProgram, 'uBloomIntensity'),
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
    this.bloomWidth = Math.max(1, Math.floor(this.width * 0.5));
    this.bloomHeight = Math.max(1, Math.floor(this.height * 0.5));
    this.recreateResources();
  }

  render(config: RendererConfig, sourceTexture: WebGLTexture): void {
    if (!this.brightFramebuffer || !this.brightTexture || !this.tempFramebuffer || !this.tempTexture || !this.composeFramebuffer || !this.composeTexture) {
      return;
    }

    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.brightFramebuffer);
    gl.viewport(0, 0, this.bloomWidth, this.bloomHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prefilterProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(this.prefilterUniforms.source, 0);
    gl.uniform1f(this.prefilterUniforms.threshold, config.bloom.threshold);
    gl.uniform1f(this.prefilterUniforms.knee, config.bloom.knee);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const iterations = Math.max(1, Math.min(8, Math.floor(config.bloom.mipCount)));
    const invX = 1 / this.bloomWidth;
    const invY = 1 / this.bloomHeight;
    for (let index = 0; index < iterations; index += 1) {
      const radiusScale = 1 + index * 0.65;

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.tempFramebuffer);
      gl.viewport(0, 0, this.bloomWidth, this.bloomHeight);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.blurProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.brightTexture);
      gl.uniform1i(this.blurUniforms.source, 0);
      gl.uniform2f(this.blurUniforms.direction, invX * radiusScale, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.brightFramebuffer);
      gl.viewport(0, 0, this.bloomWidth, this.bloomHeight);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.blurProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tempTexture);
      gl.uniform1i(this.blurUniforms.source, 0);
      gl.uniform2f(this.blurUniforms.direction, 0, invY * radiusScale);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.composeFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.composeProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
    gl.uniform1i(this.composeUniforms.source, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.brightTexture);
    gl.uniform1i(this.composeUniforms.bloom, 1);
    gl.uniform1f(this.composeUniforms.bloomIntensity, config.bloom.intensity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  getCompositedTexture(): WebGLTexture | null {
    return this.composeTexture;
  }

  dispose(): void {
    if (this.brightFramebuffer) {
      this.gl.deleteFramebuffer(this.brightFramebuffer);
      this.brightFramebuffer = null;
    }
    if (this.brightTexture) {
      this.gl.deleteTexture(this.brightTexture);
      this.brightTexture = null;
    }
    if (this.tempFramebuffer) {
      this.gl.deleteFramebuffer(this.tempFramebuffer);
      this.tempFramebuffer = null;
    }
    if (this.tempTexture) {
      this.gl.deleteTexture(this.tempTexture);
      this.tempTexture = null;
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

    if (this.brightFramebuffer) {
      gl.deleteFramebuffer(this.brightFramebuffer);
      this.brightFramebuffer = null;
    }
    if (this.brightTexture) {
      gl.deleteTexture(this.brightTexture);
      this.brightTexture = null;
    }
    if (this.tempFramebuffer) {
      gl.deleteFramebuffer(this.tempFramebuffer);
      this.tempFramebuffer = null;
    }
    if (this.tempTexture) {
      gl.deleteTexture(this.tempTexture);
      this.tempTexture = null;
    }
    if (this.composeFramebuffer) {
      gl.deleteFramebuffer(this.composeFramebuffer);
      this.composeFramebuffer = null;
    }
    if (this.composeTexture) {
      gl.deleteTexture(this.composeTexture);
      this.composeTexture = null;
    }

    const brightFramebuffer = gl.createFramebuffer();
    const brightTexture = gl.createTexture();
    const tempFramebuffer = gl.createFramebuffer();
    const tempTexture = gl.createTexture();
    const composeFramebuffer = gl.createFramebuffer();
    const composeTexture = gl.createTexture();
    if (!brightFramebuffer || !brightTexture || !tempFramebuffer || !tempTexture || !composeFramebuffer || !composeTexture) {
      throw new Error('Failed to allocate WebGL2 bloom resources.');
    }

    this.brightFramebuffer = brightFramebuffer;
    this.brightTexture = brightTexture;
    this.tempFramebuffer = tempFramebuffer;
    this.tempTexture = tempTexture;
    this.composeFramebuffer = composeFramebuffer;
    this.composeTexture = composeTexture;

    this.configureColorFramebuffer(brightFramebuffer, brightTexture, this.bloomWidth, this.bloomHeight);
    this.configureColorFramebuffer(tempFramebuffer, tempTexture, this.bloomWidth, this.bloomHeight);
    this.configureColorFramebuffer(composeFramebuffer, composeTexture, this.width, this.height);
  }

  private configureColorFramebuffer(
    framebuffer: WebGLFramebuffer,
    texture: WebGLTexture,
    width: number,
    height: number,
  ): void {
    const gl = this.gl;
    const usesFloatColor = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const internalFormat = usesFloatColor ? gl.RGBA16F : gl.RGBA8;
    const type = usesFloatColor ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Bloom framebuffer incomplete (status ${status}).`);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
}
