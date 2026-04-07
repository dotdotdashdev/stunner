import type { RendererConfig } from '../../config/RendererConfig';
import { getUniformLocation, linkProgram } from '../WebGl2ShaderLib';
import { FULLSCREEN_QUAD_VERTEX_SHADER } from '../shaders/fullscreen-quad.vert.glsl';
import { EMISSIVE_EXTRACT_FRAGMENT_SHADER } from '../shaders/emissive-extract.frag.glsl';
import { EMISSIVE_BLUR_FRAGMENT_SHADER } from '../shaders/emissive-blur.frag.glsl';
import { LIGHT_SHAFTS_FRAGMENT_SHADER } from '../shaders/light-shafts.frag.glsl';
import { EMISSIVE_COMPOSE_FRAGMENT_SHADER } from '../shaders/emissive-compose.frag.glsl';

type ExtractUniforms = {
  emissiveAo: WebGLUniformLocation;
  boost: WebGLUniformLocation;
};

type BlurUniforms = {
  source: WebGLUniformLocation;
  direction: WebGLUniformLocation;
};

type ShaftsUniforms = {
  source: WebGLUniformLocation;
  lightUv: WebGLUniformLocation;
  intensity: WebGLUniformLocation;
  decay: WebGLUniformLocation;
  threshold: WebGLUniformLocation;
  sampleCount: WebGLUniformLocation;
};

type ComposeUniforms = {
  source: WebGLUniformLocation;
  emissive: WebGLUniformLocation;
  shafts: WebGLUniformLocation;
  trailMix: WebGLUniformLocation;
  shaftsEnabled: WebGLUniformLocation;
};

export class EmissiveEffectsPass {
  private readonly gl: WebGL2RenderingContext;
  private readonly extractProgram: WebGLProgram;
  private readonly blurProgram: WebGLProgram;
  private readonly shaftsProgram: WebGLProgram;
  private readonly composeProgram: WebGLProgram;
  private readonly extractUniforms: ExtractUniforms;
  private readonly blurUniforms: BlurUniforms;
  private readonly shaftsUniforms: ShaftsUniforms;
  private readonly composeUniforms: ComposeUniforms;

  private trailFramebuffer: WebGLFramebuffer | null = null;
  private trailTexture: WebGLTexture | null = null;
  private tempFramebuffer: WebGLFramebuffer | null = null;
  private tempTexture: WebGLTexture | null = null;
  private shaftsFramebuffer: WebGLFramebuffer | null = null;
  private shaftsTexture: WebGLTexture | null = null;
  private composeFramebuffer: WebGLFramebuffer | null = null;
  private composeTexture: WebGLTexture | null = null;

