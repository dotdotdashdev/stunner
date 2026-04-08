/// <reference path="./external-modules.d.ts" />

import { WebIO } from '@gltf-transform/core';
import { KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import decoderWasmUrl from 'draco3dgltf/draco_decoder_gltf.wasm?url';
import {
  loadGltfSceneFromArrayBuffer,
  type GltfLoadResult,
} from '../../stunner-core/src/renderer/mesh/GltfLoader';

type DracoModule = {
  [key: string]: unknown;
};

type DracoDecoderDependencyMap = {
  'draco3d.decoder': DracoModule;
};

export type DracoDecodeOptions = {
  baseUrl?: string;
};

const GLB_MAGIC = 0x46546c67;

let decoderDependenciesPromise: Promise<DracoDecoderDependencyMap> | null = null;

const isGlbBinary = (source: ArrayBuffer): boolean => {
  if (source.byteLength < 4) {
    return false;
  }
  const view = new DataView(source);
  return view.getUint32(0, true) === GLB_MAGIC;
};

const getDecoderDependencies = async (): Promise<DracoDecoderDependencyMap> => {
  const pending = decoderDependenciesPromise ?? draco3d
    .createDecoderModule({
      locateFile: (path: string): string => {
        if (path.endsWith('.wasm')) {
          return decoderWasmUrl;
        }
        return path;
      },
    })
    .then((decoder: unknown) => ({ 'draco3d.decoder': decoder as DracoModule }));
  decoderDependenciesPromise = pending;
  return await pending;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

type DecodedDocumentRoot = {
  listExtensionsUsed(): Array<{ extensionName: string; dispose(): void }>;
  listExtensionsRequired(): Array<{ extensionName: string; dispose(): void }>;
};

type DecodedDocument = {
  getRoot(): DecodedDocumentRoot;
};

const stripDracoExtensionFlags = (document: DecodedDocument): void => {
  const root = document.getRoot();

  for (const extension of root.listExtensionsUsed()) {
    if (extension.extensionName === 'KHR_draco_mesh_compression') {
      extension.dispose();
    }
  }

  for (const extension of root.listExtensionsRequired()) {
    if (extension.extensionName === 'KHR_draco_mesh_compression') {
      extension.dispose();
    }
  }
};

const createConfiguredIo = async (): Promise<WebIO> => {
  const io = new WebIO();
  io.registerExtensions([KHRDracoMeshCompression]);
  io.registerDependencies(await getDecoderDependencies());
  return io;
};

/**
 * Decode Draco-compressed GLB bytes into a non-Draco GLB buffer.
 *
 * Note: this path targets GLB payloads. JSON .gltf + external buffers are not
 * decoded by this helper and should be converted to GLB first.
 */
export const decodeDracoGlbToArrayBuffer = async (source: ArrayBuffer): Promise<ArrayBuffer> => {
  if (!isGlbBinary(source)) {
    throw new Error('decodeDracoGlbToArrayBuffer expects GLB binary data.');
  }

  const io = await createConfiguredIo();

  const document = await io.readBinary(new Uint8Array(source));
  stripDracoExtensionFlags(document as DecodedDocument);

  const output = await io.writeBinary(document);
  return toArrayBuffer(output);
};

/**
 * Decode Draco-compressed URL assets (.glb or .gltf + external buffers)
 * into a non-Draco GLB payload.
 */
export const decodeDracoGltfFromUrlToArrayBuffer = async (url: string): Promise<ArrayBuffer> => {
  const io = await createConfiguredIo();
  const document = await io.read(url);
  stripDracoExtensionFlags(document as DecodedDocument);

  const output = await io.writeBinary(document);
  return toArrayBuffer(output);
};

/**
 * Load Draco-compressed GLB data into Stunner scene mesh instances.
 */
export const loadDracoGltfSceneFromArrayBuffer = async (
  source: ArrayBuffer,
  options: DracoDecodeOptions = {},
): Promise<GltfLoadResult> => {
  if (!isGlbBinary(source)) {
    throw new Error(
      'loadDracoGltfSceneFromArrayBuffer currently supports GLB binary input only. Convert .gltf assets to .glb first.',
    );
  }

  const decoded = await decodeDracoGlbToArrayBuffer(source);
  return await loadGltfSceneFromArrayBuffer(decoded, { baseUrl: options.baseUrl });
};

/**
 * Convenience URL loader for Draco-compressed GLB files and JSON glTF files
 * with external Draco buffers.
 */
export const loadDracoGltfSceneFromUrl = async (url: string): Promise<GltfLoadResult> => {
  const decoded = await decodeDracoGltfFromUrlToArrayBuffer(url);
  return await loadGltfSceneFromArrayBuffer(decoded, { baseUrl: url });
};

export type { GltfLoadResult } from '../../stunner-core/src/renderer/mesh/GltfLoader';
