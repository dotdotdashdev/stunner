export type WebGl2DeferredCapabilities = {
  colorBufferFloatSupported: boolean;
  maxTextureUnits: number;
  deferredMrtEnabled: boolean;
};

export class WebGl2ResourceManager {
  private readonly gl: WebGL2RenderingContext;
  private readonly capabilities: WebGl2DeferredCapabilities;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.capabilities = this.detectCapabilities();
  }

  getCapabilities(): WebGl2DeferredCapabilities {
    return this.capabilities;
  }

  dispose(): void {
    // Phase 0 only tracks capabilities. Resource pools are added in later phases.
  }

  private detectCapabilities(): WebGl2DeferredCapabilities {
    const colorBufferFloatSupported = Boolean(this.gl.getExtension('EXT_color_buffer_float'));
    const maxTextureUnits = this.gl.getParameter(this.gl.MAX_TEXTURE_IMAGE_UNITS) as number;
    return {
      colorBufferFloatSupported,
      maxTextureUnits,
      deferredMrtEnabled: true,
    };
  }
}
