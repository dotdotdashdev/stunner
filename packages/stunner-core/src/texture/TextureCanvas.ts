import type { DynamicCanvasSource, DynamicTextureFormat } from '../renderer/mesh/SceneTypes';

export type TextureCanvasOptions = {
  /** Logical width in pixels. */
  width: number;
  /** Logical height in pixels. */
  height: number;
  /**
   * Device pixel scaling for crisp text on high-DPI displays.
   * The backing canvas is allocated at `width*pixelScale × height*pixelScale`;
   * the 2D context is pre-scaled so you author in logical pixels.
   * Defaults to 1.
   */
  pixelScale?: number;
  /** GPU texture format. Defaults to 'rgba8unorm-srgb'. */
  format?: DynamicTextureFormat;
  /**
   * Whether to use premultiplied alpha when uploading to GPU. Defaults to true
   * to match the renderer's premultiplied transparent blend mode.
   */
  premultipliedAlpha?: boolean;
};

/**
 * A thin, dependency-free wrapper around a 2D canvas that tracks a `version`
 * counter and exposes convenience drawing helpers.
 *
 * Register the texture source from `toSource()` in `RenderScene.dynamicTextures`
 * and reference it from a material via `material.textureIds[slot] = '<id>'`.
 * Call `markDirty()` (or use `draw()`) after every content change so the
 * renderer re-uploads the canvas pixels to the GPU.
 *
 * @example
 * ```ts
 * const tc = new TextureCanvas({ width: 512, height: 256, pixelScale: 2 });
 * tc.clear('rgba(10,12,20,0.6)')
 *   .roundRect(8, 8, 496, 240, 24, { stroke: '#6cf', lineWidth: 4 })
 *   .text('Hello 3D', { x: 256, y: 128, align: 'center', baseline: 'middle' });
 *
 * const scene: RenderScene = {
 *   ...
 *   dynamicTextures: { myLabel: tc.toSource() },
 * };
 *
 * // Each frame, if content changes:
 * tc.draw((ctx, w, h) => {
 *   ctx.clearRect(0, 0, w, h);
 *   ctx.fillText(counter.toString(), w / 2, h / 2);
 * });
 * ```
 */
export class TextureCanvas {
  readonly width: number;
  readonly height: number;

  /** The underlying 2D rendering context. */
  readonly ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly pixelScale: number;
  private readonly source: DynamicCanvasSource;

  constructor(options: TextureCanvasOptions) {
    this.width = Math.max(1, Math.floor(options.width));
    this.height = Math.max(1, Math.floor(options.height));
    this.pixelScale = Math.max(1, options.pixelScale ?? 1);

    const backingWidth = this.width * this.pixelScale;
    const backingHeight = this.height * this.pixelScale;

    // Prefer HTMLCanvasElement when document exists; OffscreenCanvas otherwise.
    // iOS Safari's OffscreenCanvas 2D backend has known getImageData bugs.
    if (typeof document !== 'undefined') {
      const el = document.createElement('canvas');
      el.width = backingWidth;
      el.height = backingHeight;
      const c = el.getContext('2d', { willReadFrequently: false });
      if (!c) throw new Error('[TextureCanvas] Could not get 2D context from HTMLCanvasElement.');
      this.canvas = el;
      this.ctx = c;
    } else {
      const oc = new OffscreenCanvas(backingWidth, backingHeight);
      const c = oc.getContext('2d');
      if (!c) throw new Error('[TextureCanvas] Could not get 2D context from OffscreenCanvas.');
      this.canvas = oc;
      this.ctx = c;
    }

    if (this.pixelScale !== 1) {
      this.ctx.scale(this.pixelScale, this.pixelScale);
    }

    // Stable source object: version is mutated in-place on markDirty().
    this.source = {
      kind: 'canvas',
      source: this.canvas,
      version: 0,
      format: options.format ?? 'rgba8unorm-srgb',
      premultipliedAlpha: options.premultipliedAlpha ?? true,
      flipY: false,
    };
  }

  /**
   * Increment the version counter so the renderer re-uploads the canvas
   * pixels to the GPU on the next frame.
   */
  markDirty(): void {
    this.source.version += 1;
  }

