export type GSplatBuffers = {
  positionsBuffer: GPUBuffer;
  rotationsBuffer: GPUBuffer;
  scalesBuffer: GPUBuffer;
  colorsBuffer: GPUBuffer;
  numSplats: number;
};

export function disposeGSplatBuffers(buffers: GSplatBuffers): void {
  buffers.positionsBuffer.destroy();
  buffers.rotationsBuffer.destroy();
  buffers.scalesBuffer.destroy();
  buffers.colorsBuffer.destroy();
}