  private width = 1;
  private height = 1;
  private effectWidth = 1;
  private effectHeight = 1;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.extractProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, EMISSIVE_EXTRACT_FRAGMENT_SHADER);
    this.blurProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, EMISSIVE_BLUR_FRAGMENT_SHADER);
    this.shaftsProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, LIGHT_SHAFTS_FRAGMENT_SHADER);
    this.composeProgram = linkProgram(gl, FULLSCREEN_QUAD_VERTEX_SHADER, EMISSIVE_COMPOSE_FRAGMENT_SHADER);

    this.extractUniforms = {
      emissiveAo: getUniformLocation(gl, this.extractProgram, 'uEmissiveAo'),
      boost: getUniformLocation(gl, this.extractProgram, 'uBoost'),
    };

    this.blurUniforms = {
      source: getUniformLocation(gl, this.blurProgram, 'uSource'),
      direction: getUniformLocation(gl, this.blurProgram, 'uDirection'),
    };

    this.shaftsUniforms = {
      source: getUniformLocation(gl, this.shaftsProgram, 'uSource'),
      lightUv: getUniformLocation(gl, this.shaftsProgram, 'uLightUv'),
      intensity: getUniformLocation(gl, this.shaftsProgram, 'uIntensity'),
      decay: getUniformLocation(gl, this.shaftsProgram, 'uDecay'),
      threshold: getUniformLocation(gl, this.shaftsProgram, 'uThreshold'),
      sampleCount: getUniformLocation(gl, this.shaftsProgram, 'uSampleCount'),
    };

    this.composeUniforms = {
      source: getUniformLocation(gl, this.composeProgram, 'uSource'),
      emissive: getUniformLocation(gl, this.composeProgram, 'uEmissive'),
      shafts: getUniformLocation(gl, this.composeProgram, 'uShafts'),
      trailMix: getUniformLocation(gl, this.composeProgram, 'uTrailMix'),
      shaftsEnabled: getUniformLocation(gl, this.composeProgram, 'uShaftsEnabled'),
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
    this.effectWidth = Math.max(1, Math.floor(this.width * 0.5));
    this.effectHeight = Math.max(1, Math.floor(this.height * 0.5));
    this.recreateResources();
  }

  render(config: RendererConfig, sourceTexture: WebGLTexture, emissiveAoTexture: WebGLTexture): void {
    if (!this.trailFramebuffer || !this.trailTexture || !this.tempFramebuffer || !this.tempTexture || !this.shaftsFramebuffer || !this.shaftsTexture || !this.composeFramebuffer || !this.composeTexture) {
      return;
    }

    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFramebuffer);
    gl.viewport(0, 0, this.effectWidth, this.effectHeight);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.extractProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, emissiveAoTexture);
    gl.uniform1i(this.extractUniforms.emissiveAo, 0);
    gl.uniform1f(this.extractUniforms.boost, Math.max(0, config.emissiveEffects.boost));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const iterations = Math.max(1, Math.min(6, Math.floor(config.emissiveEffects.blur * 2)));
    const invX = 1 / this.effectWidth;
    const invY = 1 / this.effectHeight;
    for (let index = 0; index < iterations; index += 1) {
      const radiusScale = 1 + index * 0.55;

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.tempFramebuffer);
      gl.viewport(0, 0, this.effectWidth, this.effectHeight);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.blurProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.trailTexture);
      gl.uniform1i(this.blurUniforms.source, 0);
      gl.uniform2f(this.blurUniforms.direction, invX * radiusScale, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.trailFramebuffer);
      gl.viewport(0, 0, this.effectWidth, this.effectHeight);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(this.blurProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tempTexture);
      gl.uniform1i(this.blurUniforms.source, 0);
      gl.uniform2f(this.blurUniforms.direction, 0, invY * radiusScale);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shaftsFramebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (config.emissiveEffects.lightShafts.enabled) {
      gl.useProgram(this.shaftsProgram);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
      gl.uniform1i(this.shaftsUniforms.source, 0);
      gl.uniform2f(this.shaftsUniforms.lightUv, 0.5, 0.35);
      gl.uniform1f(this.shaftsUniforms.intensity, Math.max(0, config.emissiveEffects.lightShafts.intensity));
      gl.uniform1f(this.shaftsUniforms.decay, Math.max(0, Math.min(1, config.emissiveEffects.lightShafts.decay)));
      gl.uniform1f(this.shaftsUniforms.threshold, Math.max(0, config.emissiveEffects.lightShafts.threshold));
      gl.uniform1f(this.shaftsUniforms.sampleCount, Math.max(1, Math.min(128, config.emissiveEffects.lightShafts.sampleCount)));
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
    gl.bindTexture(gl.TEXTURE_2D, this.trailTexture);
    gl.uniform1i(this.composeUniforms.emissive, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.shaftsTexture);
    gl.uniform1i(this.composeUniforms.shafts, 2);
    gl.uniform1f(this.composeUniforms.trailMix, Math.max(0, Math.min(1, config.emissiveEffects.trailLength)));
    gl.uniform1f(this.composeUniforms.shaftsEnabled, config.emissiveEffects.lightShafts.enabled ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  getCompositedTexture(): WebGLTexture | null {
    return this.composeTexture;
  }

  dispose(): void {
    if (this.trailFramebuffer) {
      this.gl.deleteFramebuffer(this.trailFramebuffer);
      this.trailFramebuffer = null;
    }
    if (this.trailTexture) {
      this.gl.deleteTexture(this.trailTexture);
      this.trailTexture = null;
    }
    if (this.tempFramebuffer) {
      this.gl.deleteFramebuffer(this.tempFramebuffer);
      this.tempFramebuffer = null;
    }
    if (this.tempTexture) {
      this.gl.deleteTexture(this.tempTexture);
      this.tempTexture = null;
    }
    if (this.shaftsFramebuffer) {
      this.gl.deleteFramebuffer(this.shaftsFramebuffer);
      this.shaftsFramebuffer = null;
    }
    if (this.shaftsTexture) {
      this.gl.deleteTexture(this.shaftsTexture);
      this.shaftsTexture = null;
    }
    if (this.composeFramebuffer) {
      this.gl.deleteFramebuffer(this.composeFramebuffer);
      this.composeFramebuffer = null;
    }
    if (this.composeTexture) {
      this.gl.deleteTexture(this.composeTexture);
      this.composeTexture = null;
    }

    this.gl.deleteProgram(this.extractProgram);
    this.gl.deleteProgram(this.blurProgram);
    this.gl.deleteProgram(this.shaftsProgram);
    this.gl.deleteProgram(this.composeProgram);
  }

  private recreateResources(): void {
    const gl = this.gl;

    if (this.trailFramebuffer) {
      gl.deleteFramebuffer(this.trailFramebuffer);
      this.trailFramebuffer = null;
    }
    if (this.trailTexture) {
      gl.deleteTexture(this.trailTexture);
      this.trailTexture = null;
    }
    if (this.tempFramebuffer) {
      gl.deleteFramebuffer(this.tempFramebuffer);
      this.tempFramebuffer = null;
    }
    if (this.tempTexture) {
      gl.deleteTexture(this.tempTexture);
      this.tempTexture = null;
    }
    if (this.shaftsFramebuffer) {
      gl.deleteFramebuffer(this.shaftsFramebuffer);
      this.shaftsFramebuffer = null;
    }
    if (this.shaftsTexture) {
      gl.deleteTexture(this.shaftsTexture);
      this.shaftsTexture = null;
    }
    if (this.composeFramebuffer) {
      gl.deleteFramebuffer(this.composeFramebuffer);
      this.composeFramebuffer = null;
    }
    if (this.composeTexture) {
      gl.deleteTexture(this.composeTexture);
      this.composeTexture = null;
    }

    const trailFramebuffer = gl.createFramebuffer();
    const trailTexture = gl.createTexture();
    const tempFramebuffer = gl.createFramebuffer();
    const tempTexture = gl.createTexture();
    const shaftsFramebuffer = gl.createFramebuffer();
    const shaftsTexture = gl.createTexture();
    const composeFramebuffer = gl.createFramebuffer();
    const composeTexture = gl.createTexture();
    if (!trailFramebuffer || !trailTexture || !tempFramebuffer || !tempTexture || !shaftsFramebuffer || !shaftsTexture || !composeFramebuffer || !composeTexture) {
      throw new Error('Failed to allocate WebGL2 emissive effects resources.');
    }

    this.trailFramebuffer = trailFramebuffer;
    this.trailTexture = trailTexture;
    this.tempFramebuffer = tempFramebuffer;
    this.tempTexture = tempTexture;
    this.shaftsFramebuffer = shaftsFramebuffer;
    this.shaftsTexture = shaftsTexture;
    this.composeFramebuffer = composeFramebuffer;
    this.composeTexture = composeTexture;

    this.configureFramebuffer(trailFramebuffer, trailTexture, this.effectWidth, this.effectHeight);
    this.configureFramebuffer(tempFramebuffer, tempTexture, this.effectWidth, this.effectHeight);
    this.configureFramebuffer(shaftsFramebuffer, shaftsTexture, this.width, this.height);
    this.configureFramebuffer(composeFramebuffer, composeTexture, this.width, this.height);
  }

  private configureFramebuffer(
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
      throw new Error(`Emissive effects framebuffer incomplete (status ${status}).`);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
}