  /**
   * Run a draw callback then call `markDirty()`. Returns `this` for chaining.
   *
   * The callback receives `(ctx, logicalWidth, logicalHeight)`. The context
   * is already scaled to logical pixels (pixelScale is transparent).
   */
  draw(
    fn: (
      ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
      w: number,
      h: number,
    ) => void,
  ): this {
    fn(this.ctx, this.width, this.height);
    this.markDirty();
    return this;
  }

  /**
   * Clear the canvas to transparent (default) or a fill color, then call
   * `markDirty()`. Returns `this` for chaining.
   */
  clear(color?: string): this {
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width as number, this.canvas.height as number);
    if (color) {
      this.ctx.fillStyle = color;
      this.ctx.fillRect(0, 0, this.canvas.width as number, this.canvas.height as number);
    }
    this.ctx.restore();
    this.markDirty();
    return this;
  }

  /**
   * Draw a text string with optional word-wrap. Returns `this` for chaining.
   * Does NOT call `markDirty()` — call it yourself or use `draw()` instead.
   *
   * @param value Text to draw.
   * @param opts Positioning and style options.
   */
  text(
    value: string,
    opts: {
      x: number;
      y: number;
      font?: string;
      color?: string;
      align?: CanvasTextAlign;
      baseline?: CanvasTextBaseline;
      /** When set, wraps text so each line fits within this width. */
      maxWidth?: number;
      /** Line height in logical pixels. Defaults to font size + 8. */
      lineHeight?: number;
    },
  ): this {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = opts.font ?? '500 32px system-ui, sans-serif';
    ctx.fillStyle = opts.color ?? '#ffffff';
    ctx.textAlign = opts.align ?? 'left';
    ctx.textBaseline = opts.baseline ?? 'alphabetic';

    if (opts.maxWidth !== undefined) {
      const words = value.split(' ');
      const lines: string[] = [];
      let current = '';
      for (const word of words) {
        const test = current ? `${current} ${word}` : word;
        if (ctx.measureText(test).width > opts.maxWidth && current) {
          lines.push(current);
          current = word;
        } else {
          current = test;
        }
      }
      if (current) lines.push(current);

      // Derive line height from the current font if not supplied.
      let lh = opts.lineHeight;
      if (lh === undefined) {
        const m = ctx.measureText('M');
        const em = (m.actualBoundingBoxAscent ?? 0) + (m.actualBoundingBoxDescent ?? 0);
        lh = Math.max(em + 8, 16);
      }

      // Offset y to start at the top of the block.
      const totalHeight = lines.length * lh;
      let startY = opts.y;
      if (opts.baseline === 'middle') startY = opts.y - totalHeight / 2 + lh / 2;
      else if (opts.baseline === 'bottom') startY = opts.y - totalHeight + lh;

      for (let i = 0; i < lines.length; i += 1) {
        ctx.fillText(lines[i], opts.x, startY + i * lh);
      }
    } else {
      ctx.fillText(value, opts.x, opts.y);
    }
    ctx.restore();
    return this;
  }

  /**
   * Draw a rounded rectangle (fill and/or stroke). Returns `this` for
   * chaining. Does NOT call `markDirty()`.
   */
  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radius: number,
    opts?: { fill?: string; stroke?: string; lineWidth?: number },
  ): this {
    const ctx = this.ctx;
    const r = Math.min(radius, w / 2, h / 2);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    if (opts?.fill) {
      ctx.fillStyle = opts.fill;
      ctx.fill();
    }
    if (opts?.stroke) {
      ctx.strokeStyle = opts.stroke;
      ctx.lineWidth = opts.lineWidth ?? 1;
      ctx.stroke();
    }
    ctx.restore();
    return this;
  }

  /**
   * Return the stable `DynamicCanvasSource` object for this canvas.
   *
   * The returned object is stable across calls — its `version` field is
   * mutated in-place on each `markDirty()`. Register it once in
   * `RenderScene.dynamicTextures` and leave it there.
   */
  toSource(): DynamicCanvasSource {
    return this.source;
  }

  /**
   * Release CPU-side references. The GPU texture is owned by the renderer
   * and will be freed on next `setScene()` or renderer `dispose()`.
   *
   * After calling this, remove the id from `RenderScene.dynamicTextures` so
   * the renderer stops referencing the canvas on the next `setScene()`.
   */
  dispose(): void {
    // No explicit canvas cleanup needed; GC handles HTMLCanvasElement /
    // OffscreenCanvas memory once all references are dropped.
  }
}
